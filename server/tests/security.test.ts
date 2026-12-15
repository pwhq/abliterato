import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startServer, type TestServer } from "./helpers.ts";
import { readConfig } from "../src/config.ts";

let open: TestServer;
let locked: TestServer;

beforeAll(async () => {
  open = await startServer();
  locked = await startServer({ config: { token: "secret-token" } });
});

afterAll(async () => {
  await open.stop();
  await locked.stop();
});

describe("guards", () => {
  test("refuses foreign Host headers and cross-origin requests, and never answers preflights", async () => {
    expect((await fetch(`${open.url}/v1/health`, { headers: { host: "evil.example" } })).status).toBe(403);
    expect((await fetch(`${open.url}/v1/health`, { headers: { host: "localhost:9" } })).status).toBe(200);
    expect((await fetch(`${open.url}/v1/health`, { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(`${open.url}/v1/health`, { headers: { origin: "http://localhost:3000" } })).status).toBe(200);
    expect((await fetch(`${open.url}/v1/health`, { headers: { origin: "null" } })).status).toBe(403);
    const preflight = await fetch(`${open.url}/v1/generate`, {
      method: "OPTIONS",
      headers: { origin: "http://localhost:3000", "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    const mcp = await fetch(`${open.url}/mcp`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: "{}",
    });
    expect(mcp.status).toBe(403);
  });

  test("requires the bearer token when configured, except on public paths", async () => {
    expect((await fetch(`${locked.url}/v1/health`)).status).toBe(200);
    expect((await fetch(`${locked.url}/`)).status).toBe(200);
    const denied = await fetch(`${locked.url}/v1/engine`);
    expect(denied.status).toBe(401);
    expect(denied.headers.get("www-authenticate")).toContain("Bearer");
    expect((await fetch(`${locked.url}/v1/engine`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await fetch(`${locked.url}/v1/engine`, { headers: { authorization: "Bearer secret-token" } })).status).toBe(
      200,
    );
    const mcp = await fetch(`${locked.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(mcp.status).toBe(401);
  });

  test("config refuses a non-loopback bind without a token", () => {
    expect(() => readConfig({ ABLITERATO_BIND: "0.0.0.0" })).toThrow(/ABLITERATO_TOKEN/);
    expect(
      readConfig({
        ABLITERATO_BIND: "0.0.0.0",
        ABLITERATO_TOKEN: "t",
        ABLITERATO_ALLOWED_HOSTS: "mac.local, 10.0.0.5",
      }),
    ).toMatchObject({
      bind: "0.0.0.0",
      token: "t",
      allowedHosts: ["mac.local", "10.0.0.5"],
    });
    expect(readConfig({})).toMatchObject({ port: 4848, bind: "127.0.0.1", token: null });
    expect(() => readConfig({ ABLITERATO_PORT: "abc" })).toThrow(/port/);
  });
});
