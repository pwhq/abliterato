import { codeVersion } from "./lib/code-version.ts";
import { createEngine, type Engine } from "./lib/engine.ts";
import { resolveHome, type Home } from "./lib/home.ts";
import { JobQueue } from "./lib/jobs.ts";
import { sweepTmp } from "./lib/uploads.ts";
import pkg from "../../app/package.json";

export const APP_VERSION = pkg.version;

export interface Services {
  home: Home;
  version: string;
  engine: Engine;
  jobs: JobQueue;
  command: string[];
  codeVersion: () => string | null;
}

export interface ServiceOptions {
  home?: Home;
  /** Replace the `abimg` wrapper, e.g. a fake CLI in tests; `ABLITERATO_CLI` does the same from the environment. */
  command?: string[];
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

const STAGE_MAX_AGE_MS = 60 * 60 * 1000;
const UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function createServices(options: ServiceOptions = {}): Services {
  const env = options.env ?? process.env;
  const home = options.home ?? resolveHome(env);
  const command =
    options.command ?? (env.ABLITERATO_CLI ? env.ABLITERATO_CLI.split(/\s+/).filter(Boolean) : [home.cli]);
  let jobs: JobQueue | null = null;
  const engine = createEngine({ home, command, isJobRunning: () => jobs?.isRunning() ?? false });
  jobs = new JobQueue({ home, command, engineBusy: () => engine.busy(), now: options.now });
  sweepTmp(home.tmp, STAGE_MAX_AGE_MS).catch(() => 0);
  const uploadsSweep = setInterval(() => sweepTmp(home.tmp, UPLOAD_MAX_AGE_MS).catch(() => 0), 60 * 60 * 1000);
  uploadsSweep.unref?.();
  return { home, version: APP_VERSION, engine, jobs, command, codeVersion: () => codeVersion(home.lib) };
}
