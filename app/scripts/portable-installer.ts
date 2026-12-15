import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const app = path.resolve(import.meta.dir, "..");

export function buildInstaller(target: "win32" | "linux", source: string, file: string, version: string): void {
  if (target === "win32") {
    const compiler =
      process.env.ISCC ||
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Inno Setup 6", "ISCC.exe");
    const signer = process.env.WINDOWS_SIGNTOOL;
    const cert = process.env.WINDOWS_CERT_THUMBPRINT;
    if (!!signer !== !!cert || (cert && !/^[a-f0-9]{40}$/i.test(cert))) {
      throw new Error("Set WINDOWS_SIGNTOOL and the signing certificate thumbprint together.");
    }
    const signArgs = [
      "sign",
      "/sha1",
      cert || "",
      "/fd",
      "SHA256",
      "/tr",
      "http://timestamp.digicert.com",
      "/td",
      "SHA256",
    ];
    if (signer) {
      for (const name of [
        "Abliterato.exe",
        "resources/engine/abimg.exe",
        "resources/engine/abliterato-server.exe",
        "resources/engine/workspace/abliterato-chat.exe",
        "resources/engine/workspace/abliterato-controls.exe",
      ]) {
        execFileSync(signer, [...signArgs, path.join(source, name)], { stdio: "inherit" });
      }
    }
    execFileSync(
      compiler,
      [
        `/DSourceDir=${source}`,
        `/DAppVersion=${version}`,
        `/O${path.dirname(file)}`,
        `/F${path.basename(file, ".exe")}`,
        ...(signer ? ["/DSignRelease", `/Srelease=$q${signer}$q ${signArgs.join(" ")} $f`] : []),
        path.join(app, "build/windows.iss"),
      ],
      { stdio: "inherit" },
    );
    return;
  }
  const root = path.join(path.dirname(file), "deb");
  const dest = path.join(root, "opt/abliterato");
  cpSync(source, dest, { recursive: true, verbatimSymlinks: true });
  chmodSync(dest, 0o755);
  // dpkg installs this root-owned helper; never launch Electron with --no-sandbox.
  // The pinned Bun's fs.chmodSync drops special mode bits. Set this on the staging copy only.
  execFileSync("chmod", ["4755", path.join(dest, "chrome-sandbox")]);
  const control = path.join(root, "DEBIAN");
  mkdirSync(control, { recursive: true });
  writeFileSync(
    path.join(control, "control"),
    `Package: abliterato
Version: ${version}
Architecture: amd64
Maintainer: Paraworks LLC <support@paraworks.co>
Section: graphics
Priority: optional
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libxss1, libgbm1, libnotify-bin (>= 0.8.0), python3-gi, gir1.2-atspi-2.0
Description: Offline personal agent workspace
`,
  );
  const launchers = path.join(root, "usr/share/applications");
  const icons = path.join(root, "usr/share/pixmaps");
  mkdirSync(launchers, { recursive: true });
  mkdirSync(icons, { recursive: true });
  copyFileSync(path.join(app, "assets/icon.png"), path.join(icons, "abliterato.png"));
  writeFileSync(
    path.join(launchers, "abliterato.desktop"),
    `[Desktop Entry]
Name=Abliterato
Type=Application
Exec=/opt/abliterato/Abliterato
Icon=abliterato
X-GNOME-UsesNotifications=true
Categories=Utility;Graphics;
Terminal=false
`,
  );
  execFileSync("dpkg-deb", ["--root-owner-group", "-Zxz", "-z3", "--build", root, file], { stdio: "inherit" });
}
