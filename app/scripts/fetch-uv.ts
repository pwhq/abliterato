// Fetches the pinned uv release for Apple silicon into app/vendor/uv (gitignored) and records it in app/vendor/runtime.json.
// Hashes are pinned here on purpose: the DMG ships this binary, and the app verifies it again at first run.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const UV_VERSION = "0.13.7";
export const UV_TAR_SHA256 = "81b811b57e4624df7ed3aac148e0359100d9962f3d9dce00aec533dc2e086731";
export const UV_BIN_SHA256 = "0f333833a6d011710d3edc0e45b55d3d934aef15bb83a25b29848c241ac513b4";
const URL = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-aarch64-apple-darwin.tar.gz`;

export const VENDOR = path.resolve(import.meta.dir, "..", "vendor");
export const META = path.join(VENDOR, "runtime.json");

export function sha256(p: string): string {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

export function readMeta(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(META, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function writeMeta(patch: Record<string, unknown>): void {
  mkdirSync(VENDOR, { recursive: true });
  writeFileSync(META, JSON.stringify({ ...readMeta(), ...patch }, null, 1) + "\n");
}

export async function fetchUv(): Promise<string> {
  mkdirSync(VENDOR, { recursive: true });
  const bin = path.join(VENDOR, "uv");
  if (existsSync(bin) && sha256(bin) === UV_BIN_SHA256) {
    writeMeta({ uv: { version: UV_VERSION, sha256: UV_BIN_SHA256 } });
    return bin;
  }
  const tar = path.join(VENDOR, "uv-aarch64-apple-darwin.tar.gz");
  if (!existsSync(tar) || sha256(tar) !== UV_TAR_SHA256) {
    console.log(`fetching uv ${UV_VERSION}`);
    const res = await fetch(URL);
    if (!res.ok) {
      throw new Error(`uv download failed: HTTP ${res.status}`);
    }
    writeFileSync(tar, Buffer.from(await res.arrayBuffer()));
    const got = sha256(tar);
    if (got !== UV_TAR_SHA256) {
      rmSync(tar);
      throw new Error(`uv tarball sha256 mismatch: ${got}`);
    }
  }
  const tmp = path.join(VENDOR, "uv-extract");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp);
  const proc = Bun.spawnSync(["/usr/bin/tar", "-xzf", tar, "-C", tmp]);
  if (proc.exitCode !== 0) {
    throw new Error("tar failed: " + proc.stderr.toString());
  }
  renameSync(path.join(tmp, "uv-aarch64-apple-darwin", "uv"), bin);
  rmSync(tmp, { recursive: true, force: true });
  chmodSync(bin, 0o755);
  const got = sha256(bin);
  if (got !== UV_BIN_SHA256) {
    rmSync(bin);
    throw new Error(`uv binary sha256 mismatch: ${got}`);
  }
  writeMeta({ uv: { version: UV_VERSION, sha256: UV_BIN_SHA256 } });
  return bin;
}

if (import.meta.main) {
  const bin = await fetchUv();
  console.log(`uv ${UV_VERSION} at ${bin}`);
}
