import { spawn, type ChildProcess } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pngSize } from "./png.ts";
import { LineSplitter, parseLine, type ProgressEvent } from "./progress.ts";

export type RunnerEvent =
  | ProgressEvent
  | { type: "image"; name: string; path: string; w: number; h: number }
  | { type: "spawn-error"; message: string };

export interface RunExit {
  code: number | null;
  signal: string | null;
}

export interface RunnerOptions {
  /** The executable and leading arguments; the CLI's own arguments follow. */
  command: string[];
  args: string[];
  prompt: string;
  runDir: string;
  cwd: string;
  env: Record<string, string>;
  onEvent: (event: RunnerEvent) => void;
}

export interface RunHandle {
  cancel: () => void;
  done: Promise<RunExit>;
  readonly pid: number | undefined;
}

export const CLI_PATH = process.platform === "win32" ? process.env.PATH ?? "" : "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin";
const IMAGE_POLL_MS = 400;
const SETTLE_MS = 150;

/** Spawns one engine run and reports progress and images as they land, the way the desktop app does. */
export function spawnRun(options: RunnerOptions): RunHandle {
  const [exe, ...lead] = options.command;
  if (!exe) {
    throw new Error("runner: empty command");
  }
  const full = [...lead, ...options.args, "-o", `${options.runDir}/`, "--", options.prompt];
  const child: ChildProcess = spawn(exe, full, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
  const seen = new Set<string>();
  let scanning: Promise<void> | null = null;
  let again = false;
  let closed = false;

  // One directory scan at a time; a request that arrives mid-scan queues one more pass so a PNG written
  // after the in-flight readdir is still picked up before the caller's promise resolves.
  const scan = (): Promise<void> => {
    if (scanning) {
      again = true;
      return scanning;
    }
    scanning = (async () => {
      do {
        again = false;
        await scanOnce();
      } while (again);
    })().finally(() => {
      scanning = null;
    });
    return scanning;
  };

  const scanOnce = async (): Promise<void> => {
    {
      let files: string[] = [];
      try {
        files = (await readdir(options.runDir)).filter((f) => f.endsWith(".png"));
      } catch {}
      for (const name of files.sort()) {
        if (seen.has(name)) {
          continue;
        }
        const file = path.join(options.runDir, name);
        const size = pngSize(file);
        await new Promise((r) => setTimeout(r, SETTLE_MS));
        let bytes = 0;
        try {
          bytes = (await stat(file)).size;
        } catch {}
        if (!size || bytes === 0) {
          continue;
        }
        seen.add(name);
        options.onEvent({ type: "image", name, path: file, w: size[0], h: size[1] });
      }
    }
  };

  const splitter = new LineSplitter();
  const onLine = (line: string): void => {
    for (const event of parseLine(line)) {
      options.onEvent(event);
      if (event.type === "progress") {
        scan().catch(() => {});
      }
    }
  };
  const onData = (chunk: Buffer): void => {
    for (const line of splitter.push(chunk.toString())) {
      onLine(line);
    }
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);
  const poll = setInterval(() => scan().catch(() => {}), IMAGE_POLL_MS);

  const done = new Promise<RunExit>((resolve) => {
    child.on("error", (error) => {
      options.onEvent({ type: "spawn-error", message: error.message });
    });
    child.on("close", (code, signal) => {
      closed = true;
      clearInterval(poll);
      const rest = splitter.flush();
      if (rest) {
        onLine(rest);
      }
      scan()
        .catch(() => {})
        .finally(() => resolve({ code, signal }));
    });
  });

  return {
    cancel: () => {
      if (!closed) {
        child.kill("SIGTERM");
      }
    },
    done,
    get pid() {
      return child.pid;
    },
  };
}
