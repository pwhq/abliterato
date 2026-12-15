import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const win = process.platform === "win32";
const venv = path.join(root, ".venv", win ? "Scripts/python.exe" : "bin/python");
const python = process.env.ABIMG_TEST_PYTHON || (existsSync(venv) ? venv : win ? "python" : "python3");
const home = mkdtempSync(path.join(tmpdir(), "abl-engine-test-"));
try {
  const result = Bun.spawnSync(
    [python, "-B", "-m", "unittest", "discover", "-s", "app/test", "-p", "*_test.py", "-v"],
    {
      cwd: root,
      env: { ...process.env, ABIMG_ALLOW_NETWORK: "0", ABIMG_HOME: home, ABIMG_SOCK: path.join(home, ".abimg.sock") },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  process.exitCode = result.success ? 0 : result.exitCode || 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}
