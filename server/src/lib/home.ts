import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Where the engine's data lives (ABIMG_HOME) and how to invoke it. */
export interface Home {
  home: string;
  source: "env" | "repo" | "appsupport";
  /** The `abimg` wrapper to spawn (or a replacement command, see `command`). */
  cli: string;
  /** Directory holding lib/*.py, hashed for the engine code version. */
  lib: string;
  outputs: string;
  socket: string;
  tmp: string;
  portable?: boolean;
}

interface RuntimeJson {
  cli?: string;
  lib?: string;
  home?: string;
  backend?: string;
}

const portableHost = process.platform === 'win32' || process.platform === 'linux';
function appData(): string {
  if (process.platform === "win32") {
    return process.env.APPDATA ?? path.join(homedir(), "AppData", "Roaming");
  }
  if (process.platform === "linux") {
    return process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config");
  }
  return path.join(homedir(), "Library", "Application Support");
}
export const APP_SUPPORT_HOME = path.join(appData(), "Abliterato");

/** The desktop app records a storage folder the person chose in location.json, kept at the default place. */
export function installedHome(standard: string = APP_SUPPORT_HOME): string {
  try {
    const { home } = JSON.parse(readFileSync(path.join(standard, "location.json"), "utf8")) as { home?: unknown };
    if (typeof home === "string" && path.isAbsolute(home) && existsSync(home)) {
      return home;
    }
  } catch {
    // No choice recorded: the default folder is the home.
  }
  return standard;
}

/** Walk up from a directory to the folder that holds `abimg` and `lib/abimg_cli.py`. */
export function findRepoRoot(from: string): string | null {
  let dir = path.resolve(from);
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, "abimg")) && existsSync(path.join(dir, "lib", "abimg_cli.py"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

function readRuntimeJson(home: string): RuntimeJson | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(home, "runtime.json"), "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as RuntimeJson) : null;
  } catch {
    return null;
  }
}

function finish(home: string, source: Home["source"], cli: string, lib: string, env: NodeJS.ProcessEnv, backend?: string): Home {
  return {
    home,
    source,
    cli,
    lib,
    outputs: env.ABIMG_OUTPUTS ? path.resolve(env.ABIMG_OUTPUTS) : path.join(home, "outputs"),
    socket: env.ABIMG_SOCK ? path.resolve(env.ABIMG_SOCK) : path.join(home, ".abimg.sock"),
    tmp: path.join(home, ".tmp"),
    portable: portableHost || env.ABIMG_BACKEND === "portable" || backend === "portable",
  };
}

/**
 * ABIMG_HOME env -> the repo checkout (when it has a venv) -> ~/Library/Application Support/Abliterato, or the
 * folder the person chose in the desktop app (when the app installed a runtime there). The CLI comes from the home itself, its runtime.json, or the repo.
 */
export function resolveHome(env: NodeJS.ProcessEnv = process.env, from: string = import.meta.dir): Home {
  if (process.platform === 'darwin' && process.arch !== 'arm64') {throw new Error('Abliterato requires Apple silicon on macOS.');}
  const repo = findRepoRoot(from);
  const portable = portableHost || env.ABIMG_BACKEND === "portable";
  const executable = process.platform === "win32" ? "abimg.exe" : "abimg";
  const relativeCli = portable ? path.join("app/vendor/portable", `${process.platform}-${process.arch}`, executable) : "abimg";
  const repoCli = repo ? path.join(repo, relativeCli) : null;
  const repoLib = repo ? path.join(repo, "lib") : null;
  if (env.ABIMG_HOME) {
    const home = path.resolve(env.ABIMG_HOME);
    const runtime = readRuntimeJson(home);
    const local = path.join(home, executable);
    const cli = env.ABIMG_CLI ?? runtime?.cli ?? (existsSync(local) ? local : repoCli);
    const lib = (existsSync(path.join(home, "lib")) ? path.join(home, "lib") : null) ?? runtime?.lib ?? repoLib;
    if (!cli || !lib) {
      throw new Error(`ABIMG_HOME=${home} has no engine (no abimg, runtime.json or repo checkout nearby)`);
    }
    return finish(home, "env", cli, lib, env, runtime?.backend);
  }
  if (repo && repoCli && repoLib && existsSync(repoCli) && (portableHost || existsSync(path.join(repo, ".venv")))) {
    return finish(repo, "repo", repoCli, repoLib, env);
  }
  const installed = installedHome();
  const runtime = readRuntimeJson(installed);
  if (runtime) {
    const cli = runtime.cli ?? repoCli;
    const lib = runtime.lib ?? repoLib;
    if (cli && lib) {
      return finish(installed, "appsupport", cli, lib, env, runtime.backend);
    }
  }
  throw new Error(
    "No Abliterato runtime found: set ABIMG_HOME, run from the repo checkout with its .venv, or install the desktop app.",
  );
}
