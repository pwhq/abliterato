import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { LEGACY_MCP_VERSION, mcpPost, startServer, type TestServer } from "./helpers.ts";

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server.stop();
});

interface RpcMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

const results = (messages: Record<string, unknown>[]): RpcMessage[] => messages as RpcMessage[];

describe("MCP over Streamable HTTP (2025-era stateless client)", () => {
  test("initialize advertises tools and resources with instructions", async () => {
    const { status, messages } = await mcpPost(server.url, "initialize", {
      protocolVersion: LEGACY_MCP_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(status).toBe(200);
    const init = results(messages).find((m) => m.result)?.result as Record<string, unknown>;
    expect(init.serverInfo).toMatchObject({ name: "abliterato", title: "Abliterato" });
    expect(init.capabilities).toMatchObject({ tools: {}, resources: {} });
    expect(String(init.instructions)).toContain("generate_image");
  });

  test("tools/list matches the shared definitions", async () => {
    const { messages } = await mcpPost(server.url, "tools/list");
    const tools = (
      results(messages).find((m) => m.result)?.result as {
        tools: { name: string; inputSchema: { required?: string[] } }[];
      }
    ).tools;
    expect(tools.map((t) => t.name)).toEqual([
      "generate_image",
      "edit_image",
      "get_job",
      "cancel_job",
      "list_runs",
      "get_run",
      "get_image",
      "engine_status",
      "engine_load",
      "engine_unload",
    ]);
    expect(tools[0]?.inputSchema.required).toEqual(["prompt"]);
  });

  test("tools/call generate_image waits, streams progress notifications and returns images", async () => {
    const { contentType, messages } = await mcpPost(server.url, "tools/call", {
      name: "generate_image",
      arguments: { prompt: "a fox", count: 2, seed: 5, include_preview: true },
      _meta: { progressToken: "p1" },
    });
    expect(contentType).toContain("text/event-stream");
    const progress = results(messages).filter((m) => m.method === "notifications/progress");
    expect(progress.length).toBeGreaterThan(0);
    expect(progress[0]?.params).toMatchObject({ progressToken: "p1", total: 2 });
    const final = results(messages).find((m) => m.result)?.result as {
      content: { type: string; text?: string; mimeType?: string; data?: string }[];
      structuredContent: { state: string; images: { name: string }[] };
      isError?: boolean;
    };
    expect(final.isError).toBeUndefined();
    expect(final.structuredContent.state).toBe("done");
    expect(final.structuredContent.images.map((i) => i.name)).toEqual(["seed_5.png", "seed_6.png"]);
    expect(final.content.filter((c) => c.type === "image")).toHaveLength(2);
    expect(final.content[0]?.type).toBe("text");
  });

  test("wait: false returns the job id and get_job long-polls; get_image returns inline image content", async () => {
    const started = await mcpPost(server.url, "tools/call", {
      name: "generate_image",
      arguments: { prompt: "later", wait: false },
    });
    const job = (
      results(started.messages).find((m) => m.result)?.result as {
        structuredContent: { id: string; state: string; run_id: string };
      }
    ).structuredContent;
    expect(job.state).toBe("queued");
    let final: { state: string; images: { name: string }[] } = { state: job.state, images: [] };
    for (let i = 0; i < 20 && final.state !== "done"; i++) {
      const polled = await mcpPost(server.url, "tools/call", {
        name: "get_job",
        arguments: { job_id: job.id, timeout_s: 5 },
      });
      final = (results(polled.messages).find((m) => m.result)?.result as { structuredContent: typeof final })
        .structuredContent;
    }
    expect(final.state).toBe("done");
    const image = await mcpPost(server.url, "tools/call", {
      name: "get_image",
      arguments: { run_id: job.run_id, file: final.images[0]?.name, max_size: 64 },
    });
    const content = (
      results(image.messages).find((m) => m.result)?.result as {
        content: { type: string; mimeType?: string; data?: string }[];
      }
    ).content;
    expect(content[1]).toMatchObject({
      type: "image",
      mimeType: existsSync("/usr/bin/sips") ? "image/jpeg" : "image/png",
    });
    expect(content[1]?.data?.length ?? 0).toBeGreaterThan(100);
    const recent = await mcpPost(server.url, "tools/call", { name: "get_job", arguments: {} });
    const items = (
      results(recent.messages).find((m) => m.result)?.result as { structuredContent: { items: { id: string }[] } }
    ).structuredContent.items;
    expect(items.map((i) => i.id)).toContain(job.id);
  });

  test("invalid arguments and unknown tools", async () => {
    const bad = await mcpPost(server.url, "tools/call", {
      name: "generate_image",
      arguments: { prompt: "x", size: "nope", extra: 1 },
    });
    const result = results(bad.messages).find((m) => m.result)?.result as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("invalid");
    const unknown = await mcpPost(server.url, "tools/call", { name: "nope", arguments: {} });
    expect(results(unknown.messages).find((m) => m.error)?.error?.message).toContain("Unknown tool");
  });

  test("resources list and read, including the image blob", async () => {
    const list = await mcpPost(server.url, "resources/list");
    const resources = (results(list.messages).find((m) => m.result)?.result as { resources: { uri: string }[] })
      .resources;
    expect(resources.length).toBeGreaterThan(0);
    const uri = resources[0]?.uri ?? "";
    const run = await mcpPost(server.url, "resources/read", { uri });
    const contents = (
      results(run.messages).find((m) => m.result)?.result as { contents: { mimeType: string; text?: string }[] }
    ).contents;
    expect(contents[0]?.mimeType).toBe("application/json");
    const parsed = JSON.parse(contents[0]?.text ?? "{}") as { images: { resource: string }[] };
    const image = await mcpPost(server.url, "resources/read", { uri: parsed.images[0]?.resource ?? "" });
    const blob = (
      results(image.messages).find((m) => m.result)?.result as { contents: { mimeType: string; blob?: string }[] }
    ).contents[0];
    expect(blob?.mimeType).toBe("image/png");
    expect(blob?.blob?.length ?? 0).toBeGreaterThan(100);
    const templates = await mcpPost(server.url, "resources/templates/list");
    expect(
      (results(templates.messages).find((m) => m.result)?.result as { resourceTemplates: unknown[] }).resourceTemplates,
    ).toHaveLength(2);
    const missing = await mcpPost(server.url, "resources/read", { uri: "abliterato://runs/../x" });
    expect(results(missing.messages).find((m) => m.error)).toBeDefined();
  });

  test("engine tools answer without a daemon", async () => {
    const status = await mcpPost(server.url, "tools/call", { name: "engine_status", arguments: {} });
    const result = results(status.messages).find((m) => m.result)?.result as {
      structuredContent: { running: boolean };
    };
    expect(result.structuredContent.running).toBe(false);
  });

  test("GET /mcp is not a session endpoint", async () => {
    const response = await fetch(`${server.url}/mcp`, { headers: { accept: "text/event-stream" } });
    expect([405, 400]).toContain(response.status);
  });
});
