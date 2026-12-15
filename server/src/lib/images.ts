import { existsSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { pngSize } from "./png.ts";
import { fail, succeed, type DomainResult } from "../shared/result.ts";

export const PREVIEW_MAX_BYTES = 4 * 1024 * 1024;
const SIPS = "/usr/bin/sips";
/** macOS ships sips; elsewhere (CI on Linux) previews fall back to the untouched original. */
export const HAS_SIPS = existsSync(SIPS);

export interface Preview {
  path: string;
  mimeType: "image/png" | "image/jpeg";
  bytes: Buffer;
  downscaled: boolean;
  width: number | null;
  height: number | null;
}

/**
 * A copy of an output image no larger than `max` on its longest side, made with macOS `sips` and cached by
 * source mtime under the tmp folder. The original file is never touched.
 */
export async function preview(
  source: string,
  options: { max: number; format: "jpeg" | "png"; cacheDir: string; runId: string },
): Promise<DomainResult<Preview>> {
  const size = pngSize(source);
  const sourceInfo = await stat(source);
  const longest = size ? Math.max(size[0], size[1]) : Infinity;
  if ((options.format === "png" && options.max >= longest) || !HAS_SIPS) {
    const bytes = Buffer.from(await Bun.file(source).arrayBuffer());
    if (bytes.length > PREVIEW_MAX_BYTES) {
      return fail(413, `The image is ${Math.round(bytes.length / 1024)} KB; ask for a smaller max_size or JPEG.`);
    }
    return succeed({ path: source, mimeType: "image/png", bytes, downscaled: false, width: size?.[0] ?? null, height: size?.[1] ?? null });
  }
  const ext = options.format === "jpeg" ? "jpg" : "png";
  const dir = path.join(options.cacheDir, "previews", options.runId);
  const target = path.join(dir, `${path.basename(source, ".png")}@${options.max}.${ext}`);
  let fresh = false;
  try {
    fresh = (await stat(target)).mtimeMs >= sourceInfo.mtimeMs;
  } catch {}
  if (!fresh) {
    await mkdir(dir, { recursive: true });
    const args = ["-Z", String(options.max), "-s", "format", options.format];
    if (options.format === "jpeg") {
      args.push("-s", "formatOptions", "82");
    }
    const proc = Bun.spawn([SIPS, ...args, source, "--out", target], { stdout: "ignore", stderr: "pipe" });
    if ((await proc.exited) !== 0) {
      const detail = (await new Response(proc.stderr).text()).trim();
      return fail(503, `Could not make a preview with sips: ${detail || "unknown error"}`);
    }
  }
  const bytes = Buffer.from(await Bun.file(target).arrayBuffer());
  if (bytes.length > PREVIEW_MAX_BYTES) {
    return fail(413, `The preview is ${Math.round(bytes.length / 1024)} KB; ask for a smaller max_size.`);
  }
  const outSize = options.format === "png" ? pngSize(target) : null;
  return succeed({
    path: target,
    mimeType: options.format === "jpeg" ? "image/jpeg" : "image/png",
    bytes,
    downscaled: true,
    width: outSize?.[0] ?? null,
    height: outSize?.[1] ?? null,
  });
}
