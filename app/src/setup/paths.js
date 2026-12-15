'use strict';
// One path model for the desktop app, shared by main.js, the setup modules and the tests.
//
//   CODE_ROOT  where the engine code lives: the checkout in development, Contents/Resources/engine when packaged.
//   HOME       where the runtime data lives (ABIMG_HOME): .venv/, python/, models/, loras/, outputs/, socket, logs.
//              Development: the checkout itself (nothing moves). Packaged: ~/Library/Application Support/Abliterato.
//              The person can keep it elsewhere (another drive, say): the choice is one line in LOCATION, a small
//              file that stays at the default place so the app can find the folder at launch. ABIMG_HOME still wins
//              unless ABIMG_LOCATION_FILE names the file to read (tests and the first-run preview).
//   RUNTIME_SRC app/vendor (build inputs) in development, Contents/Resources/runtime (ready-to-run Python) when packaged.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The folder named in a location file, when it is still there. `missing` is a named folder that is not (an unplugged drive). */
function readLocation(file) {
  let home = null;
  try { home = JSON.parse(fs.readFileSync(file, 'utf8')).home; } catch { return {}; }
  if (typeof home !== 'string' || !path.isAbsolute(home)) return {};
  try { if (fs.statSync(home).isDirectory()) return { home }; } catch {}
  return { missing: home };
}

function resolvePaths({ packaged, resourcesPath, appDataDir, env = process.env, appDir = path.resolve(__dirname, '..', '..') }) {
  const CODE_ROOT = packaged ? path.join(resourcesPath, 'engine') : path.resolve(env.ABIMG_ROOT || path.resolve(appDir, '..'));
  const DEFAULT_HOME = packaged ? path.join(appDataDir, 'Abliterato') : CODE_ROOT;
  const LOCATION = env.ABIMG_LOCATION_FILE ? path.resolve(env.ABIMG_LOCATION_FILE) : path.join(packaged ? DEFAULT_HOME : path.join(appDir, '.userdata'), 'location.json');
  const located = env.ABIMG_LOCATION_FILE || !env.ABIMG_HOME ? readLocation(LOCATION) : {};
  const HOME = path.resolve(located.home || env.ABIMG_HOME || DEFAULT_HOME);
  const RUNTIME_SRC = packaged ? path.join(resourcesPath, 'runtime') : path.join(appDir, 'vendor');
  if (process.platform === 'darwin' && process.arch !== 'arm64') throw new Error('Abliterato requires Apple silicon on macOS.');
  const portable = process.platform !== 'darwin' || (!packaged && env.ABIMG_BACKEND === 'portable');
  const binary = process.platform === 'win32' ? 'abimg.exe' : 'abimg';
  let SOCK = env.ABIMG_SOCK || path.join(HOME, '.abimg.sock');
  if (Buffer.byteLength(SOCK) > 100) SOCK = path.join(os.tmpdir(), `abliterato-${os.userInfo().uid}.sock`); // sun_path is 104 bytes
  let PY_TAR = null;
  try { PY_TAR = fs.readdirSync(RUNTIME_SRC).filter(f => /^cpython-.*-aarch64-apple-darwin-install_only.*\.tar\.gz$/.test(f)).map(f => path.join(RUNTIME_SRC, f))[0] || null; } catch {}
  return {
    packaged, portable, CODE_ROOT, HOME, DEFAULT_HOME, LOCATION, LOCATION_MISSING: located.missing || null, RUNTIME_SRC, SOCK,
    // ABIMG_WORKERS swaps in stand-in helpers for the first-run preview; a packaged app never reads it.
    WORKERS: packaged ? path.join(CODE_ROOT, 'workspace') : env.ABIMG_WORKERS ? path.resolve(env.ABIMG_WORKERS) : path.join(appDir, 'vendor', 'workspace', `${process.platform}-${process.arch}`),
    CLI: portable ? path.join(packaged ? CODE_ROOT : path.join(RUNTIME_SRC, 'portable', `${process.platform}-${process.arch}`), binary) : path.join(CODE_ROOT, 'abimg'),
    LIB: path.join(CODE_ROOT, 'lib'),
    MANIFEST: env.ABIMG_MODELS_MANIFEST ? path.resolve(env.ABIMG_MODELS_MANIFEST) : path.join(CODE_ROOT, 'lib', portable ? 'models-portable.json' : 'models.json'),
    LOCK: path.join(CODE_ROOT, 'lib', 'requirements.lock'),
    POST: path.join(CODE_ROOT, 'lib', 'models_post.py'),
    VENV: path.join(HOME, '.venv'),
    PY: packaged && !portable ? path.join(RUNTIME_SRC, 'python', 'bin', 'python3.13') : path.join(HOME, '.venv', 'bin', 'python'),
    PYTHON_DIR: path.join(HOME, 'python'),
    UV: path.join(HOME, 'bin', 'uv'),
    STATE: path.join(HOME, 'runtime.json'),
    OUT: env.ABIMG_OUTPUTS ? path.resolve(env.ABIMG_OUTPUTS) : path.join(HOME, 'outputs'),
    DATA: env.ABIMG_USERDATA ? path.resolve(env.ABIMG_USERDATA) : packaged ? path.join(HOME, 'userdata') : path.join(appDir, '.userdata'),
    UV_SRC: path.join(RUNTIME_SRC, 'uv'),
    WHEELS: path.join(RUNTIME_SRC, 'wheels'),
    RUNTIME_META: path.join(RUNTIME_SRC, 'runtime.json'),
    PY_TAR,
  };
}

/** The abimg wrapper's offline environment, plus the fixed PATH the app has always used. */
function engineEnv(P, extra = {}) {
  return {
    ...process.env, PATH: process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin', PYTHONUNBUFFERED: '1',
    ABIMG_HOME: P.HOME, ABIMG_SOCK: P.SOCK,
    HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_DATASETS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1', TORCH_CPP_LOG_LEVEL: 'ERROR', PYTHONWARNINGS: 'ignore',
    ...extra,
  };
}

module.exports = { resolvePaths, engineEnv, readLocation };
