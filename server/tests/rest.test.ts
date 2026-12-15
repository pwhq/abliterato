import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { FIXTURE_PNG, parseSse, poll, startServer, type TestServer } from "./helpers.ts";
import type { Job } from "../src/shared/job.ts";

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server.stop();
});

const get = (p: string, init?: RequestInit): Promise<Response> => fetch(`${server.url}${p}`, init);
const postJson = (p: string, body: unknown): Promise<Response> =>
  fetch(`${server.url}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function waitDone(id: string): Promise<Job> {
  return poll(
    async () => (await (await get(`/v1/jobs/${id}`)).json()) as Job,
    (job) => job.state === "done" || job.state === "failed" || job.state === "cancelled",
  );
}

describe("REST", () => {
  test("index, health, mark and openapi", async () => {
    const index = await get("/");
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toContain("text/html");
    expect(await index.text()).toContain("Abliterato");
    const health = (await (await get("/v1/health")).json()) as Record<string, unknown>;
    expect(health).toMatchObject({ status: "ok", home: server.home.home, engine: { running: false } });
    expect((await get("/mark.png")).headers.get("content-type")).toBe("image/png");
    const openapi = (await (await get("/openapi.json")).json()) as {
      servers: { url: string }[];
      paths: Record<string, unknown>;
    };
    expect(openapi.servers[0]?.url).toBe(server.url);
    expect(Object.keys(openapi.paths)).toContain("/v1/generate");
  });

  test("generate: 202, poll, fetch the PNG and a preview", async () => {
    const created = await postJson("/v1/generate", { prompt: "a fox", size: "768x768", seed: 3 });
    expect(created.status).toBe(202);
    const job = (await created.json()) as Job;
    expect(job.state).toBe("queued");
    const done = await waitDone(job.id);
    expect(done.state).toBe("done");
    expect(done.images).toHaveLength(1);
    const png = await get(done.images[0]?.url ?? "");
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect((await png.arrayBuffer()).byteLength).toBe((await Bun.file(FIXTURE_PNG).arrayBuffer()).byteLength);
    const etag = png.headers.get("etag") ?? "";
    expect((await get(done.images[0]?.url ?? "", { headers: { "if-none-match": etag } })).status).toBe(304);
    const preview = await get(`${done.images[0]?.url}?w=64`);
    expect(preview.headers.get("content-type")).toBe(existsSync("/usr/bin/sips") ? "image/jpeg" : "image/png");
    expect((await preview.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const run = (await (await get(`/v1/runs/${done.run_id}`)).json()) as {
      images: { name: string; seed: number }[];
      prompt: string;
    };
    expect(run.prompt).toBe("a fox");
    expect(run.images[0]).toMatchObject({ name: "seed_3.png", seed: 3 });
    const list = (await (await get("/v1/runs?limit=5")).json()) as { items: { id: string }[]; next: string | null };
    expect(list.items[0]?.id).toBe(done.run_id);
    const jobs = (await (await get("/v1/jobs")).json()) as { items: Job[] };
    expect(jobs.items.map((j) => j.id)).toContain(job.id);
  });

  test("long-polls for a change", async () => {
    process.env.FAKE_ABIMG_DELAY_MS = "300";
    try {
      const job = (await (await postJson("/v1/generate", { prompt: "slow", count: 2 })).json()) as Job;
      const started = Date.now();
      const changed = (await (await get(`/v1/jobs/${job.id}?wait=10`)).json()) as Job;
      expect(changed.state === "running" || changed.state === "done").toBe(true);
      expect(Date.now() - started).toBeLessThan(10_000);
      await waitDone(job.id);
    } finally {
      delete process.env.FAKE_ABIMG_DELAY_MS;
    }
  });

  test("validation and error shapes", async () => {
    const bad = await postJson("/v1/generate", { prompt: "", size: "9x9" });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as { error: string; fields: Record<string, string> };
    expect(body.fields).toHaveProperty("prompt");
    expect(body.fields).toHaveProperty("size");
    expect((await postJson("/v1/edit", { prompt: "x", inputs: ["relative.png"] })).status).toBe(400);
    const text = await fetch(`${server.url}/v1/generate`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hi",
    });
    expect(text.status).toBe(415);
    const broken = await fetch(`${server.url}/v1/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(broken.status).toBe(400);
    expect((await get("/v1/jobs/nope")).status).toBe(404);
    expect((await get("/v1/runs/../etc")).status).toBe(404);
    expect((await get("/v1/runs/20261104-000000/images/..%2Frun.json")).status).toBe(404);
    expect((await get("/nope")).status).toBe(404);
    const wrong = await fetch(`${server.url}/v1/runs`, { method: "DELETE" });
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("GET");
  });

  test("multipart edit stages uploads and refuses non-images", async () => {
    const form = new FormData();
    form.append("input", JSON.stringify({ prompt: "make it night" }));
    form.append("files", new File([await Bun.file(FIXTURE_PNG).arrayBuffer()], "photo.png", { type: "image/png" }));
    const created = await fetch(`${server.url}/v1/edit`, { method: "POST", body: form });
    expect(created.status).toBe(202);
    const job = (await created.json()) as Job;
    const done = await waitDone(job.id);
    expect(done.state).toBe("done");
    expect(done.images.map((i) => i.name)).toEqual(["0000_photo_edit.png"]);
    expect(done.run_dir.startsWith(server.home.outputs)).toBe(true);
    const badForm = new FormData();
    badForm.append("input", JSON.stringify({ prompt: "x" }));
    badForm.append("files", new File(["not an image"], "x.png"));
    const refused = await fetch(`${server.url}/v1/edit`, { method: "POST", body: badForm });
    expect(refused.status).toBe(415);
    const stagedDir = path.join(server.home.tmp, "uploads");
    expect(Bun.file(stagedDir).size).toBeDefined();
  });

  test("cancel and 409 on finished jobs", async () => {
    process.env.FAKE_ABIMG_DELAY_MS = "400";
    try {
      const job = (await (await postJson("/v1/generate", { prompt: "slow", count: 3 })).json()) as Job;
      await new Promise((r) => setTimeout(r, 100));
      const cancelled = await fetch(`${server.url}/v1/jobs/${job.id}`, { method: "DELETE" });
      expect(cancelled.status).toBe(200);
      const ended = await waitDone(job.id);
      expect(ended.state).toBe("cancelled");
      expect((await fetch(`${server.url}/v1/jobs/${job.id}`, { method: "DELETE" })).status).toBe(409);
    } finally {
      delete process.env.FAKE_ABIMG_DELAY_MS;
    }
  });

  test("SSE streams snapshot, progress, images and end, and replays after Last-Event-ID", async () => {
    process.env.FAKE_ABIMG_DELAY_MS = "200";
    try {
      const job = (await (await postJson("/v1/generate", { prompt: "stream", count: 2 })).json()) as Job;
      const response = await get(`/v1/jobs/${job.id}/events`);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      const messages = parseSse(await response.text());
      expect(messages[0]?.event).toBe("snapshot");
      const types = messages.map((m) => m.event);
      expect(types).toContain("progress");
      expect(types.filter((t) => t === "image")).toHaveLength(2);
      expect(types[types.length - 1]).toBe("end");
      const lastId = Number(messages[messages.length - 1]?.id);
      expect(Number.isInteger(lastId)).toBe(true);
      const replay = parseSse(
        await (await get(`/v1/jobs/${job.id}/events`, { headers: { "last-event-id": String(lastId - 2) } })).text(),
      );
      expect(replay.map((m) => m.event)[0]).toBe("snapshot");
      expect(replay.length).toBeGreaterThanOrEqual(2);
      expect(replay.map((m) => m.event)).toContain("end");
      expect((await get("/v1/jobs/nope/events")).status).toBe(404);
    } finally {
      delete process.env.FAKE_ABIMG_DELAY_MS;
    }
  });

  test("engine endpoints without a daemon", async () => {
    const status = (await (await get("/v1/engine")).json()) as Record<string, unknown>;
    expect(status).toMatchObject({ running: false, busy: false, loaded: false, socket: server.home.socket });
    expect(typeof status.current_version).toBe("string");
    const unload = await postJson("/v1/engine/unload", {});
    expect(unload.status).toBe(200);
    const load = await postJson("/v1/engine/load", {});
    expect(load.status).toBe(200);
  });
});
