// Packages Abliterato.app (arm64) with @electron/packager's JS API.
//
//   bun run --cwd app package            unsigned build, ad-hoc signed as a whole bundle (Gatekeeper's "Open Anyway" path)
//   APPLE_SIGNING_IDENTITY="Developer ID Application: …" [APPLE_ID= APPLE_TEAM_ID= APPLE_APP_PASSWORD=] bun run --cwd app package
//                                        signed with the hardened runtime, and notarized + stapled when the Apple ID vars exist
//
// Contents/Resources/engine  = abimg wrapper, lib/*.py, lib/models.json, lib/requirements.lock (CODE_ROOT at runtime)
// Contents/Resources/runtime = relocatable CPython and its installed MLX dependencies, sealed with the app.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { packager } from "@electron/packager";
import { PYTHON } from "./fetch-runtime";
import { sha256 } from "./fetch-uv";
import { buildInstaller } from "./portable-installer";
import { archiveFilename } from "../../web/src/shared/archives";

const APP = path.resolve(import.meta.dir, "..");
const ROOT = path.resolve(APP, "..");
const VENDOR = path.join(APP, "vendor");
const DIST = process.env.ABIMG_PACKAGE_DIST ? path.resolve(process.env.ABIMG_PACKAGE_DIST) : path.join(APP, "dist");
const target = process.env.ABIMG_PACKAGE_PLATFORM ?? process.platform;
const arch = process.env.ABIMG_PACKAGE_ARCH ?? process.arch;
const STAGE = path.join(APP, "build-stage", `package-${target}-${arch}-${process.pid}`);
const portable = target !== "darwin";
const pkg = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")) as {
  version: string;
  productName: string;
};

function sh(cmd: string[], label: string): string {
  const proc = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  const out = proc.stdout.toString() + proc.stderr.toString();
  if (proc.exitCode !== 0) {
    throw new Error(`${label} failed (${proc.exitCode}):\n${out.trim()}`);
  }
  return out;
}

function stage(): string[] {
  rmSync(STAGE, { recursive: true, force: true });
  const engine = path.join(STAGE, "engine");
  mkdirSync(engine, { recursive: true });
  for (const notice of ["LICENSE", "NOTICES.md"]) {
    cpSync(path.join(ROOT, notice), path.join(engine, notice));
  }
  if (portable) {
    const vendor = path.join(VENDOR, "portable", `${target}-${arch}`);
    const executable = path.join(vendor, target === "win32" ? "abimg.exe" : "abimg");
    const runner = process.env.ABIMG_PROBE_RUNNER;
    if (target !== process.platform && !runner) {
      throw new Error("Cross-packaging requires ABIMG_PROBE_RUNNER to execute the target binary's ABI check");
    }
    sh(
      [...(runner ? [runner] : []), executable, "--probe-backend"],
      "portable engine probe (build it with app/scripts/build-portable.py)",
    );
    // Packager's extraResource copy turns relative links into absolute staging paths.
    // Materialize the frozen library aliases before signing or archiving the relocatable app.
    cpSync(vendor, engine, { recursive: true, dereference: true });
    mkdirSync(path.join(engine, "lib"), { recursive: true });
    cpSync(path.join(ROOT, "lib/models-portable.json"), path.join(engine, "lib/models-portable.json"));
    return [engine];
  }
  mkdirSync(path.join(engine, "lib"), { recursive: true });
  cpSync(path.join(ROOT, "abimg"), path.join(engine, "abimg"));
  chmodSync(path.join(engine, "abimg"), 0o755);
  for (const f of readdirSync(path.join(ROOT, "lib"))) {
    if (/\.(py|json|lock)$/.test(f)) {
      cpSync(path.join(ROOT, "lib", f), path.join(engine, "lib", f));
    }
  }
  return [engine];
}

// Install into the actual bundle before the packager signs nested native code. In particular, copying an
// already expanded runtime through extraResource would turn relative library symlinks into staging paths.
function bundlePython(buildPath: string): void {
  const archive = path.join(VENDOR, PYTHON.file);
  if (sha256(archive) !== PYTHON.sha256) {
    throw new Error("Bundled Python archive failed its checksum.");
  }
  const runtime = path.join(buildPath, "Abliterato.app/Contents/Resources/runtime");
  mkdirSync(runtime, { recursive: true });
  sh(["/usr/bin/tar", "-xzf", archive, "-C", runtime], "unpack pinned Python");
  const python = path.join(runtime, "python/bin/python3.13");
  const site = path.join(runtime, "python/lib/python3.13/site-packages");
  const lock = path.join(ROOT, "lib/requirements.lock");
  const pip = [
    python,
    "-I",
    "-B",
    "-m",
    "pip",
    "--isolated",
    "--disable-pip-version-check",
    "install",
    "--no-index",
    "--no-cache-dir",
    "--no-compile",
    "--no-deps",
    "--only-binary=:all:",
    "--find-links",
    path.join(VENDOR, "wheels"),
  ];
  sh([...pip, "--platform", "macosx_14_0_arm64", "--target", site, "--upgrade", "-r", lock], "install baseline engine");
  const metal = readFileSync(lock, "utf8")
    .split(/\r?\n/)
    .filter((line) => /^(mlx|mlx-metal)==/.test(line));
  sh(
    [...pip, "--platform", "macosx_26_0_arm64", "--target", path.join(site, "macos26"), ...metal],
    "install newer Metal kernels",
  );
  // A single DMG supports both Metal ABIs. Only the two OS-specific packages need a second copy.
  writeFileSync(
    path.join(site, "abliterato.pth"),
    'import os, sys; int(os.uname().release.split(".")[0]) >= 25 and sys.path.insert(0, os.path.join(sys.base_prefix, "lib/python3.13/site-packages/macos26"))\n',
  );
  sh(["chmod", "-R", "a+rX", runtime], "make runtime readable by other users");
  sh(
    [python, "-IB", "-c", "import mlx.core, mflux, torch; print(mlx.core.array([1]))"],
    "bundled picture engine probe",
  );
}

async function main(): Promise<void> {
  if (target !== "darwin" && target !== "linux" && target !== "win32") {
    throw new Error(`Unsupported package OS: ${target}`);
  }
  if (arch !== (portable ? "x64" : "arm64")) {
    throw new Error(`Unsupported package target ${target}/${arch}`);
  }
  const extraResource = stage();
  if (target === "darwin" || target === "linux") {
    // Native notification services can only read audio outside app.asar.
    const sounds = path.join(APP, "assets/notification-sounds");
    for (const name of readdirSync(sounds)) {
      if (name.endsWith(".wav")) {
        extraResource.push(path.join(sounds, name));
      }
    }
  }
  const engine = extraResource[0]!;
  const helpers = path.join(VENDOR, "workspace", `${target}-${arch}`);
  const controls = { win32: "abliterato-controls.exe", darwin: "abliterato-controls", linux: "controls-linux.py" }[
    target
  ];
  if (
    ![target === "win32" ? "abliterato-chat.exe" : "abliterato-chat", controls].every((name) =>
      existsSync(path.join(helpers, name)),
    )
  ) {
    throw new Error(`Missing ${target}-${arch} workspace runtime; run app/scripts/build-workspace.py on the target`);
  }
  cpSync(helpers, path.join(engine, "workspace"), { recursive: true });
  const serverName = target === "win32" ? "abliterato-server.exe" : "abliterato-server";
  const bunOS = target === "win32" ? "windows" : target;
  sh(
    [
      process.execPath,
      "build",
      "--compile",
      `--target=bun-${bunOS}-${arch}`,
      "--env=disable",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      path.join(ROOT, "server/src/cli.ts"),
      "--outfile",
      path.join(engine, serverName),
    ],
    "standalone MCP/REST server",
  );
  const ui = path.join(engine, "ui-assets");
  mkdirSync(path.join(ui, "fonts"), { recursive: true });
  for (const name of ["design-tokens.css", "mark@2x.png", "fonts/cardo.woff2", "fonts/OFL-Cardo.txt"]) {
    cpSync(path.join(APP, "assets", name), path.join(ui, name));
  }
  const identity = process.env.APPLE_SIGNING_IDENTITY;
  const notarize = identity && process.env.APPLE_ID && process.env.APPLE_TEAM_ID && process.env.APPLE_APP_PASSWORD;
  const entitlements = path.join(APP, "build", "entitlements.plist");
  const packagerTemp = mkdtempSync(path.join(tmpdir(), "abliterato-package-"));
  const [out] = await packager({
    dir: APP,
    name: "Abliterato",
    executableName: "Abliterato",
    platform: target,
    arch: arch === "arm64" ? "arm64" : "x64",
    out: DIST,
    tmpdir: packagerTemp,
    overwrite: true,
    prune: true,
    asar: true,
    ...(target === "darwin" ? { icon: path.join(APP, "build", "icon.icns") } : {}),
    ...(target === "win32" ? { icon: path.join(APP, "build", "icon.ico") } : {}),
    win32metadata: { CompanyName: "Paraworks LLC", ProductName: "Abliterato" },
    appBundleId: "com.abliterato.desktop",
    appVersion: pkg.version,
    buildVersion: pkg.version,
    appCategoryType: "public.app-category.productivity",
    appCopyright: `© ${new Date().getFullYear()} Paraworks LLC`,
    extendInfo: {
      LSMinimumSystemVersion: "14.0",
      NSHumanReadableCopyright: `© ${new Date().getFullYear()} Paraworks LLC`,
    },
    extraResource,
    ...(portable ? {} : { afterCopyExtraResources: [({ buildPath }) => bundlePython(buildPath)] }),
    download: { cacheRoot: path.join(APP, ".electron-cache") },
    ignore: [
      /^\/dist($|\/)/,
      /^\/\.userdata($|\/)/,
      /^\/\.prev/,
      /^\/build($|\/)/,
      /^\/build-stage($|\/)/,
      /^\/vendor($|\/)/,
      /^\/scripts($|\/)/,
      /^\/native($|\/)/,
      /^\/shots($|\/)/,
      /^\/test($|\/)/,
      /^\/test-fixtures($|\/)/,
      /^\/npm-install\.log$/,
      /^\/\.npmrc$/,
      /^\/\.npm-cache($|\/)/,
      /^\/\.electron-cache($|\/)/,
      /^\/\.gitignore$/,
    ],
    ...(identity && target === "darwin"
      ? {
          osxSign: {
            identity,
            optionsForFile: (file) => ({
              hardenedRuntime: true,
              entitlements: file.includes("/Contents/Resources/runtime/") ? [] : entitlements,
            }),
          },
          ...(notarize
            ? {
                osxNotarize: {
                  appleId: process.env.APPLE_ID!,
                  appleIdPassword: process.env.APPLE_APP_PASSWORD!,
                  teamId: process.env.APPLE_TEAM_ID!,
                },
              }
            : {}),
        }
      : {}),
  }).finally(() => rmSync(packagerTemp, { recursive: true, force: true }));
  if (!out) {
    throw new Error("packager returned no output path");
  }
  if (target !== "darwin") {
    const name = archiveFilename(target === "win32" ? "windows-x64" : "linux-x64", pkg.version);
    const archiveDir = mkdtempSync(path.join(DIST, ".archive-"));
    const archive = path.join(archiveDir, name);
    try {
      buildInstaller(target, out, archive, pkg.version);
      // A download in progress keeps its complete old file until the new archive is ready.
      renameSync(archive, path.join(DIST, name));
    } finally {
      rmSync(archiveDir, { recursive: true, force: true });
    }
    console.log(`Packaged ${name} in ${DIST}`);
    return;
  }
  const built = path.join(out, "Abliterato.app");
  const final = path.join(DIST, "Abliterato.app");
  rmSync(final, { recursive: true, force: true });
  renameSync(built, final);
  rmSync(out, { recursive: true, force: true });
  if (!identity) {
    // Seal the whole bundle ad hoc: without this a quarantined copy is "damaged" instead of "unverified", and the
    // Privacy & Security → Open Anyway path does not exist.
    sh(["/usr/bin/codesign", "--force", "--deep", "--sign", "-", final], "ad-hoc codesign");
  }
  sh(["/usr/bin/codesign", "--verify", "--deep", "--strict", final], "codesign verify");
  const plist = path.join(final, "Contents", "Info.plist");
  const id = sh(["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleIdentifier", plist], "plist").trim();
  const min = sh(["/usr/libexec/PlistBuddy", "-c", "Print :LSMinimumSystemVersion", plist], "plist").trim();
  const size = sh(["/usr/bin/du", "-sh", final], "du").split("\t")[0];
  console.log(
    `packaged ${final} (${size}) ${id} macOS>=${min} ${identity ? (notarize ? "signed+notarized" : "signed") : "ad-hoc signed"}`,
  );
}

try {
  await main();
} finally {
  rmSync(STAGE, { recursive: true, force: true });
}
