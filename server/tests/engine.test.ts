import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fakeCommand, fakeDaemon, FIXTURE_PNG, tempHome } from "./helpers.ts";
import { createEngine } from "../src/lib/engine.ts";
import { HAS_SIPS, preview } from "../src/lib/images.ts";

let home: ReturnType<typeof tempHome>;
let daemon: { stop: () => void } | null = null;

beforeEach(() => {
  home = tempHome();
});

afterEach(() => {
  daemon?.stop();
  daemon = null;
  home.cleanup();
});

describe("engine", () => {
  test("reads a fresh daemon's status", async () => {
    daemon = fakeDaemon(home.socket, "fresh", home.lib);
    const engine = createEngine({ home, command: fakeCommand(), isJobRunning: () => false });
    const status = await engine.status();
    expect(status).toMatchObject({ running: true, busy: false, loaded: false, pid: 4242, stale: false });
    expect(status.version).toBe(status.current_version);
  });

  test("flags stale and unversioned daemons", async () => {
    daemon = fakeDaemon(home.socket, "stale", home.lib);
    const engine = createEngine({ home, command: fakeCommand(), isJobRunning: () => false });
    expect((await engine.status()).stale).toBe(true);
    daemon.stop();
    daemon = fakeDaemon(home.socket, "old", home.lib);
    const old = await engine.status();
    expect(old).toMatchObject({ running: true, version: null, stale: true });
  });

  test("reports a busy daemon that accepts but does not answer", async () => {
    daemon = fakeDaemon(home.socket, "busy", home.lib);
    const engine = createEngine({ home, command: fakeCommand(), isJobRunning: () => false });
    const status = await engine.status();
    expect(status).toMatchObject({ running: true, busy: true });
    expect(await engine.busy()).toBe(true);
  });

  test("unload stops the daemon and refuses while a job runs", async () => {
    daemon = fakeDaemon(home.socket, "fresh", home.lib);
    let running = true;
    const engine = createEngine({ home, command: fakeCommand(), isJobRunning: () => running });
    const refused = await engine.unload(false);
    expect(!refused.success && refused.error.status).toBe(409);
    running = false;
    const stopped = await engine.unload(false);
    expect(stopped.success && stopped.data.running).toBe(false);
  });

  test("load runs `serve` through the CLI", async () => {
    const engine = createEngine({ home, command: fakeCommand(), isJobRunning: () => false });
    const loaded = await engine.load();
    expect(loaded.success).toBe(true);
  });
});

describe("previews", () => {
  test.skipIf(!HAS_SIPS)("downscales with sips, caches by mtime and serves originals untouched", async () => {
    const small = await preview(FIXTURE_PNG, { max: 32, format: "jpeg", cacheDir: home.tmp, runId: "r" });
    expect(small.success && small.data.mimeType).toBe("image/jpeg");
    expect(small.success && small.data.downscaled).toBe(true);
    expect(small.success && small.data.bytes.length).toBeGreaterThan(0);
    const again = await preview(FIXTURE_PNG, { max: 32, format: "jpeg", cacheDir: home.tmp, runId: "r" });
    expect(again.success && again.data.path).toBe(small.success ? small.data.path : "");
    const original = await preview(FIXTURE_PNG, { max: 1024, format: "png", cacheDir: home.tmp, runId: "r" });
    expect(original.success && original.data.downscaled).toBe(false);
    expect(original.success && original.data.path).toBe(FIXTURE_PNG);
    const png = await preview(FIXTURE_PNG, { max: 16, format: "png", cacheDir: home.tmp, runId: "r" });
    expect(png.success && [png.data.width, png.data.height]).toEqual([16, 16]);
  });
});
