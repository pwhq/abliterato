import { expect, test } from "bun:test";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { FIXTURE_PNG, mcpPost, startServer } from "./helpers";
import { JobSchema } from "../src/shared/job";

test("REST creation, MCP editing and resource reads share the same job queue, library and PNG bytes", async () => {
  const server = await startServer();
  try {
    const created = await fetch(server.url + "/v1/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "a lighthouse", seed: 19 }),
    });
    expect(created.status).toBe(202);
    const job = JobSchema.parse(await created.json());
    const events = await fetch(`${server.url}/v1/jobs/${job.id}/events`);
    expect(await events.text()).toContain("event: end");
    const done = JobSchema.parse(await (await fetch(`${server.url}/v1/jobs/${job.id}`)).json());
    expect(done.state).toBe("done");
    const source = done.images[0]!;
    const reply = await mcpPost(server.url, "tools/call", {
      name: "edit_image",
      arguments: { prompt: "nighttime", inputs: [source.path] },
    });
    const envelope = reply.messages.find((message) => message.result)?.result as { structuredContent: unknown };
    const edit = JobSchema.parse(envelope.structuredContent);
    expect(edit.state).toBe("done");
    expect(edit.run_id).not.toBe(done.run_id);
    const run = await (await fetch(`${server.url}/v1/runs/${edit.run_id}`)).json();
    expect(run.sources).toEqual([source.path]);
    expect(run.prompt).toBe("nighttime");
    const picture = edit.images[0]!;
    const resource = await mcpPost(server.url, "resources/read", { uri: picture.resource });
    const result = resource.messages.find((message) => message.result)?.result as { contents: { blob: string }[] };
    const bytes = Buffer.from(await (await fetch(server.url + picture.url)).arrayBuffer());
    expect(bytes).toEqual(Buffer.from(result.contents[0]!.blob, "base64"));
    expect(bytes).toEqual(Buffer.from(await Bun.file(FIXTURE_PNG).arrayBuffer()));
    // A pre-workspace run without metadata must still be usable from either client.
    const legacy = "20200101-010101";
    await mkdir(path.join(server.home.outputs, legacy));
    await writeFile(path.join(server.home.outputs, legacy, "old.png"), bytes);
    const old = await (await fetch(`${server.url}/v1/runs/${legacy}`)).json();
    expect(old.has_meta).toBe(false);
    expect(old.images[0].name).toBe("old.png");
  } finally {
    await server.stop();
  }
}, 15000);

test("rejecting a partially staged multipart batch leaves no uploads or runs behind", async () => {
  const server = await startServer();
  try {
    const data = new FormData();
    data.append("input", JSON.stringify({ prompt: "edit" }));
    data.append("files", new File([await Bun.file(FIXTURE_PNG).arrayBuffer()], "good.png"));
    data.append("files", new File(["not an image"], "bad.png"));
    const response = await fetch(server.url + "/v1/edit", { method: "POST", body: data });
    expect(response.status).toBe(415);
    expect((await response.json()).fields["files.1"]).toContain("bad.png");
    expect(await readdir(path.join(server.home.tmp, "uploads"))).toEqual([]);
    expect(await readdir(server.home.outputs)).toEqual([]);
  } finally {
    await server.stop();
  }
});
