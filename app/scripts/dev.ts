// Live editing for the desktop app: `bun run dev:app`.
// Renderer and asset changes are applied by the app itself (app/src/dev.js: CSS restyles in place, anything else
// reloads the window). Electron asks to restart for main-process changes once the workspace is idle.
//
// `bun run dev:app --fresh` is the real first run on an empty scratch home: the real downloads from Hugging Face
// (2.5 GB for chat) and the real chat helper, without touching the checkout's own models. Add `--keep` to carry on
// in the same scratch home without downloading again.
// `bun run dev:app --fresh --demo` is for working on the screens quickly: a slow local stand-in for Hugging Face
// serving small random files, and a stand-in chat helper (the tests' fixture) that answers "Local reply: …" and
// uses a tool for a few set phrases, such as "Draw a lighthouse" or "Check in every week".
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const APP = path.resolve(import.meta.dir, "..");
const SRC = path.join(APP, "src");

const require = createRequire(import.meta.url);
const preview: Record<string, string> = {};

async function fresh(demo: boolean, keep: boolean): Promise<void> {
  const home = path.join(os.tmpdir(), demo ? "abliterato-demo" : "abliterato-fresh");
  const location = path.join(os.tmpdir(), `${path.basename(home)}-location.json`);
  if (!keep) {
    rmSync(location, { force: true });
    rmSync(home, { recursive: true, force: true });
  }
  mkdirSync(home, { recursive: true });
  // Reuse the checkout's drawing tools, so a picture download does not reinstall them.
  const venv = path.resolve(APP, "..", ".venv");
  if (existsSync(venv) && !existsSync(path.join(home, ".venv"))) {
    symlinkSync(venv, path.join(home, ".venv"));
  }
  Object.assign(preview, {
    ABIMG_HOME: home,
    ABIMG_USERDATA: path.join(home, "profile"),
    ABIMG_SOCK: path.join(os.tmpdir(), `${path.basename(home)}.sock`),
    ABIMG_LOCATION_FILE: location,
  });
  console.log(`[dev] first run in ${home}${demo ? " (stand-in downloads and chat)" : " (real downloads)"}`);
  if (demo) {
    await standIns(home);
  }
}

/** Small random files behind a local stand-in for Hugging Face, and the tests' chat helper to answer with. */
async function standIns(home: string): Promise<void> {
  const { makeEntry, manifestFor, startFakeHf } = require("../test/fake_hf.js");
  // The stand-in files are not real AI files, so the preview answers with the tests' chat helper.
  const workers = path.join(home, "helpers");
  mkdirSync(workers, { recursive: true });
  execFileSync(
    "bun",
    [
      "build",
      "--compile",
      "--env=disable",
      path.join(APP, "test/fixtures/workers.ts"),
      "--outfile",
      path.join(workers, "abliterato-chat"),
    ],
    { stdio: "ignore" },
  );
  const controls = path.join(APP, "vendor", "workspace", `${process.platform}-${process.arch}`, "abliterato-controls");
  if (existsSync(controls)) {
    symlinkSync(controls, path.join(workers, "abliterato-controls"));
  }
  const MB = 1e6;
  const chat = [
    { id: "preview-27b", name: "Most capable", memoryGB: 32, size: 20 * MB },
    { id: "preview-9b", name: "Balanced", memoryGB: 12, size: 7 * MB },
    { id: "preview-4b", name: "Quick", memoryGB: 8, size: 3 * MB },
  ].map((item) => ({ ...item, made: makeEntry(`${item.id}.gguf`, item.size) }));
  const pictures = makeEntry("pictures.bin", 24 * MB);
  const hf = await startFakeHf({
    files: [...chat.map((item) => item.made), pictures],
    slowMs: Number(process.env.PREVIEW_SLOW_MS) || 40,
  });
  const catalog = path.join(home, "catalog.json");
  writeFileSync(
    catalog,
    JSON.stringify(
      chat.map(({ id, name, memoryGB, made }) => ({
        id,
        name,
        memoryGB,
        repo: `preview/${id}`,
        revision: "a".repeat(40),
        file: made.entry,
      })),
    ),
  );
  const manifest = path.join(home, "pictures.json");
  writeFileSync(manifest, JSON.stringify({ ...manifestFor([pictures], { hosts: hf.hosts }), minimum_memory_gb: 1 }));
  Object.assign(preview, {
    ABIMG_MODELS_MANIFEST: manifest,
    ABIMG_CHAT_CATALOG: catalog,
    ABIMG_HF_BASE: hf.base,
    ABIMG_WORKERS: workers,
  });
}

const electron = require("electron") as unknown as string;
let child: ChildProcess | null = null;
let stopping = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function start(restarted: boolean): void {
  const env = { ...process.env, ABIMG_DEV: "1", ...preview };
  if (restarted) {
    Object.assign(env, { ABIMG_DEV_RESTART: "1" });
  }
  const current = spawn(electron, ["."], { cwd: APP, env, stdio: "inherit" });
  child = current;
  current.on("exit", (code) => {
    if (child !== current) {
      return;
    }
    child = null;
    if (stopping) {
      return;
    }
    if (code === 75) {
      // The app asked to be restarted (an idle source reload, a new storage folder or the permission guide).
      console.log("[dev] the app asked to restart");
      start(true);
      return;
    }
    if (code === 0) {
      process.exit(0);
    }
    console.log(`[dev] the app exited with code ${code}; waiting for a change to start it again`);
  });
}

async function stop(): Promise<void> {
  const current = child;
  if (!current) {
    return;
  }
  const exited = new Promise<void>((resolve) => current.once("exit", () => resolve()));
  current.kill("SIGTERM");
  const force = setTimeout(() => current.kill("SIGKILL"), 4000);
  await exited;
  clearTimeout(force);
}

// While Electron is alive it handles changes itself: only it knows if a turn or approval is still active.
// Keep a watcher here so fixing a startup error can bring an exited app back.
watch(SRC, { recursive: true }, (_event, file) => {
  if (child || stopping || !file || path.basename(file).startsWith(".")) {
    return;
  }
  if (timer) {
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    if (!child && !stopping) {
      start(true);
    }
  }, 150);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopping = true;
    stop()
      .catch(console.error)
      .finally(() => process.exit(0));
  });
}

if (process.argv.includes("--fresh")) {
  await fresh(process.argv.includes("--demo"), process.argv.includes("--keep"));
}
console.log("[dev] watching app/src: renderer changes apply live, main-process changes restart the app");
start(false);
