#!/bin/bash
# Developer path for the model download: fetches every repo in lib/models.json (pinned revisions) with the hf CLI
# from the runtime venv, then runs the post steps (lib/models_post.py). The desktop app does the same thing with its own
# downloader in the Setup screen. This is the ONLY script in the checkout that uses the network; ./abimg runs offline.
#
#   ./download.sh                 # into this checkout (ABIMG_HOME unset)
#   ABIMG_HOME=/path ./download.sh
set -euo pipefail
[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || { echo 'error: this MLX model download requires Apple silicon. Use desktop Setup on Windows or Linux.' >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${ABIMG_HOME:-$ROOT}"
PY="$HOME_DIR/.venv/bin/python"
[[ -x "$PY" ]] || { echo "error: runtime missing at $HOME_DIR/.venv; run ./setup.sh first" >&2; exit 1; }
export HF_HUB_DISABLE_PROGRESS_BARS=0 HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_IMPLICIT_TOKEN=1 HF_HUB_DISABLE_XET=1
"$PY" - "$ROOT/lib/models.json" "$HOME_DIR" <<'PY'
import json, subprocess, sys
manifest, home = json.load(open(sys.argv[1])), sys.argv[2]
for r in manifest["repos"]:
    if r.get("optional"):
        continue
    cmd = [sys.executable, "-m", "huggingface_hub.cli.hf", "download", r["repo"], "--revision", r["revision"], "--local-dir", f"{home}/{r['dest']}"]
    for inc in r["include"]:
        cmd += ["--include", inc]
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)
PY
"$PY" "$ROOT/lib/models_post.py" --home "$HOME_DIR"
echo DOWNLOAD_DONE
