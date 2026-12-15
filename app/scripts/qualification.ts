import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { archiveFilename, type Platform } from "../../web/src/shared/archives";

export interface Candidate {
  target: Platform;
  version: string;
  filename: string;
  size: number;
  sha256: string;
  suite: string;
}

export async function checksum(parts: AsyncIterable<Uint8Array>): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of parts) {
    h.update(chunk);
  }
  return h.digest("hex");
}

export async function identify(file: string, target: Platform, version: string): Promise<Candidate> {
  const filename = archiveFilename(target, version);
  if (path.basename(file) !== filename) {
    throw new Error(`Expected ${filename} for ${target}`);
  }
  const info = await stat(file);
  if (!info.isFile() || !info.size) {
    throw new Error(`Empty or missing artifact: ${file}`);
  }
  return {
    target,
    version,
    filename,
    size: info.size,
    sha256: await checksum(createReadStream(file)),
    suite: await suiteDigest(),
  };
}

// Receipts from a trusted QA runner are portable across checkout locations and Git line-ending settings.
async function suiteDigest(): Promise<string> {
  const hash = createHash("sha256");
  for (const file of [
    "scripts/qualification.ts",
    "scripts/qualify.ts",
    "test/portable-package.js",
    "test/e2e/harness.js",
    "test/e2e/packaged-server.js",
    "test/fixtures/tiny-gguf.js",
    "test/fake_hf.js",
    "../web/public/install.sh",
    "../web/src/shared/archives.ts",
    "../bun.lock",
  ]) {
    const source = await readFile(path.resolve(import.meta.dir, "..", file), "utf8");
    hash.update(file + "\0" + source.replaceAll("\r\n", "\n") + "\0");
  }
  hash.update(await readFile(path.resolve(import.meta.dir, "../../server/tests/fixtures/tiny.png")));
  return hash.digest("hex");
}

export async function recordQualification(file: string, candidate: Candidate & { signed?: boolean }): Promise<void> {
  const dest = file + ".qualification.json",
    tmp = dest + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, JSON.stringify(candidate, null, 2) + "\n", { flag: "wx" });
    await rename(tmp, dest);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function requireQualification(file: string, candidate: Candidate): Promise<boolean> {
  let record: Partial<Candidate> & { signed?: boolean };
  try {
    record = JSON.parse(await readFile(file + ".qualification.json", "utf8"));
  } catch {
    throw new Error(`Missing or unreadable qualification for ${file}. Run bun run qualify on the target OS first.`);
  }
  for (const field of Object.keys(candidate) as (keyof Candidate)[]) {
    if (record?.[field] !== candidate[field]) {
      throw new Error(`Qualification mismatch (${field}) for ${file}. Requalify this artifact.`);
    }
  }
  return record.signed === true;
}

/** Hash and consume the same private copy. A later rebuild at the original path cannot change what is tested/uploaded. */
export async function withCandidate<T>(file: string, run: (snapshot: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "abl-candidate-"));
  try {
    const snapshot = path.join(dir, path.basename(file));
    await copyFile(file, snapshot);
    return await run(snapshot);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
