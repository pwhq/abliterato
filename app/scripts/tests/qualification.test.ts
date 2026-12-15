import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { identify, recordQualification, requireQualification, withCandidate } from "../qualification";

let dir: string, file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "abl-release-test-"));
  file = path.join(dir, "Abliterato-2.0.0-macos-arm64.dmg");
  await writeFile(file, "fixture A");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("qualification is specific to the tested bytes, suite, platform, name and version", async () => {
  const candidate = await identify(file, "macos-arm64", "2.0.0");
  await expect(requireQualification(file, candidate)).rejects.toThrow(/Missing/);
  await recordQualification(file, candidate);
  await requireQualification(file, candidate);
  const valid = JSON.parse(await readFile(file + ".qualification.json", "utf8"));
  for (const [field, value] of Object.entries({
    target: "linux-x64",
    filename: "other.dmg",
    version: "2.0.1",
    size: 1,
    sha256: "0".repeat(64),
    suite: "old",
  })) {
    await writeFile(file + ".qualification.json", JSON.stringify({ ...valid, [field]: value }));
    await expect(requireQualification(file, candidate)).rejects.toThrow(`mismatch (${field})`);
  }
  await recordQualification(file, candidate);
  await writeFile(file, "fixture B");
  await expect(requireQualification(file, await identify(file, "macos-arm64", "2.0.0"))).rejects.toThrow(/sha256/);
});

test("Intel macOS is rejected before building", () => {
  const env = { ...process.env, ABIMG_PACKAGE_PLATFORM: "darwin", ABIMG_PACKAGE_ARCH: "x64", ABIMG_PACKAGE_DIST: dir };
  const build = Bun.spawnSync([process.execPath, path.resolve(import.meta.dir, "../package.ts")], { env });
  expect(build.exitCode).not.toBe(0);
  expect(build.stderr.toString()).toContain("Unsupported package target darwin/x64");
});

test("the candidate snapshot is isolated from rebuilds and removed even on failure", async () => {
  let snapshot = "";
  await expect(
    withCandidate(file, async (copy) => {
      snapshot = copy;
      await writeFile(file, "new build");
      expect(await readFile(copy, "utf8")).toBe("fixture A");
      throw new Error("stop");
    }),
  ).rejects.toThrow("stop");
  expect(await Bun.file(snapshot).exists()).toBe(false);
});
