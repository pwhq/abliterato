#!/bin/bash
# Developer runtime setup: creates ABIMG_HOME/.venv (default: this checkout) from lib/requirements.lock with uv, using
# the vendored CPython + wheelhouse when app/vendor/ has them (bun run --cwd app fetch:runtime), otherwise online.
# Consumers never run this; the desktop app's Setup screen does the equivalent with the bundled runtime.
set -euo pipefail
[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || { echo 'error: this MLX setup script requires Apple silicon. Use desktop Setup on Windows or Linux.' >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${ABIMG_HOME:-$ROOT}"
UV="${ABIMG_UV:-$ROOT/app/vendor/uv}"
[[ -x "$UV" ]] || UV="$(command -v uv || true)"
[[ -x "$UV" ]] || { echo "error: uv not found; run: bun run --cwd app fetch:uv (or install uv)" >&2; exit 1; }
export UV_NO_CONFIG=1 UV_CACHE_DIR="${UV_CACHE_DIR:-$HOME_DIR/.uv-cache}"
PYBIN="$ROOT/app/vendor/python-cache/python/bin/python3.13"
if [[ -x "$PYBIN" ]]; then PYARG=(--python "$PYBIN"); else PYARG=(--python 3.13); fi
if [[ -e "$HOME_DIR/.venv" ]]; then
  echo "runtime exists at $HOME_DIR/.venv; move it away first to recreate" >&2; exit 1
fi
"$UV" venv "${PYARG[@]}" --seed "$HOME_DIR/.venv"
if [[ -d "$ROOT/app/vendor/wheels" && -z "${ABIMG_SETUP_ONLINE:-}" ]]; then
  "$UV" pip sync --python "$HOME_DIR/.venv/bin/python" --offline --no-index --find-links "$ROOT/app/vendor/wheels" "$ROOT/lib/requirements.lock"
else
  "$UV" pip sync --python "$HOME_DIR/.venv/bin/python" "$ROOT/lib/requirements.lock"
fi
"$HOME_DIR/.venv/bin/python" -I -c "import mlx.core, mflux; print('runtime ok')"
