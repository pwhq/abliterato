import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp, type App } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { codeVersion } from "../src/lib/code-version.ts";
import type { Home } from "../src/lib/home.ts";
import { createServices, type Services } from "../src/services.ts";

export const FAKE_CLI = path.join(import.meta.dir, "fake-abimg.ts");
export const FIXTURE_PNG = path.join(import.meta.dir, "fixtures", "tiny.png");
export const BUN = process.execPath;

/** A throwaway ABIMG_HOME with outputs/, .tmp/ and a fake lib/ so the code version is computable. */
export function tempHome(): Home & { cleanup: () => void } {
  const home = mkdtempSync(path.join(tmpdir(), "abliterato-test-"));
  mkdirSync(path.join(home, "outputs"));
  mkdirSync(path.join(home, ".tmp"));
  mkdirSync(path.join(home, "lib"));
  writeFileSync(path.join(home, "lib", "abimg_cli.py"), "# fake engine\n");
  writeFileSync(path.join(home, "abimg"), "#!/bin/sh\nexit 0\n");
  return {
    home,
    source: "env",
    cli: path.join(home, "abimg"),
    lib: path.join(home, "lib"),
    outputs: path.join(home, "outputs"),
    socket: path.join(home, ".abimg.sock"),
    tmp: path.join(home, ".tmp"),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

export function fakeCommand(): string[] {
  return [BUN, FAKE_CLI];
}

export interface TestServer {
  url: string;
  services: Services;
  app: App;
  home: ReturnType<typeof tempHome>;
  stop: () => Promise<void>;
}

export async function startServer(
  options: { config?: Partial<Config>; env?: Record<string, string> } = {},
): Promise<TestServer> {
  const home = tempHome();
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(options.env ?? {})) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  const services = createServices({ home, command: fakeCommand() });
  const config: Config = { port: 0, bind: "127.0.0.1", token: null, allowedHosts: [], ...options.config };
  const app = createApp(services, config, { markPng: FIXTURE_PNG });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 255,
    fetch: (request) => app.fetch(request),
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    services,
    app,
    home,
    stop: async () => {
      await services.jobs.shutdown();
      await app.close();
      server.stop(true);
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
      home.cleanup();
    },
  };
}

export async function poll<T>(fn: () => Promise<T>, until: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (until(value)) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting: ${JSON.stringify(value).slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

export interface SseMessage {
  id: string | null;
  event: string;
  data: string;
}

/** Splits a text/event-stream body into messages (comment keepalives dropped). */
export function parseSse(text: string): SseMessage[] {
  const messages: SseMessage[] = [];
  for (const block of text.split(/\n\n+/)) {
    let id: string | null = null;
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":") || !line.trim()) {
        continue;
      }
      const at = line.indexOf(":");
      const field = line.slice(0, at);
      const value = line.slice(at + 1).replace(/^ /, "");
      if (field === "id") {
        id = value;
      } else if (field === "event") {
        event = value;
      } else if (field === "data") {
        data.push(value);
      }
    }
    if (data.length) {
      messages.push({ id, event, data: data.join("\n") });
    }
  }
  return messages;
}

export const LEGACY_MCP_VERSION = "2025-06-18";

let rpcId = 0;

/** One JSON-RPC call over POST /mcp as a 2025-era client; returns every JSON-RPC message in the response. */
export async function mcpPost(
  url: string,
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; messages: Record<string, unknown>[]; contentType: string }> {
  const id = ++rpcId;
  const response = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": LEGACY_MCP_VERSION,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    return {
      status: response.status,
      contentType,
      messages: parseSse(text).map((m) => JSON.parse(m.data) as Record<string, unknown>),
    };
  }
  return { status: response.status, contentType, messages: text ? [JSON.parse(text) as Record<string, unknown>] : [] };
}

/** A fake daemon on a unix socket: answers status/stop like the Python one. */
export function fakeDaemon(
  socketPath: string,
  mode: "fresh" | "stale" | "busy" | "old",
  lib: string,
): { stop: () => void } {
  const version = mode === "fresh" ? codeVersion(lib) : mode === "stale" ? "000000000000" : null;
  let stopped = false;
  const listener = Bun.listen<{ buffer: string }>({
    unix: socketPath,
    socket: {
      open(socket) {
        socket.data = { buffer: "" };
      },
      data(socket, chunk) {
        if (mode === "busy") {
          return;
        }
        socket.data.buffer += chunk.toString();
        const at = socket.data.buffer.indexOf("\n");
        if (at < 0) {
          return;
        }
        const request = JSON.parse(socket.data.buffer.slice(0, at)) as { cmd?: string };
        if (request.cmd === "stop") {
          socket.write('{"done":true,"msg":"stopping"}\n');
          socket.end();
          stopped = true;
          listener.stop(true);
          try {
            rmSync(socketPath);
          } catch {}
          return;
        }
        const reply: Record<string, unknown> = { done: true, msg: "running pid 4242, loaded=None", pid: 4242 };
        if (version) {
          reply.version = version;
        }
        socket.write(`${JSON.stringify(reply)}\n`);
        socket.end();
      },
    },
  });
  return {
    stop: () => {
      if (!stopped) {
        listener.stop(true);
        try {
          rmSync(socketPath);
        } catch {}
      }
    },
  };
}
