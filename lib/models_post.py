"""Post-download steps for the model manifest (lib/models.json), run inside the runtime venv.

Idempotent: every op checks its own result first, so re-running after a partial download or an app upgrade is safe.
Never touches the network (imports offline first); the downloader (app) or download.sh fetches the files.

    python lib/models_post.py --home /path/to/runtime [--manifest lib/models.json]
"""
import offline  # noqa: F401  -- socket guard before anything else

import argparse
import glob
import json
import os
import sys
import tempfile
from pathlib import Path


def patch_text_encoder_config(home, op):
    """mflux's editing path reads text_config.rope_scaling/rope_theta; the Heretic config only has the newer
    rope_parameters spelling. Add the legacy keys (values copied, nothing else changes); keep the original."""
    p = home / op["file"]
    if not p.is_file():
        raise FileNotFoundError(p)
    c = json.loads(p.read_text())
    t = c.get("text_config") or {}
    rp = t.get("rope_parameters")
    if "rope_theta" in t and "rope_scaling" in t:
        return "already patched"
    if not rp:
        return "no rope_parameters; nothing to patch"
    backup = p.with_name(p.name + op.get("backup", ".orig"))
    if not backup.exists() or backup.read_bytes() != p.read_bytes():
        tmp_backup = backup.with_name(backup.name + '.tmp')
        tmp_backup.write_bytes(p.read_bytes())
        os.replace(tmp_backup, backup)
    t.setdefault("rope_theta", rp["rope_theta"])
    t.setdefault("rope_scaling", {"mrope_section": rp["mrope_section"], "mrope_interleaved": rp.get("mrope_interleaved", True),
                                  "rope_type": rp.get("rope_type", "default")})
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(c, indent=2) + "\n")
    os.replace(tmp, p)
    return "patched"


def rekey_lora(home, op):
    """mflux 0.24 expects a 'transformer.' key prefix; re-key the Comfy-Org LoRA once."""
    src, dst = home / op["src"], home / op["dst"]
    if dst.is_file() and dst.stat().st_size > 0:
        return "exists"
    if not src.is_file():
        raise FileNotFoundError(src)
    import mlx.core as mx
    d = mx.load(str(src))
    prefix = op.get("prefix", "transformer.")
    # MLX appends .safetensors to any other extension. Stage on the same volume
    # with the final extension so a failed save never exposes a partial adapter.
    with tempfile.TemporaryDirectory(dir=dst.parent, prefix=".rekey-") as stage:
        tmp = Path(stage) / dst.name
        mx.save_safetensors(str(tmp), {prefix + k: v for k, v in d.items()})
        os.replace(tmp, dst)
    # Older installers left an extra copy here after trying to rename the .part file.
    dst.with_name(dst.name + ".part.safetensors").unlink(missing_ok=True)
    return "written"


def symlink(home, op):
    link, target = home / op["link"], op["target"]
    if link.is_symlink():
        if os.readlink(link) == target and link.exists():
            return "exists"
        link.unlink()
    elif link.exists():
        return "a real file is in the way; left alone"
    if not (link.parent / target).exists():
        raise FileNotFoundError(link.parent / target)
    link.symlink_to(target)
    return "linked"


def cleanup(home, op):
    n = 0
    for g in op["globs"]:
        for f in glob.glob(str(home / g), recursive=True):
            try:
                os.remove(f); n += 1
            except OSError:
                pass
    return f"removed {n}"


OPS = {"patch_text_encoder_config": patch_text_encoder_config, "rekey_lora": rekey_lora, "symlink": symlink, "cleanup": cleanup}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--home", required=True, help="runtime dir holding models/ and loras/ (ABIMG_HOME)")
    ap.add_argument("--manifest", default=str(Path(__file__).with_name("models.json")))
    a = ap.parse_args()
    home = Path(a.home).resolve()
    m = json.loads(Path(a.manifest).read_text())
    for op in m.get("post", []):
        fn = OPS.get(op["op"])
        if not fn:
            print(f"post: unknown op {op['op']}", file=sys.stderr); return 2
        try:
            print(f"post: {op['op']}: {fn(home, op)}", flush=True)
        except Exception as e:
            print(f"post: {op['op']}: error: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
            return 1
    print("POST_DONE", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
