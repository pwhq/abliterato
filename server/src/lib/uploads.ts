import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { sniffImage } from "./png.ts";
import { fail, succeed, type DomainResult } from "../shared/result.ts";

export const UPLOAD_MAX_FILES = 10;
const EXT_FOR = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/webp", ".webp"],
  ["image/heic", ".heic"],
  ["image/bmp", ".bmp"],
  ["image/tiff", ".tif"],
]);

function safeName(name: string, fallbackExt: string): string {
  const base = path.basename(name).replace(/[^\w.\- ]+/g, "_").replace(/^\.+/, "");
  const ext = path.extname(base).toLowerCase();
  return base && ext ? base : `${base || "image"}${fallbackExt}`;
}

/** Writes uploaded files under tmp/uploads/<batch>/ after checking they are images; returns their absolute paths. */
export async function stageUploads(files: File[], tmp: string): Promise<DomainResult<{ dir: string; paths: string[] }>> {
  if (!files.length) {
    return fail(400, "Attach at least one image file.", { files: "No files were attached." });
  }
  if (files.length > UPLOAD_MAX_FILES) {
    return fail(400, `Attach at most ${UPLOAD_MAX_FILES} files.`, { files: `${files.length} files were attached.` });
  }
  const dir = path.join(tmp, "uploads", randomUUID());
  await mkdir(dir, { recursive: true });
  const paths: string[] = [];
  for (const [index, file] of files.entries()) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniffImage(bytes);
    if (!mime) {
      await rm(dir, { recursive: true, force: true });
      return fail(415, "A file is not an image.", { [`files.${index}`]: `${file.name || "file"} is not a PNG, JPEG, WEBP, HEIC, BMP or TIFF image.` });
    }
    const target = path.join(dir, `${String(index).padStart(4, "0")}_${safeName(file.name, EXT_FOR.get(mime) ?? ".png")}`);
    await Bun.write(target, bytes);
    paths.push(target);
  }
  return succeed({ dir, paths });
}

/** Drops upload batches and daemon staging folders older than `maxAgeMs`. */
export async function sweepTmp(tmp: string, maxAgeMs: number): Promise<number> {
  let removed = 0;
  const now = Date.now();
  for (const sub of ["uploads", "previews"]) {
    const dir = path.join(tmp, sub);
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (now - (await stat(full)).mtimeMs > maxAgeMs) {
          await rm(full, { recursive: true, force: true });
          removed += 1;
        }
      } catch {}
    }
  }
  let names: string[] = [];
  try {
    names = await readdir(tmp);
  } catch {}
  for (const name of names.filter((n) => n.startsWith("stage-"))) {
    const full = path.join(tmp, name);
    try {
      if (now - (await stat(full)).mtimeMs > maxAgeMs) {
        await rm(full, { recursive: true, force: true });
        removed += 1;
      }
    } catch {}
  }
  return removed;
}
