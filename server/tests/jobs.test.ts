import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, copyFileSync } from "node:fs";
import path from "node:path";
import { fakeCommand, FIXTURE_PNG, tempHome } from "./helpers.ts";
import { JobQueue } from "../src/lib/jobs.ts";
import { EditInputSchema, GenerateInputSchema } from "../src/shared/inputs.ts";
import type { Job, JobEvent } from "../src/shared/job.ts";

let home: ReturnType<typeof tempHome>;
let queue: JobQueue;
const envKeys = ["FAKE_ABIMG_FAIL", "FAKE_ABIMG_SLOW_SIGTERM", "FAKE_ABIMG_DELAY_MS"];

beforeEach(() => {
  home = tempHome();
  for (const key of envKeys) {
    delete process.env[key];
  }
  queue = new JobQueue({ home, command: fakeCommand() });
});

afterEach(async () => {
  await queue.shutdown();
  for (const key of envKeys) {
    delete process.env[key];
  }
  home.cleanup();
});

const settled = (job: Job): boolean => job.state === "done" || job.state === "failed" || job.state === "cancelled";

describe("JobQueue", () => {
  test("runs a generate job and reports progress and images", async () => {
    const events: JobEvent[] = [];
    const submitted = queue.submit("generate", GenerateInputSchema.parse({ prompt: "a fox", count: 2, seed: 7 }));
    expect(submitted.success).toBe(true);
    if (!submitted.success) {
      return;
    }
    const job = submitted.data;
    expect(job.state).toBe("queued");
    expect(job.run_id).toMatch(/^\d{8}-\d{6}/);
    expect(existsSync(job.run_dir)).toBe(true);
    queue.subscribe(job.id, (event) => events.push(event));
    const done = await queue.wait(job.id, { timeoutMs: 10_000 });
    expect(done.state).toBe("done");
    expect(done.exit).toEqual({ code: 0, signal: null });
    expect(done.images.map((i) => i.name)).toEqual(["seed_7.png", "seed_8.png"]);
    expect(done.images[0]?.url).toBe(`/v1/runs/${job.run_id}/images/seed_7.png`);
    expect(done.images[0]?.resource).toBe(`abliterato://runs/${job.run_id}/seed_7.png`);
    expect(done.progress).toMatchObject({ done: 2, total: 2, phase: "finished" });
    const types = events.map((e) => e.type);
    expect(types).toContain("phase");
    expect(types).toContain("step");
    expect(types).toContain("progress");
    expect(types.filter((t) => t === "image")).toHaveLength(2);
    expect(types[types.length - 1]).toBe("end");
    expect(existsSync(path.join(job.run_dir, "run.json"))).toBe(true);
  });

  test("runs edits and reads failures from run.json", async () => {
    const src = path.join(home.home, "pics");
    mkdirSync(src);
    copyFileSync(FIXTURE_PNG, path.join(src, "one.png"));
    copyFileSync(FIXTURE_PNG, path.join(src, "two.png"));
    process.env.FAKE_ABIMG_FAIL = "one-unreadable";
    const submitted = queue.submit("edit", EditInputSchema.parse({ prompt: "make it blue", inputs: [src] }));
    expect(submitted.success).toBe(true);
    if (!submitted.success) {
      return;
    }
    expect(submitted.data.expected).toBe(2);
    const done = await queue.wait(submitted.data.id, { timeoutMs: 10_000 });
    expect(done.state).toBe("done");
    expect(done.images.map((i) => i.name)).toEqual(["one_edit.png"]);
    expect(done.failures).toEqual([{ source: path.join(src, "two.png"), error: "unreadable (not an image)" }]);
    expect(done.errors.some((e) => /skipping two\.png/.test(e))).toBe(true);
  });

  test("serialises jobs first in first out and reports queue positions", async () => {
    process.env.FAKE_ABIMG_DELAY_MS = "200";
    const first = queue.submit("generate", GenerateInputSchema.parse({ prompt: "one" }));
    const second = queue.submit("generate", GenerateInputSchema.parse({ prompt: "two" }));
    const third = queue.submit("generate", GenerateInputSchema.parse({ prompt: "three" }));
    if (!first.success || !second.success || !third.success) {
      throw new Error("submit failed");
    }
    await queue.wait(first.data.id, { timeoutMs: 4000, until: (job) => job.state === "running" });
    expect(queue.get(first.data.id)?.state).toBe("running");
    expect(queue.get(second.data.id)?.queue_position).toBe(0);
    expect(queue.get(third.data.id)?.queue_position).toBe(1);
    const a = await queue.wait(first.data.id, { timeoutMs: 10_000 });
    const b = await queue.wait(second.data.id, { timeoutMs: 10_000 });
    const c = await queue.wait(third.data.id, { timeoutMs: 10_000 });
    expect([a.state, b.state, c.state]).toEqual(["done", "done", "done"]);
    expect(new Date(b.started ?? 0).getTime()).toBeGreaterThanOrEqual(new Date(a.finished ?? 0).getTime());
    expect(new Date(c.started ?? 0).getTime()).toBeGreaterThanOrEqual(new Date(b.finished ?? 0).getTime());
  });

  test("cancels queued jobs at once and running jobs with SIGTERM", async () => {
    process.env.FAKE_ABIMG_DELAY_MS = "400";
    const running = queue.submit("generate", GenerateInputSchema.parse({ prompt: "slow", count: 3 }));
    const waiting = queue.submit("generate", GenerateInputSchema.parse({ prompt: "later" }));
    if (!running.success || !waiting.success) {
      throw new Error("submit failed");
    }
    const cancelledQueued = queue.cancel(waiting.data.id);
    expect(cancelledQueued.success && cancelledQueued.data.state).toBe("cancelled");
    const started = await queue.wait(running.data.id, {
      timeoutMs: 4000,
      until: (job) => job.progress.phase === "generating",
    });
    expect(started.progress.phase).toBe("generating");
    const cancelledRunning = queue.cancel(running.data.id);
    expect(cancelledRunning.success && cancelledRunning.data.state).toBe("running");
    const ended = await queue.wait(running.data.id, { timeoutMs: 10_000 });
    expect(ended.state).toBe("cancelled");
    expect(ended.exit?.signal === "SIGTERM" || ended.exit?.code === 143).toBe(true);
    expect(queue.cancel(running.data.id).success).toBe(false);
  });

  test("keeps images the engine finishes after a cancel", async () => {
    process.env.FAKE_ABIMG_DELAY_MS = "300";
    process.env.FAKE_ABIMG_SLOW_SIGTERM = "1";
    const job = queue.submit("generate", GenerateInputSchema.parse({ prompt: "slow", count: 3 }));
    if (!job.success) {
      throw new Error("submit failed");
    }
    const started = await queue.wait(job.data.id, {
      timeoutMs: 4000,
      until: (job) => job.progress.phase === "generating",
    });
    expect(started.progress.phase).toBe("generating");
    expect(started.images).toHaveLength(0);
    queue.cancel(job.data.id);
    const ended = await queue.wait(job.data.id, { timeoutMs: 10_000 });
    expect(ended.state).toBe("cancelled");
    expect(ended.images.length).toBeGreaterThanOrEqual(1);
    expect(ended.images.length).toBeLessThan(3);
  });

  test("cancelling during the engine status check never starts the worker or stalls the next job", async () => {
    const probe = Promise.withResolvers<boolean>();
    queue = new JobQueue({ home, command: fakeCommand(), engineBusy: () => probe.promise });
    const first = queue.submit("generate", GenerateInputSchema.parse({ prompt: "first" }));
    const next = queue.submit("generate", GenerateInputSchema.parse({ prompt: "second" }));
    if (!first.success || !next.success) {
      throw new Error("submit failed");
    }
    try {
      const starting = await queue.wait(first.data.id, {
        timeoutMs: 4000,
        until: (job) => job.progress.phase === "starting",
      });
      expect(starting.progress.phase).toBe("starting");
      expect(queue.cancel(first.data.id).success).toBe(true);
    } finally {
      probe.resolve(false);
    }
    const stopped = await queue.wait(first.data.id, { timeoutMs: 10000 });
    expect(stopped.state).toBe("cancelled");
    expect(stopped.exit).toBeNull();
    expect(stopped.images).toEqual([]);
    expect(existsSync(path.join(stopped.run_dir, "run.json"))).toBe(false);
    expect((await queue.wait(next.data.id, { timeoutMs: 10000 })).state).toBe("done");
  });

  test("fails with the engine's reason when nothing is produced, and on crashes", async () => {
    process.env.FAKE_ABIMG_FAIL = "no-images";
    const empty = queue.submit("generate", GenerateInputSchema.parse({ prompt: "x" }));
    if (!empty.success) {
      throw new Error("submit failed");
    }
    const failed = await queue.wait(empty.data.id, { timeoutMs: 10_000 });
    expect(failed.state).toBe("failed");
    expect(failed.errors).toContain("error: no images were produced");
    process.env.FAKE_ABIMG_FAIL = "crash";
    const crash = queue.submit("generate", GenerateInputSchema.parse({ prompt: "x", count: 2 }));
    if (!crash.success) {
      throw new Error("submit failed");
    }
    const crashed = await queue.wait(crash.data.id, { timeoutMs: 10_000 });
    expect(crashed.state).toBe("done"); // one image landed before the crash
    expect(crashed.images).toHaveLength(1);
    expect(crashed.errors.some((e) => e.startsWith("Traceback"))).toBe(true);
    expect(crashed.exit?.code).toBe(1);
  });

  test("wait honours until and timeouts, and recent() lists the active job first", async () => {
    process.env.FAKE_ABIMG_DELAY_MS = "300";
    const job = queue.submit("generate", GenerateInputSchema.parse({ prompt: "x", count: 2 }));
    if (!job.success) {
      throw new Error("submit failed");
    }
    const early = await queue.wait(job.data.id, { timeoutMs: 50 });
    expect(settled(early)).toBe(false);
    const firstImage = await queue.wait(job.data.id, { timeoutMs: 10_000, until: (j) => j.images.length >= 1 });
    expect(firstImage.images.length).toBeGreaterThanOrEqual(1);
    expect(queue.recent()[0]?.id).toBe(job.data.id);
    await queue.wait(job.data.id, { timeoutMs: 10_000 });
  });

  test("evicts old finished jobs", async () => {
    const small = new JobQueue({ home, command: fakeCommand(), keep: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const job = small.submit("generate", GenerateInputSchema.parse({ prompt: `n${i}` }));
      if (job.success) {
        ids.push(job.data.id);
        await small.wait(job.data.id, { timeoutMs: 10_000 });
      }
    }
    small.submit("generate", GenerateInputSchema.parse({ prompt: "trigger" }));
    expect(small.get(ids[0] ?? "")).toBeNull();
    expect(small.get(ids[3] ?? "")).not.toBeNull();
    await small.shutdown();
  });
});
