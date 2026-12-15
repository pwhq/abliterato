import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { identify, recordQualification, withCandidate } from "./qualification";
import { archiveFilename, platformKeys, type Platform } from "../../web/src/shared/archives";
import pkg from "../package.json";

const APP = path.resolve(import.meta.dir, "..");

export async function qualify(file: string, target: Platform, version: string): Promise<void> {
  const os = { darwin: "macos", win32: "windows", linux: "linux" }[process.platform as "darwin" | "win32" | "linux"];
  if (target !== `${os}-${process.arch}`) {
    throw new Error(`Qualify ${target} with a matching OS and architecture.`);
  }
  // A failed requalification must not leave a prior pass beside the artifact.
  await rm(file + ".qualification.json", { force: true });
  await withCandidate(file, async (snapshot) => {
    const candidate = await identify(snapshot, target, version);
    const dest = await realpath(await mkdtemp(path.join(tmpdir(), "abl-installed-")));
    try {
      if (os === "macos") {
        const mirror = path.dirname(snapshot);
        await writeFile(path.join(mirror, "SHA256SUMS"), `${candidate.sha256}  ${candidate.filename}\n`);
        // Exercise the provenance of a browser download only for a candidate that should pass Gatekeeper.
        if (process.env.APPLE_SIGNING_IDENTITY) {
          execFileSync("xattr", [
            "-w",
            "com.apple.quarantine",
            `0083;${Math.floor(Date.now() / 1000).toString(16)};Abliterato QA;`,
            snapshot,
          ]);
        }
        // Test the shipped installer, including its signature check and install transaction, outside /Applications.
        execFileSync("/bin/bash", [path.resolve(APP, "../web/public/install.sh")], {
          env: {
            ...process.env,
            ABLITERATO_APP_DIR: dest,
            ABLITERATO_RELEASE_BASE: pathToFileURL(mirror).href,
            ABLITERATO_RELEASE_VERSION: version,
            ABLITERATO_DMG: snapshot,
            ABLITERATO_NO_OPEN: "1",
          },
          stdio: "inherit",
          timeout: 180000,
        });
      } else if (os === "windows") {
        execFileSync(
          snapshot,
          ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/NOCLOSEAPPLICATIONS", "/QUALIFY", `/DIR=${dest}`],
          { stdio: "inherit", timeout: 180000 },
        );
      } else {
        execFileSync("dpkg-deb", ["-x", snapshot, dest], { stdio: "inherit", timeout: 180000 });
        const launcher = await readFile(path.join(dest, "usr/share/applications/abliterato.desktop"), "utf8");
        if (!launcher.includes("Exec=/opt/abliterato/Abliterato\n")) {
          throw new Error("Missing installed desktop launcher");
        }
      }
      // Package-manager installation gives the Chromium sandbox helper root ownership. On disposable Linux
      // runners exercise that installed copy after proving its files match the candidate being qualified.
      const linuxRoot = path.join(dest, "opt/abliterato");
      const systemDeb = os === "linux" && process.env.ABLITERATO_QUALIFY_SYSTEM_DEB === "1";
      if (systemDeb) {
        execFileSync("diff", ["-qr", "--no-dereference", linuxRoot, "/opt/abliterato"], { stdio: "inherit" });
        const sandbox = await stat("/opt/abliterato/chrome-sandbox");
        if (sandbox.uid !== 0 || (sandbox.mode & 0o7777) !== 0o4755) {
          throw new Error("The installed Chromium sandbox helper must be root-owned with mode 4755.");
        }
      }
      const electron =
        os === "macos"
          ? path.join(dest, "Abliterato.app/Contents/MacOS/Abliterato")
          : os === "windows"
            ? path.join(dest, "Abliterato.exe")
            : path.join(systemDeb ? "/opt/abliterato" : linuxRoot, "Abliterato");
      execFileSync(electron, [path.join(APP, "test/portable-package.js")], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          ABIMG_PACKAGE_DIST: dest,
          ABIMG_TEST_INSTALLED_EXE: electron,
          QUALIFY_TARGET: target,
          QUALIFY_VERSION: version,
        },
        stdio: "inherit",
        timeout: 360000,
      });
      if (os === "macos") {
        execFileSync("codesign", ["--verify", "--deep", "--strict", path.join(dest, "Abliterato.app")]);
      }
      const current = await identify(file, target, version);
      if (current.sha256 !== candidate.sha256 || current.suite !== candidate.suite) {
        throw new Error("The artifact or its tests changed during qualification.");
      }
      let signed = false;
      if (os === "macos" && process.env.APPLE_SIGNING_IDENTITY) {
        execFileSync("xcrun", ["stapler", "validate", snapshot]);
        execFileSync("spctl", ["--assess", "--type", "execute", path.join(dest, "Abliterato.app")]);
        signed = true;
      } else if (os === "windows" && process.env.WINDOWS_CERT_THUMBPRINT) {
        for (const binary of [snapshot, electron, path.join(dest, "resources/engine/abimg.exe")]) {
          execFileSync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "$s = Get-AuthenticodeSignature -LiteralPath $env:VERIFY_BINARY; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Thumbprint -ne $env:WINDOWS_CERT_THUMBPRINT) {exit 1}",
            ],
            { env: { ...process.env, VERIFY_BINARY: binary } },
          );
        }
        signed = true;
      }
      await recordQualification(file, { ...candidate, signed });
      console.log(`Qualified ${candidate.filename} v${version}: ${candidate.sha256}`);
    } finally {
      await rm(dest, { recursive: true, force: true });
    }
  });
}

if (import.meta.main) {
  const [file, version = pkg.version] = process.argv.slice(2);
  const target = platformKeys.find((key) => archiveFilename(key, version) === path.basename(file || ""));
  if (!file || !target) {
    throw new Error("Usage: bun run qualify <target-specific DMG, EXE or DEB> [version]");
  }
  await qualify(path.resolve(file), target, version);
}
