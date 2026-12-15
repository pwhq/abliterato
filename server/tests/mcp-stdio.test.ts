import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { BUN, FAKE_CLI, tempHome } from "./helpers.ts";

let home: ReturnType<typeof tempHome>;
let client: Client;

beforeAll(async () => {
  home = tempHome();
  client = new Client({ name: "stdio-test", version: "0" });
  const transport = new StdioClientTransport({
    command: BUN,
    args: [path.join(import.meta.dir, "..", "src", "stdio.ts")],
    env: { ...(process.env as Record<string, string>), ABIMG_HOME: home.home, ABLITERATO_CLI: `${BUN} ${FAKE_CLI}` },
    stderr: "pipe",
  });
  await client.connect(transport);
});

afterAll(async () => {
  await client.close();
  home.cleanup();
});

describe("MCP over stdio with the official client", () => {
  test("lists tools and calls engine_status and generate_image", async () => {
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("generate_image");
    const status = await client.callTool({ name: "engine_status", arguments: {} });
    expect(status.structuredContent).toMatchObject({ running: false });
    const generated = await client.callTool({ name: "generate_image", arguments: { prompt: "stdio fox", seed: 9 } });
    expect(generated.isError).toBeFalsy();
    expect(generated.structuredContent).toMatchObject({ state: "done", images: [{ name: "seed_9.png" }] });
    const resources = await client.listResources();
    expect(resources.resources.length).toBeGreaterThan(0);
  }, 20_000);
});
