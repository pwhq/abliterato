// Stages the pinned inputs for development setup and the prebuilt Mac runtime (all gitignored under app/vendor):
//   - uv (see fetch-uv.ts)
//   - the pinned python-build-standalone CPython 3.13 tarball (install_only_stripped, aarch64-apple-darwin)
//   - a wheelhouse built from lib/requirements.lock for macOS 14+ on Apple silicon, plus the macOS 26 builds of mlx and
//     mlx-metal so newer Macs get their Metal kernels. package.ts selects both when assembling the DMG.
// Writes app/vendor/runtime.json for the development installer.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fetchUv, sha256, VENDOR, writeMeta } from "./fetch-uv";

export const PYTHON = {
  version: "3.13.18",
  release: "20261026",
  file: "cpython-3.13.18+20261026-aarch64-apple-darwin-install_only_stripped.tar.gz",
  sha256: "8392b6ea51d94391befb2c31ebe75463f045d0b69dfcf5e1bb3234e1f5fa3405",
};
const PY_URL = `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON.release}/${encodeURIComponent(PYTHON.file)}`;
const WHEEL_PLATFORM = "macosx_14_0_arm64";
const EXTRA_PLATFORM_PACKAGES = ["mlx", "mlx-metal"]; // also fetched for macosx_26_0_arm64
const EXTRA_PLATFORM = "macosx_26_0_arm64";

const ROOT = path.resolve(import.meta.dir, "..", "..");
const LOCK = path.join(ROOT, "lib", "requirements.lock");

function run(cmd: string[], label: string): void {
  const proc = Bun.spawnSync(cmd, {
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1" },
  });
  if (proc.exitCode !== 0) {
    throw new Error(`${label} failed (${proc.exitCode})`);
  }
}

async function fetchPython(): Promise<string> {
  const tar = path.join(VENDOR, PYTHON.file);
  if (!existsSync(tar) || sha256(tar) !== PYTHON.sha256) {
    console.log(`fetching CPython ${PYTHON.version} (${PYTHON.release})`);
    const res = await fetch(PY_URL);
    if (!res.ok) {
      throw new Error(`CPython download failed: HTTP ${res.status}`);
    }
    writeFileSync(tar, Buffer.from(await res.arrayBuffer()));
    const got = sha256(tar);
    if (got !== PYTHON.sha256) {
      rmSync(tar);
      throw new Error(`CPython tarball sha256 mismatch: ${got}`);
    }
  }
  const cache = path.join(VENDOR, "python-cache");
  if (!existsSync(path.join(cache, "python", "bin", "python3.13"))) {
    rmSync(cache, { recursive: true, force: true });
    mkdirSync(cache, { recursive: true });
    run(["/usr/bin/tar", "-xzf", tar, "-C", cache], "tar");
  }
  return tar;
}

function pipPython(): string {
  // Prefer the checkout's venv (it has pip seeded); fall back to the standalone build, which bundles pip.
  const candidates = [
    path.join(ROOT, ".venv", "bin", "python"),
    path.join(VENDOR, "python-cache", "python", "bin", "python3.13"),
  ];
  for (const c of candidates) {
    if (existsSync(c) && Bun.spawnSync([c, "-m", "pip", "--version"]).exitCode === 0) {
      return c;
    }
  }
  throw new Error("no python with pip available to build the wheelhouse");
}

function buildWheelhouse(): { count: number; platforms: string[] } {
  const wheels = path.join(VENDOR, "wheels");
  mkdirSync(wheels, { recursive: true });
  const lockLines = readFileSync(LOCK, "utf8")
    .split("\n")
    .filter((l) => /^[A-Za-z0-9_.-]+==/.test(l));
  const have = new Set(readdirSync(wheels).map((f) => f.toLowerCase()));
  const missing = lockLines.filter((l) => {
    const name = l.split("==")[0]!.toLowerCase().replace(/-/g, "_");
    const ver = l.split("==")[1]!.trim();
    return ![...have].some((f) => f.startsWith(`${name}-${ver}-`));
  });
  const py = pipPython();
  const base = [
    py,
    "-m",
    "pip",
    "download",
    "-d",
    wheels,
    "--only-binary=:all:",
    "--python-version",
    "3.13",
    "--implementation",
    "cp",
    "--abi",
    "cp313",
    "--abi",
    "abi3",
    "--abi",
    "none",
    "--no-deps",
    "--quiet",
  ];
  if (missing.length) {
    console.log(`fetching ${missing.length} wheel(s) for ${WHEEL_PLATFORM}`);
    run([...base, "--platform", WHEEL_PLATFORM, ...missing], "pip download");
  }
  const extras = EXTRA_PLATFORM_PACKAGES.map((p) =>
    lockLines.find((l) => l.toLowerCase().startsWith(p.toLowerCase() + "==")),
  ).filter((x): x is string => !!x);
  const extraMissing = extras.filter((l) => {
    const name = l.split("==")[0]!.toLowerCase().replace(/-/g, "_");
    const ver = l.split("==")[1]!.trim();
    return !readdirSync(wheels).some(
      (f) => f.toLowerCase().startsWith(`${name}-${ver}-`) && f.includes(EXTRA_PLATFORM),
    );
  });
  if (extraMissing.length) {
    console.log(`fetching ${extraMissing.length} ${EXTRA_PLATFORM} wheel(s)`);
    run([...base, "--platform", EXTRA_PLATFORM, ...extraMissing], "pip download (extra platform)");
  }
  return {
    count: readdirSync(wheels).filter((f) => f.endsWith(".whl")).length,
    platforms: [WHEEL_PLATFORM, `${EXTRA_PLATFORM} (${EXTRA_PLATFORM_PACKAGES.join(", ")})`],
  };
}

if (import.meta.main) {
  mkdirSync(VENDOR, { recursive: true });
  await fetchUv();
  const tar = await fetchPython();
  const wheels = buildWheelhouse();
  writeMeta({
    python: { ...PYTHON },
    wheels: { ...wheels, lock_sha256: sha256(LOCK) },
    built_at: new Date().toISOString(),
  });
  console.log(`runtime ready: uv, ${path.basename(tar)}, ${wheels.count} wheels -> ${VENDOR}`);
}
