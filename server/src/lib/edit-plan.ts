import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { EditInput } from "../shared/inputs.ts";
import { fail, succeed, type DomainResult } from "../shared/result.ts";

export const IMG_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".heic", ".heif", ".bmp", ".tif", ".tiff"]);

export interface EditPlan {
  /** Pass --each: several files and combine is "each". */
  each: boolean;
  /** Images that will each become an edit source. */
  sources: string[];
  /** Images this edit should produce (sources x count). */
  expected: number;
}

/** Same walk as the desktop app and the CLI: sorted, hidden entries skipped, optional recursion. */
export function listImages(dir: string, recursive: boolean): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    let entries: { name: string; isFile(): boolean; isDirectory(): boolean }[] = [];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const full = path.join(d, entry.name);
      if (entry.isFile() && IMG_EXT.has(path.extname(entry.name).toLowerCase())) {
        out.push(full);
      } else if (recursive && entry.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(dir);
  return out;
}

/** Checks the edit's paths and works out what the CLI will do with them, mirroring main.js buildJob. */
export function planEdit(input: EditInput): DomainResult<EditPlan> {
  const dirs: string[] = [];
  const files: string[] = [];
  for (const [index, raw] of input.inputs.entries()) {
    if (!path.isAbsolute(raw)) {
      return fail(400, "Inputs must be absolute paths.", { [`inputs.${index}`]: `${raw} is not an absolute path.` });
    }
    let info: ReturnType<typeof statSync>;
    try {
      info = statSync(raw);
    } catch {
      return fail(400, "An input does not exist.", { [`inputs.${index}`]: `${raw} was not found.` });
    }
    if (info.isDirectory()) {
      dirs.push(raw);
    } else if (info.isFile() && IMG_EXT.has(path.extname(raw).toLowerCase())) {
      files.push(raw);
    } else {
      return fail(400, "An input is not an image.", {
        [`inputs.${index}`]: `${raw} must be a PNG, JPEG, WEBP, HEIC, BMP or TIFF file, or a folder.`,
      });
    }
  }
  if (input.mask) {
    if (!path.isAbsolute(input.mask)) {
      return fail(400, "The mask must be an absolute path.", { mask: `${input.mask} is not an absolute path.` });
    }
    try {
      if (!statSync(input.mask).isFile()) {
        throw new Error("not a file");
      }
    } catch {
      return fail(400, "The mask was not found.", { mask: `${input.mask} is not a readable file.` });
    }
  }
  const each = input.combine === "each" && files.length > 1;
  let sources = dirs.flatMap((d) => listImages(d, input.recursive));
  if (each || (dirs.length === 0 && files.length === 1)) {
    sources = sources.concat(each ? files : files.slice(0, 1));
  } else if (dirs.length === 0) {
    sources = files.slice(0, 1); // multi-reference: one output from the first image
  }
  sources = [...new Set(sources)];
  if (!sources.length) {
    return fail(400, input.recursive ? "No images found in the inputs." : "No images found in the inputs (try recursive).", {
      inputs: "No images to edit.",
    });
  }
  return succeed({ each, sources, expected: sources.length * input.count });
}
