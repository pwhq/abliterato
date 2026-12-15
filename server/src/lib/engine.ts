import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { Socket } from "node:net";
import { codeVersion } from "./code-version.ts";
import type { Home } from "./home.ts";
import { CLI_PATH } from "./runner.ts";
import { ENGINE_IDLE_MINUTES, ENGINE_MEMORY_NOTE, type EngineStatus } from "../shared/engine.ts";
import { fail, succeed, type DomainResult } from "../shared/result.ts";

export interface EngineOptions {
  home: Home;
  command?: string[];
  isJobRunning: () => boolean;
}

interface DaemonReply {
  msg?: string;
  pid?: number;
  version?: string;
  done?: boolean;
}

/** One request over the daemon's unix socket: a JSON line in, the first JSON line out (or null). */
export function talk(socket: string, message: Record<string, unknown>, timeoutMs = 1500): Promise<DaemonReply | null> {
  return new Promise((resolve) => {
    if (!existsSync(socket)) {
      resolve(null);
      return;
    }
    let settled = false;
    const conn = new Socket();
    let buffer = "";
    const done = (value: DaemonReply | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      conn.destroy();
      resolve(value);
    };
    conn.setTimeout(timeoutMs, () => done(null));
    conn.on("error", () => done(null));
    conn.on("close", () => done(null));
    conn.on("connect", () => conn.write(`${JSON.stringify(message)}\n`));
    conn.on("data", (chunk) => {
      buffer += chunk.toString();
      const at = buffer.indexOf("\n");
      if (at >= 0) {
        try {
          done(JSON.parse(buffer.slice(0, at)) as DaemonReply);
        } catch {
          done(null);
        }
      }
    });
    try {
      // Bun can raise synchronously when the socket file is gone, so the listeners go on first.
      conn.connect({ path: socket });
    } catch {
      done(null);
    }
  });
}

function socketAccepts(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const conn = new Socket();
    const finish = (value: boolean): void => {
      if (!settled) {
        settled = true;
        conn.destroy();
        resolve(value);
      }
    };
    conn.on("connect", () => finish(true));
    conn.on("error", () => finish(false));
    conn.on("close", () => finish(false));
    conn.setTimeout(1500, () => finish(false));
    try {
      conn.connect({ path: socket });
    } catch {
      finish(false);
    }
  });
}

export interface Engine {
  status(): Promise<EngineStatus>;
  load(): Promise<DomainResult<EngineStatus>>;
  unload(force: boolean): Promise<DomainResult<EngineStatus>>;
  busy(): Promise<boolean>;
}

export function createEngine(options: EngineOptions): Engine {
  const { home } = options;
  const command = options.command ?? [home.cli];
  const base = (): EngineStatus => ({
    running: false,
    busy: false,
    loaded: false,
    pid: null,
    version: null,
    current_version: codeVersion(home.lib),
    stale: false,
    restarted: false,
    socket: home.socket,
    idle_timeout_min: ENGINE_IDLE_MINUTES,
    memory_note: home.portable ? "The portable CPU engine loads for each job and releases memory on exit." : ENGINE_MEMORY_NOTE,
  });

  const run = (args: string[]): Promise<{ code: number | null; out: string }> =>
    new Promise((resolve) => {
      const [exe, ...lead] = command;
      const child = spawn(exe ?? home.cli, [...lead, ...args], {
        cwd: home.home,
        env: { ...process.env, PATH: CLI_PATH, PYTHONUNBUFFERED: "1", ABIMG_HOME: home.home },
      });
      let out = "";
      child.stdout?.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr?.on("data", (d: Buffer) => (out += d.toString()));
      child.on("error", (e) => resolve({ code: null, out: e.message }));
      child.on("close", (code) => resolve({ code, out: out.trim() }));
    });

  const status = async (): Promise<EngineStatus> => {
    const current = base();
    if (home.portable) {return { ...current, busy: options.isJobRunning() };}
    const reply = await talk(home.socket, { cmd: "status" });
    if (reply?.msg) {
      const m = /pid (\d+), loaded=(.*)$/.exec(reply.msg);
      return {
        ...current,
        running: true,
        pid: m ? Number(m[1]) : (reply.pid ?? null),
        loaded: m ? m[2] !== "None" : false,
        version: reply.version ?? null,
        stale: !!current.current_version && reply.version !== current.current_version,
      };
    }
    if (existsSync(home.socket) && (await socketAccepts(home.socket))) {
      return { ...current, running: true, busy: true };
    }
    return current;
  };

  return {
    status,
    busy: async () => !home.portable && (await status()).busy,
    async load() {
      if (home.portable) {return fail(409, "The CPU engine loads on demand. Submit a generation or edit job directly.");}
      const result = await run(["serve"]);
      if (result.code !== 0) {
        return fail(503, `Could not start the engine daemon: ${result.out || `exit ${result.code}`}`);
      }
      await new Promise((r) => setTimeout(r, 300));
      return succeed(await status());
    },
    async unload(force) {
      if (options.isJobRunning() && !force) {
        return fail(409, "A job is running; cancel it first or pass force.");
      }
      if (home.portable) {return succeed(await status());}
      await talk(home.socket, { cmd: "stop" }, 5000);
      await new Promise((r) => setTimeout(r, 400));
      return succeed(await status());
    },
  };
}
