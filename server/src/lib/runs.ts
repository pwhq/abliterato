import { existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { imageResource, imageUrl } from "./jobs.ts";
import { pngSize } from "./png.ts";
import { isImageFile, isRunId } from "../shared/ids.ts";
import { fail, succeed, type DomainResult } from "../shared/result.ts";
import type { Run, RunImage } from "../shared/run.ts";

interface RunJson {
  created?: string;
  kind?: "generate" | "edit";
  prompt?: string;
  settings?: Record<string, unknown>;
  seeds?: number[];
  sources?: string[];
  reference_images?: string[];
  results?: { out?: string; seed?: number; source?: string; seconds?: number }[];
  failures?: { source?: string | null; out?: string; error?: string }[];
  timings?: Record<string, unknown>;
  deleted?: (string | { name?: string; path?: string })[];
}

export function within(target: string, dir: string): boolean {
  const rel = path.relative(dir, target);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function readRun(outputs: string, id: string): Promise<Run | null> {
  const dir = path.join(outputs, id);
  let meta: RunJson | null = null;
  try {
    meta = JSON.parse(await readFile(path.join(dir, "run.json"), "utf8")) as RunJson;
  } catch {}
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith(".png")).sort();
  } catch {
    return null;
  }
  if (!files.length && !meta) {
    return null;
  }
  const records = new Map((meta?.results ?? []).filter((r) => r.out).map((r) => [path.basename(r.out ?? ""), r]));
  const images: RunImage[] = files.map((name) => {
    const full = path.join(dir, name);
    const record = records.get(name);
    const size = pngSize(full);
    return {
      name,
      path: full,
      w: size?.[0] ?? null,
      h: size?.[1] ?? null,
      seed: record?.seed ?? null,
      source: record?.source ?? null,
      seconds: record?.seconds ?? null,
      url: imageUrl(id, name),
      resource: imageResource(id, name),
    };
  });
  const info = await stat(dir);
  return {
    id,
    dir,
    created: meta?.created ?? info.mtime.toISOString(),
    kind: meta?.kind ?? "generate",
    prompt: meta?.prompt ?? "",
    settings: meta?.settings ?? {},
    seeds: meta?.seeds ?? [],
    sources: meta?.sources ?? [],
    reference_images: meta?.reference_images ?? [],
    images,
    failures: (meta?.failures ?? []).map((f) => ({ source: f.source ?? f.out ?? null, error: String(f.error ?? "") })),
    timings: meta?.timings ?? {},
    deleted: (meta?.deleted ?? []).map((d) => (typeof d === "string" ? path.basename(d) : path.basename(d.name ?? d.path ?? ""))),
    has_meta: meta !== null,
  };
}

/** Newest first, like the desktop app's library. `before` pages backwards by run id. */
export async function listRuns(
  outputs: string,
  query: { limit: number; before?: string },
): Promise<{ items: Run[]; next: string | null }> {
  if (!existsSync(outputs)) {
    return { items: [], next: null };
  }
  const entries = await readdir(outputs, { withFileTypes: true });
  let ids = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort((a, b) => (b > a ? 1 : -1));
  if (query.before) {
    ids = ids.filter((id) => id < (query.before ?? ""));
  }
  const items: Run[] = [];
  let next: string | null = null;
  for (const id of ids) {
    const run = await readRun(outputs, id);
    if (!run) {
      continue;
    }
    if (items.length === query.limit) {
      next = items[items.length - 1]?.id ?? null;
      break;
    }
    items.push(run);
  }
  return { items, next };
}

export async function getRun(outputs: string, id: string): Promise<DomainResult<Run>> {
  if (!isRunId(id)) {
    return fail(404, "No such run.");
  }
  const run = await readRun(outputs, id);
  return run ? succeed(run) : fail(404, "No such run.");
}

/** The real path of an output image, refused unless it resolves inside outputs/. */
export async function imagePath(outputs: string, id: string, file: string): Promise<DomainResult<string>> {
  if (!isRunId(id) || !isImageFile(file)) {
    return fail(404, "No such image.");
  }
  try {
    const real = await realpath(path.join(outputs, id, file));
    const base = await realpath(outputs);
    if (!within(real, base) || !(await stat(real)).isFile()) {
      return fail(404, "No such image.");
    }
    return succeed(real);
  } catch {
    return fail(404, "No such image.");
  }
}
