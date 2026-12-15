"""abimg CLI: local, offline text-to-image. See README.md.

Client side (this file's top level) never imports mlx/mflux, so talking to a running
daemon is instant. Without a daemon, generation runs in-process.
"""
import offline  # noqa: F401  -- env kill-switches + socket guard, before anything else

import argparse
import hashlib
import json
import os
import platform
import random
import socket
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

CODE_ROOT = Path(__file__).resolve().parent.parent  # where lib/ lives (the checkout, or Abliterato.app/Contents/Resources/engine)
# ABIMG_HOME: where the runtime data lives (.venv, models/, loras/, outputs/, socket, logs). Defaults to the checkout,
# so `./abimg` in a dev tree behaves as before; the desktop app points it at ~/Library/Application Support/Abliterato.
def default_home():
    if not getattr(sys, "frozen", False):
        return CODE_ROOT
    if sys.platform == "win32":
        return Path(os.environ["APPDATA"]) / "Abliterato"
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/Abliterato"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "Abliterato"


HOME = Path(os.environ.get("ABIMG_HOME") or default_home()).resolve()
SOCK = Path(os.environ.get("ABIMG_SOCK") or (HOME / ".abimg.sock"))
OUTDIR = HOME / "outputs"
if sys.platform == 'darwin' and platform.machine() != 'arm64':
    raise SystemExit('Abliterato requires Apple silicon on macOS.')
PORTABLE = sys.platform in ('win32', 'linux')
UC_LORA = HOME / "loras" / ("_chatrlabs/chatrlabs-omni-lora-v0.1-bf16.safetensors" if PORTABLE else "uncensored-omni.safetensors")


def code_version():
    """Hash of lib/*.py. A daemon reports the version it started with, so clients can spot one running old code.
    (app/src/setup/code-version.js computes the same hash for the desktop and server.)"""
    h = hashlib.sha1()
    for f in sorted((CODE_ROOT / "lib").glob("*.py")):
        h.update(f.name.encode())
        h.update(b"\0")
        h.update(f.read_bytes())
    return h.hexdigest()[:12]


CODE_VERSION = code_version()

USAGE_EXTRA = """
modes (pick one; default = fast):
  (default)   4-step Lightning v2-RL distill  ~50 s @1024² (~25 s @768²), +~10 s load without daemon
  --hq        original 40-step base model     ~7.5 min @1024²
  --turbo8    Comfy-Org 8-step LoRA (legacy)  ~100 s @1024²

daemon (keeps the model in memory; skips the load on every call):
  abimg serve [--idle MIN]   start in background (unix socket, no TCP), exits after 15 idle min
                             (it holds ~25-40 GB while loaded; `abimg stop` frees it)
  abimg stop | abimg status

editing (same model, same modes; up to 10 reference images, first = source):
  abimg edit photo.png "make it night, keep everything else"
  abimg edit person.png jacket.png "put the person from image 1 in the jacket from image 2"
  abimg "add round glasses" -i photo.png --strength 0.8

batch editing: a DIRECTORY means "one edit per image in it" (png jpg jpeg webp heic bmp tif):
  abimg edit ~/pics "make it a watercolor"            every image in ~/pics, same instruction
  abimg edit ~/pics -r "..."                          ... including subfolders
  abimg edit ~/pics logo.png "add the logo from image 2 to the shirt"
                                                      files next to a directory = extra references
                                                      (image 2, 3, ...) added to EVERY edit
  abimg edit a.png b.png c.png --each "..."           treat listed files as a batch, not as references
  Model loads once; batch size is picked from free memory (--batch N to override, 1 = sequential).
  Progress, ETA, and failures are reported; a failing image doesn't stop the batch.

output: every run writes a new folder outputs/YYYYmmdd-HHMMSS/ with the images and run.json
  (prompt, settings, seeds, sources, timings). Edits are named <source>_edit.png, generations
  seed_<N>.png. -o FILE writes exactly that file (single image); -o DIR/ uses DIR as the run folder.
"""


def build_parser():
    p = argparse.ArgumentParser(prog="abimg", description="Local, offline image generation and editing (Qwen-Image-2.1 + Heretic encoder).",
                                formatter_class=argparse.RawDescriptionHelpFormatter, epilog=None if PORTABLE else USAGE_EXTRA)
    p.add_argument("prompt", nargs="+")
    m = p.add_mutually_exclusive_group()
    m.add_argument("--hq", action="store_true", help="40-step full-quality mode (old default)")
    m.add_argument("--turbo8", "--fast8", action="store_true", help="old 8-step Comfy-Org LoRA mode")
    p.add_argument("-f", "--fast", action="store_true", help=argparse.SUPPRESS)  # now the default; kept for compat
    p.add_argument("-s", "--steps", type=int, help="steps (hq/base modes only; fast is fixed at 4)")
    p.add_argument("-W", "--width", type=int, default=1024)
    p.add_argument("-H", "--height", type=int, default=1024)
    p.add_argument("--size", help="WxH, e.g. 1344x768")
    p.add_argument("-S", "--seed", type=int)
    p.add_argument("-n", "--n", type=int, default=1, help="number of images (consecutive seeds)")
    p.add_argument("-o", "--out", help="output file (single image) or directory (ends with / or exists): used instead of outputs/<timestamp>/")
    p.add_argument("-u", "--uncensored-lora", nargs="?", const=1.0, type=float, metavar="SCALE",
                   help="add chatrlabs Uncensored Omni LoRA (default scale 0.5 in fast mode, 1.0 with --hq)")
    p.add_argument("-g", "--guidance", type=float, help="true CFG (default 1 = off; >1 doubles step cost)")
    p.add_argument("--neg", default=" ", help="negative prompt (only used when guidance > 1)")
    p.add_argument("-q", "--quantize", default="4" if PORTABLE else "8", help="CPU: installed Q4 weights. MLX: 3|4|5|6|8 or none (default 8).")
    p.add_argument("--lora", nargs=2, action="append", metavar=("PATH", "SCALE"), default=[], help="extra local LoRA (repeatable)")
    p.add_argument("--model", help="alternative LOCAL model dir (default $ABIMG_HOME/models/qwen-image-2.1-heretic)")
    p.add_argument("--cache-ratio", type=float, help="step-cache ratio (only useful for --hq)")
    p.add_argument("--open", action="store_true", help="open images when done")
    p.add_argument("--no-daemon", action="store_true", help="don't use a running daemon")
    e = p.add_argument_group("editing (also: abimg edit IMG [IMG...] \"instruction\")")
    e.add_argument("-i", "--image", action="append", default=[], metavar="IMG|DIR",
                   help="reference/source image (repeat for multi-reference, up to 10; first = edit source). "
                        "A directory = batch: one edit per image in it")
    e.add_argument("--res", type=int, default=1024, help="edit pixel budget (output ~res² keeping the source (first) image's aspect). default 1024")
    e.add_argument("--strength", type=float, default=1.0, help="<1 keeps more of the source (e.g. 0.6)")
    e.add_argument("--mask", help="inpaint mask: white = repaint, black = keep")
    e.add_argument("-r", "--recursive", action="store_true", help="batch: include images in subfolders")
    e.add_argument("--each", action="store_true", help="batch: edit each listed file separately (instead of multi-reference)")
    e.add_argument("--batch", type=int, help="batch: images per forward pass (default auto from free memory; 1 = sequential)")
    return p


IMG_EXT = (".png", ".jpg", ".jpeg", ".webp", ".heic", ".heif", ".bmp", ".tif", ".tiff")


def list_images(d, recursive):
    it = Path(d).rglob("*") if recursive else Path(d).iterdir()
    return sorted(p.resolve() for p in it
                  if p.is_file() and p.suffix.lower() in IMG_EXT and not any(x.startswith(".") for x in p.relative_to(d).parts))


def new_run_dir(base=None):
    """outputs/YYYYmmdd-HHMMSS, or -2, -3 ... if that name is taken (mkdir is atomic, so concurrent runs can't collide)."""
    base = base or OUTDIR
    base.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    for k in range(1, 1000):
        d = base / (ts if k == 1 else f"{ts}-{k}")
        try:
            d.mkdir()
            return d
        except FileExistsError:
            continue
    raise RuntimeError("could not create a run folder")


def make_request(a):
    if a.size:
        a.width, a.height = (int(x) for x in a.size.lower().split("x"))
    mode = "hq" if a.hq else "turbo8" if a.turbo8 else "fast"
    seed = a.seed if a.seed is not None else random.randrange(1_000_000_000)
    seeds = [seed + i for i in range(a.n)]
    loras = [[str(Path(p).expanduser().resolve()), float(sc)] for p, sc in a.lora]
    if a.uncensored_lora is not None:
        if a.uncensored_lora < 0:  # bare -u: 1.0 for --hq, 0.5 with the few-step distill LoRAs
            a.uncensored_lora = 1.0 if mode == "hq" else 0.5
        loras.append([str(UC_LORA), float(a.uncensored_lora)])
    q = None if str(a.quantize).lower() in ("none", "bf16", "0") else int(a.quantize)

    # ---- inputs: directories = batch sources; files = sources (--each) or references
    dirs, files = [], []
    for x in a.image:
        p = Path(x).expanduser().resolve()
        if p.is_dir():
            dirs.append(p)
        elif p.is_file():
            files.append(str(p))
        else:
            raise SystemExit(f"error: image not found: {x}")
    sources = []
    for d in dirs:
        found = list_images(d, a.recursive)
        if not found:
            raise SystemExit(f"error: no images ({' '.join(IMG_EXT)}) in {d}" + ("" if a.recursive else " (use -r for subfolders)"))
        sources += [str(f) for f in found]
    if a.each:
        sources += files; files = []
    sources = list(dict.fromkeys(sources))  # de-dup, keep order
    batch = bool(sources)
    if batch and len(files) > 9:
        raise SystemExit("error: at most 9 extra reference images (10 total per edit)")
    if not batch and len(files) > 10:
        raise SystemExit("error: at most 10 reference images per edit")
    is_edit = batch or bool(files)

    # ---- outputs
    out_file, run_dir = None, None
    if a.out:
        o = Path(a.out).expanduser()
        if a.out.endswith("/") or o.is_dir():
            o.mkdir(parents=True, exist_ok=True); run_dir = o.resolve()
        else:
            out_file = o.resolve()
    else:
        run_dir = new_run_dir()

    def target(stem, s):
        if out_file is not None:
            if n_out == 1:
                return out_file
            return out_file.with_name(f"{out_file.stem}_{stem}_seed_{s}{out_file.suffix or '.png'}")
        return run_dir / (f"{stem}_seed_{s}.png" if a.n > 1 else f"{stem}.png")

    items, outs = [], []
    if batch:
        n_out = len(sources) * len(seeds)
        stems = {}
        for src in sources:
            base = Path(src).stem
            k = stems.get(base, 0) + 1; stems[base] = k
            stem = f"{base}_edit" if k == 1 else f"{base}-{k}_edit"
            for s in seeds:
                o = str(target(stem, s)); outs.append(o)
                items.append(dict(images=[src] + files, seed=s, out=o, source=src))
    elif is_edit:
        n_out = len(seeds)
        for s in seeds:
            o = str(target(f"{Path(files[0]).stem}_edit", s)); outs.append(o)
            items.append(dict(images=files, seed=s, out=o, source=files[0]))
    else:
        n_out = len(seeds)
        if out_file is not None:
            outs = [str(out_file if n_out == 1 else out_file.with_name(f"{out_file.stem}_seed_{s}{out_file.suffix or '.png'}")) for s in seeds]
        else:
            outs = [str(run_dir / f"seed_{s}.png") for s in seeds]
    explicit_size = a.size or a.width != 1024 or a.height != 1024
    return dict(prompt=" ".join(a.prompt), mode=mode, images=files if not batch else [], items=items, batch=batch,
                batch_size=a.batch, res=a.res, strength=a.strength,
                mask=str(Path(a.mask).expanduser().resolve()) if a.mask else None,
                explicit_size=bool(explicit_size), steps=a.steps, width=a.width, height=a.height,
                seeds=seeds, outs=outs, loras=loras, guidance=a.guidance, neg=a.neg, quantize=q,
                model=a.model, cache_ratio=a.cache_ratio, run_dir=str(run_dir) if run_dir else None,
                uncensored_lora=a.uncensored_lora, argv=sys.argv[1:])


# ------------------------------------------------------------------ server side (imports mlx)
def fmt_s(x):
    x = int(round(x))
    return f"{x // 60}m{x % 60:02d}s" if x >= 60 else f"{x}s"


def _orig(req, p):
    """Inputs staged for the daemon map back to the user's original paths in run.json / PNG metadata."""
    return (req.get("path_map") or {}).get(p, p)


def write_run_json(req, settings, records, t0, extra=None):
    if not req.get("run_dir"):
        return None
    for r in records:
        if r.get("references"):
            r["references"] = [_orig(req, x) for x in r["references"]]
    ok = [r for r in records if not r.get("error")]
    data = dict(
        abimg_version=2, created=datetime.fromtimestamp(t0).isoformat(timespec="seconds"),
        command=["abimg"] + list(req.get("argv") or []), kind="edit" if req.get("items") else "generate",
        prompt=req["prompt"], settings=settings, seeds=req["seeds"],
        sources=list(dict.fromkeys(r["source"] for r in records if r.get("source"))) if req.get("items") else [],
        reference_images=[_orig(req, x) for x in req.get("images") or []],
        results=records, failures=[r for r in records if r.get("error")],
        timings=dict(total_s=round(time.time() - t0, 2), images_ok=len(ok),
                     s_per_image=round((time.time() - t0) / len(ok), 2) if ok else None, **(extra or {})),
        offline=True,
    )
    path = Path(req["run_dir"]) / "run.json"
    path.write_text(json.dumps(data, indent=2))
    return str(path)


def _resolve(req):
    import abimg_engine as E
    preset = E.PRESETS[req["mode"]]
    steps = req["steps"] or preset["steps"]
    note = None
    if req["mode"] == "fast" and steps != 4:
        note = "note: fast mode is a 4-step distill; ignoring --steps"; steps = 4
    guidance = req["guidance"] if req["guidance"] is not None else preset["guidance"]
    loras = [(Path(p), s) for p, s in preset["loras"]] + [(Path(p), s) for p, s in req["loras"]]
    settings = dict(mode=req["mode"], steps=steps, scheduler=preset["scheduler"], guidance=guidance,
                    negative_prompt=req["neg"] if guidance and guidance > 1 else None,
                    quantize=req["quantize"] or "bf16", loras=[[str(p), s] for p, s in loras],
                    model=req["model"] or str(E.MODEL_DIR))
    return steps, preset["scheduler"], guidance, loras, settings, note


def run_request(engine, req, log=print):
    import abimg_engine as E
    t0 = time.time()
    steps, scheduler, guidance, loras, settings, note = _resolve(req)
    if note:
        log(note)
    if req.get("items"):
        return run_edit(engine, req, log, steps, scheduler, guidance, loras, settings, t0)
    lt = engine.load(req["quantize"], loras, req["model"], edit=False)
    if lt:
        log(f"loaded model in {lt:.1f}s")
    settings.update(width=req["width"], height=req["height"], cache_ratio=req["cache_ratio"])
    results, records = [], []
    for k, (seed, out) in enumerate(zip(req["seeds"], req["outs"]), 1):
        E.reset_peak()
        try:
            gt = engine.generate(req["prompt"], seed, req["width"], req["height"], steps, scheduler, guidance,
                                 req["neg"], out, step_cache_ratio=req["cache_ratio"])
        except Exception as e:  # keep going with the next seed
            log(f"[{k}/{len(req['seeds'])}] seed {seed}: FAILED {type(e).__name__}: {e}")
            records.append(dict(seed=seed, out=out, error=f"{type(e).__name__}: {e}")); continue
        log(f"[{k}/{len(req['seeds'])}] seed {seed}: {gt:.1f}s, peak {E.peak_gb():.1f} GB -> {out}")
        records.append(dict(seed=seed, out=out, seconds=round(gt, 2), peak_gb=round(E.peak_gb(), 1)))
        results.append(out)
    write_run_json(req, settings, records, t0, dict(load_s=round(lt, 2)))
    return results, time.time() - t0


# ---- editing (single, multi-reference, and batch)
def _image_size(path):
    """(w, h) after EXIF orientation, from the header only (no decode)."""
    from PIL import Image
    if Path(path).suffix.lower() in (".heic", ".heif"):
        out = subprocess.run(["/usr/bin/sips", "-g", "pixelWidth", "-g", "pixelHeight", str(path)], capture_output=True, text=True).stdout
        vals = [int(l.split(":")[1]) for l in out.splitlines() if "pixel" in l]
        return vals[0], vals[1]
    with Image.open(path) as im:
        w, h = im.size
        try:
            if im.getexif().get(274) in (5, 6, 7, 8):
                w, h = h, w
        except Exception:
            pass
        return w, h


def _readable(path, tmpdir):
    """PIL can't read HEIC: convert it locally with macOS's sips (no network) to a temp PNG."""
    if Path(path).suffix.lower() not in (".heic", ".heif"):
        return str(path)
    out = Path(tmpdir) / (Path(path).stem + f"_{abs(hash(str(path))) % 10**8}.png")
    if not out.exists():
        r = subprocess.run(["/usr/bin/sips", "-s", "format", "png", str(path), "--out", str(out)], capture_output=True, text=True)
        if r.returncode or not out.exists():
            raise RuntimeError(f"could not convert HEIC: {r.stderr.strip()[:200]}")
    return str(out)


# Measured with bench/batch_bench.py on M4 Pro 48 GB, 4-step edit, 4 images (README "Batch editing"):
#   @1024: 1/pass 75.3 s/img (31.7 GB peak) | 2/pass 71.7 (31.7 GB) | 4/pass 72.9 (39.9 GB, swapped)
#   @768:  1/pass 34.5 s/img (27.1 GB)      | 2/pass 35.8 (27.1 GB) | 4/pass 37.4 (30.3 GB)
# The DiT is compute-bound at these token counts, so stacking images in the batch dimension buys
# at most ~5 % and costs memory; one-at-a-time with the model kept loaded and CPU work overlapped
# is the fastest swap-free choice, so that is what "auto" picks. --batch N is clamped to what fits.
PEAK_BASE_GB, PEAK_GB_PER_KTOKEN, EXTRA_ITEM_GB_PER_KTOKEN, SAFETY_GB = 21.2, 1.28, 0.5, 2.0
AUTO_BATCH = 1


def batch_plan(n_items, out_wh, ref_whs, requested=None):
    """-> (images per pass, note). Estimates peak GPU memory from the token count and keeps it under
    both MLX's recommended working set and what macOS can hand out without swapping."""
    import abimg_engine as E
    limit, active = E.memory_info()
    ktok = (sum((w // 16) * (h // 16) for w, h in ref_whs) + (out_wh[0] // 16) * (out_wh[1] // 16)) / 1000
    budget = min(limit, active + _free_system_bytes()) / 1e9 - SAFETY_GB
    peak1 = PEAK_BASE_GB + PEAK_GB_PER_KTOKEN * ktok
    per_extra = EXTRA_ITEM_GB_PER_KTOKEN * ktok
    # measured: a 2nd image fits inside the single-image peak (that peak is set by encoding, not the DiT);
    # each image beyond 2 adds ~0.5 GB per 1k tokens
    fits = 2 + int(max(0.0, budget - peak1) // per_extra) if budget >= peak1 else 1
    want = requested or AUTO_BATCH
    b = max(1, min(want, fits, n_items))
    note = ""
    if requested and b < requested:
        note = f"--batch {requested} would need ~{peak1 + per_extra * max(0, requested - 2):.0f} GB, ~{budget:.0f} GB usable now; using {b} to avoid swap"
    if peak1 > budget + SAFETY_GB:
        note = (note + "; " if note else "") + f"warning: ~{peak1:.0f} GB needed but ~{budget + SAFETY_GB:.0f} GB free, expect swapping (close apps or use --res 768)"
    return b, note


def _free_system_bytes():
    """free + inactive + purgeable + speculative pages (what macOS can hand out without swapping)."""
    try:
        out = subprocess.run(["/usr/bin/vm_stat"], capture_output=True, text=True).stdout
        page = int(out.split("page size of ")[1].split()[0])
        vals = {}
        for l in out.splitlines()[1:]:
            if ":" in l:
                k, v = l.split(":", 1)
                vals[k.strip()] = int(v.strip().rstrip("."))
        pages = sum(vals.get(k, 0) for k in ("Pages free", "Pages inactive", "Pages purgeable", "Pages speculative"))
        return pages * page
    except Exception:
        return 8 * 1024**3


def run_edit(engine, req, log, steps, scheduler, guidance, loras, settings, t0):
    import tempfile
    from concurrent.futures import ThreadPoolExecutor
    import abimg_engine as E
    from mflux.models.qwen21.latent_creator.qwen_image21_latent_creator import QwenImage21LatentCreator as LC
    from PIL.PngImagePlugin import PngInfo

    lt = engine.load(req["quantize"], loras, req["model"], edit=True)
    if lt:
        log(f"loaded model in {lt:.1f}s")
    import mflux.models.qwen21.variants.edit.qwen_image_21_edit as ed
    if scheduler not in ed.EDIT_SCHEDULERS:
        ed.EDIT_SCHEDULERS = tuple(ed.EDIT_SCHEDULERS) + (scheduler,)
    res = req["res"]
    items = [dict(it, idx=i) for i, it in enumerate(req["items"])]
    N = len(items)
    fast_path = req["strength"] >= 1 and not req["mask"] and (guidance or 1) <= 1
    shared_refs = req['batch'] and any(len(it['images']) > 1 for it in items)
    conditioning = {} if fast_path and (len(req['seeds']) > 1 or shared_refs) else None
    settings.update(res=res, strength=req["strength"], mask=req["mask"], uncensored_lora=req.get("uncensored_lora"))
    records = {}
    # Keep interrupted conversions with the run that owns them so deleting the chat also removes them.
    scratch = Path(req['run_dir']) if req.get('run_dir') else HOME / '.tmp'
    scratch.mkdir(exist_ok=True)
    tmpdir = tempfile.mkdtemp(prefix='.abimg-heic-', dir=scratch)

    # sizes -> output size; group identical layouts so they can share a forward pass
    for it in items:
        try:
            whs = [_image_size(p) for p in it["images"]]
            it["whs"] = [LC.dimensions(res, w / h) for w, h in whs]
            it["out_wh"] = (req["width"], req["height"]) if req["explicit_size"] else it["whs"][0]
        except Exception as e:
            records[it["idx"]] = dict(source=it["source"], out=it["out"], seed=it["seed"], error=f"unreadable image: {type(e).__name__}: {e}"
                                      + (" (macOS privacy settings block this process from that folder)" if getattr(e, "errno", None) == 1 else ""))
            log(f"skipping {Path(it['source']).name}: unreadable ({type(e).__name__}: {e})")
    todo = [it for it in items if it["idx"] not in records]
    todo.sort(key=lambda it: (tuple(it["whs"]), tuple(it["out_wh"]), it["idx"]))
    if req["batch"] and fast_path and todo:
        B, note = batch_plan(len(todo), todo[0]["out_wh"], todo[0]["whs"], req["batch_size"])
        if note:
            log(note)
    else:
        B = 1
        if req["batch_size"] and req["batch_size"] > 1:
            log("note: --batch needs the plain fast/hq edit path (no --mask, --strength<1 or -g>1); running one at a time")
    B = max(1, B)
    chunks = []
    for it in todo:
        if chunks and len(chunks[-1]) < B and chunks[-1][0]["whs"] == it["whs"] and chunks[-1][0]["out_wh"] == it["out_wh"]:
            chunks[-1].append(it)
        else:
            chunks.append([it])
    if req["batch"]:
        log(f"batch: {N} edit(s), " + (f"{len(chunks)} pass(es) of up to {B} images" if B > 1 else "one at a time (model loaded once, I/O overlapped)")
            + (f"; {len(records)} unreadable" if records else ""))
    settings.update(batch_size=B)

    def prep(chunk):  # CPU worker: decode/convert/resize while the GPU runs the previous chunk
        out = []
        for it in chunk:
            try:
                paths = [_readable(p, tmpdir) for p in it["images"]]
                out.append((it, paths, E.prepare_edit_images(paths, res) if fast_path else None, None))
            except Exception as e:
                out.append((it, None, None, f"{type(e).__name__}: {e}"))
        return out

    def save(img, it, secs):
        meta = PngInfo()
        meta.add_text("abimg", json.dumps(dict(prompt=req["prompt"], seed=it["seed"], images=[_orig(req, x) for x in it["images"]], **settings)))
        Path(it["out"]).parent.mkdir(parents=True, exist_ok=True)
        img.save(it["out"], pnginfo=meta)

    reader = ThreadPoolExecutor(1)
    writer = ThreadPoolExecutor(1)
    pending_saves = []
    done = len(records)
    t_gen = time.time()
    nxt = reader.submit(prep, chunks[0]) if chunks else None
    for ci, chunk in enumerate(chunks):
        prepared = nxt.result()
        nxt = reader.submit(prep, chunks[ci + 1]) if ci + 1 < len(chunks) else None
        good = []
        for it, paths, pil, err in prepared:
            if err:
                records[it["idx"]] = dict(source=it["source"], out=it["out"], seed=it["seed"], error=err)
                done += 1; log(f"[{done}/{N}] {Path(it['source']).name}: FAILED to read: {err}")
            else:
                good.append((it, paths, pil))

        def run_one(it, paths, pil):
            E.reset_peak()
            ts = time.time()
            if fast_path:
                img = E.edit_batch(engine.model, req["prompt"], [dict(seed=it["seed"], images=pil, size=it["out_wh"])],
                                   steps, scheduler, res, conditioning=conditioning)[0]
            else:
                w, h = it["out_wh"]  # output follows the source (image 1), or --size
                img = engine.model.generate_image(
                    seed=it["seed"], prompt=req["prompt"], num_inference_steps=steps, width=w, height=h,
                    guidance=guidance, negative_prompt=req["neg"] if guidance and guidance > 1 else None,
                    image_paths=paths, output_resolution=res, use_kv_cache=True, mask_image=req["mask"],
                    strength=req["strength"], scheduler=scheduler).image
                E.mx.clear_cache()
            return img, time.time() - ts

        results = []  # (it, img, secs, err)
        if len(good) > 1:
            E.reset_peak()
            ts = time.time()
            try:
                imgs = E.edit_batch(engine.model, req["prompt"],
                                    [dict(seed=it["seed"], images=pil, size=it["out_wh"]) for it, _, pil in good],
                                    steps, scheduler, res, conditioning=conditioning)
                per = (time.time() - ts) / len(good)
                results = [(it, im, per, None) for (it, _, _), im in zip(good, imgs)]
            except Exception as e:
                log(f"batched pass failed ({type(e).__name__}: {e}); retrying these one at a time")
                E.mx.clear_cache()
                good_single = good
            else:
                good_single = []
        else:
            good_single = good
        for it, paths, pil in good_single:
            try:
                img, secs = run_one(it, paths, pil)
                results.append((it, img, secs, None))
            except Exception as e:
                E.mx.clear_cache()
                results.append((it, None, 0, f"{type(e).__name__}: {e}"))
        for it, img, secs, err in results:
            done += 1
            name = Path(it["source"]).name
            if err:
                records[it["idx"]] = dict(source=it["source"], out=it["out"], seed=it["seed"], error=err)
                log(f"[{done}/{N}] {name}: FAILED {err}")
                continue
            pending_saves.append(writer.submit(save, img, it, secs))
            records[it["idx"]] = dict(source=it["source"], references=it["images"][1:], out=it["out"], seed=it["seed"],
                                      size=list(img.size), seconds=round(secs, 2), peak_gb=round(E.peak_gb(), 1))
        elapsed = time.time() - t_gen
        ok_n = sum(1 for r in records.values() if not r.get("error"))
        rate = elapsed / max(1, sum(len(c) for c in chunks[: ci + 1]))
        remaining = sum(len(c) for c in chunks[ci + 1:])
        last = results[-1] if results else None
        if last is not None and not last[3]:
            names = ", ".join(Path(r[0]["source"]).name for r in results if not r[3])
            log(f"[{done}/{N}] {names}: {sum(r[2] for r in results):.1f}s"
                + (f" (batch of {len(results)})" if len(results) > 1 else "")
                + f", peak {E.peak_gb():.1f} GB" + (f", {rate:.1f} s/img, ETA {fmt_s(rate * remaining)}" if N > 1 else ""))
    reader.shutdown()
    for f in pending_saves:
        f.result()
    writer.shutdown()
    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)
    recs = [records[i] for i in sorted(records)]
    failed = [r for r in recs if r.get("error")]
    gen_s = time.time() - t_gen
    ok = len(recs) - len(failed)
    if N > 1:
        log(f"done: {ok}/{N} ok in {fmt_s(gen_s)} ({gen_s / max(1, ok):.1f} s/img)" + (f", {len(failed)} failed:" if failed else ""))
        for r in failed:
            log(f"  FAILED {r['source']}: {r['error']}")
    rj = write_run_json(req, settings, recs, t0, dict(load_s=round(lt, 2), edit_s=round(gen_s, 2), batch_size=B))
    if rj and N > 1:
        log(f"run.json: {rj}")
    return [r["out"] for r in recs if not r.get("error")], time.time() - t0


def serve(idle_min):
    import abimg_engine as E
    eng = E.Engine()
    if SOCK.exists():
        SOCK.unlink()
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old = os.umask(0o177)
    srv.bind(str(SOCK))  # unix-domain socket only: no TCP port is ever opened
    os.umask(old)
    os.chmod(SOCK, 0o600)
    srv.listen(4)
    srv.settimeout(idle_min * 60 if idle_min > 0 else None)
    print(f"abimg daemon pid {os.getpid()} (code {CODE_VERSION}) listening on {SOCK}", flush=True)
    try:
        while True:
            try:
                conn, _ = srv.accept()
            except socket.timeout:
                print("idle timeout, exiting", flush=True); break
            with conn:
                f = conn.makefile("rwb")
                try:
                    req = json.loads(f.readline())
                    if req.get("cmd") == "stop":
                        f.write(b'{"done":true,"msg":"stopping"}\n'); f.flush(); break
                    if req.get("cmd") == "status":
                        f.write((json.dumps({"done": True, "msg": f"running pid {os.getpid()}, loaded={eng.key}", "pid": os.getpid(),
                                            "version": CODE_VERSION}) + "\n").encode()); f.flush(); continue

                    def log(m):
                        print(m, flush=True)
                        f.write((json.dumps({"log": m}) + "\n").encode()); f.flush()
                    outs, tt = run_request(eng, req, log)
                    f.write((json.dumps({"done": True, "outs": outs, "total": tt}) + "\n").encode()); f.flush()
                except Exception as e:  # keep serving
                    try:
                        f.write((json.dumps({"done": True, "error": f"{type(e).__name__}: {e}"}) + "\n").encode()); f.flush()
                    except Exception:
                        pass
    finally:
        srv.close()
        if SOCK.exists():
            SOCK.unlink()


# ------------------------------------------------------------------ client side
def talk(msg):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(str(SOCK))
    f = s.makefile("rwb")
    f.write((json.dumps(msg) + "\n").encode()); f.flush()
    for line in f:
        r = json.loads(line)
        if "log" in r:
            print(r["log"], file=sys.stderr, flush=True)
        if r.get("done"):
            return r
    raise RuntimeError("daemon closed the connection")


def daemon_status(timeout=3.0):
    """{'pid', 'version'} of a running daemon, {'busy': True} if it is alive but serving someone else, or None."""
    if not SOCK.exists():
        return None
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); s.settimeout(timeout); s.connect(str(SOCK))
        f = s.makefile("rwb"); f.write(b'{"cmd":"status"}\n'); f.flush()
        r = json.loads(f.readline()); s.close()
        pid = r.get("pid")
        if pid is None and "pid " in (r.get("msg") or ""):  # daemons from before versioning only say it in msg
            try: pid = int(r["msg"].split("pid ", 1)[1].split(",")[0])
            except ValueError: pass
        return dict(pid=pid, version=r.get("version"), msg=r.get("msg"))
    except socket.timeout:
        return dict(busy=True)
    except (OSError, ValueError):
        return None


def start_daemon(idle=15.0):
    log = HOME / ".abimg-daemon.log"
    subprocess.Popen([sys.executable, "-B", "-E", "-s", __file__, "serve", "--foreground", "--idle", str(idle)], cwd=str(HOME),
                     stdout=open(log, "a"), stderr=subprocess.STDOUT, start_new_session=True, env=os.environ.copy())
    for _ in range(150):
        if daemon_alive():
            return True
        time.sleep(0.1)
    return False


def restart_if_stale(st, say):
    """A daemon started before lib/*.py changed runs old code: stop it and start a fresh one (loads lazily)."""
    if not st or st.get("busy") or st.get("version") == CODE_VERSION:
        return st
    say(f"abimg: daemon pid {st.get('pid')} runs older code ({st.get('version') or 'unversioned'} != {CODE_VERSION}); restarting it")
    try:
        talk({"cmd": "stop"})
    except Exception:
        pass
    for _ in range(100):
        if not daemon_alive():
            break
        time.sleep(0.1)
    else:
        if st.get("pid"):
            try:
                os.kill(int(st["pid"]), 15); time.sleep(1)
            except OSError:
                pass
    if SOCK.exists() and not daemon_alive():
        SOCK.unlink()
    start_daemon()
    return daemon_status()


def stage_inputs(req):
    """The daemon is a separate long-lived process: macOS privacy (TCC) may stop it from reading ~/Desktop,
    ~/Documents, ~/Downloads, iCloud or external drives even when the app/terminal that called us can.
    So the client (which has the caller's access) copies the inputs into ABIMG_HOME/.tmp first."""
    import shutil
    import tempfile
    if not req.get("items") and not req.get("mask"):
        return None
    (HOME / ".tmp").mkdir(exist_ok=True)
    d = Path(tempfile.mkdtemp(prefix="stage-", dir=str(HOME / ".tmp")))
    m, back = {}, {}

    def st(p):
        if p in m:
            return m[p]
        q = d / f"{len(m):04d}_{Path(p).name}"
        try:
            shutil.copy2(p, q)
        except OSError:
            return p  # leave it; the daemon reports why it can't read it
        m[p] = str(q); back[str(q)] = p
        return str(q)
    for it in req["items"]:
        it["images"] = [st(p) for p in it["images"]]
    req["images"] = [st(p) for p in req.get("images") or []]
    if req.get("mask"):
        req["mask"] = st(req["mask"])
    req["path_map"] = back
    return d


def daemon_alive():
    if not SOCK.exists():
        return False
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); s.connect(str(SOCK)); s.close(); return True
    except OSError:
        return False


def main(argv):
    if not PORTABLE and argv == ['--image-worker']:
        return image_worker()
    if PORTABLE and argv == ["--probe-backend"]:
        from portable_engine import probe
        probe()
        return 0
    if PORTABLE and argv[:1] in (["serve"], ["status"], ["stop"]):
        print("The portable CPU engine loads on demand and releases its model after each job.")
        return 1 if argv[0] == "serve" else 0
    if argv[:1] == ["serve"]:
        idle = 15.0
        if "--idle" in argv:
            idle = float(argv[argv.index("--idle") + 1])
        if "--foreground" in argv:
            return serve(idle)
        if daemon_alive():
            st = daemon_status()
            if not st or st.get("busy") or st.get("version") == CODE_VERSION:
                print("daemon already running"); return 0
            restart_if_stale(st, print); print("daemon restarted"); return 0
        log = HOME / ".abimg-daemon.log"
        if start_daemon(idle):
            print(f"daemon started ({SOCK}); log: {log}"); return 0
        print("daemon is starting; see", log); return 0
    if argv[:1] in (["stop"], ["status"]):
        if not daemon_alive():
            print("no daemon running"); return 0
        r = talk({"cmd": argv[0]})
        print(r["msg"] + (f", code {r.get('version') or 'unversioned'}" + ("" if r.get("version") == CODE_VERSION else f" (stale: current {CODE_VERSION})")
                          if argv[0] == "status" else "")); return 0

    return run_images(argv)


def image_worker():
    # Reserve stdout for framed replies. Libraries (including native extensions) may print
    # progress to fd 1; the desktop still receives those diagnostics on stderr.
    with os.fdopen(os.dup(sys.stdout.fileno()), 'w', encoding='utf-8') as replies:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
        import abimg_engine as E
        engine = E.Engine()
        for line in sys.stdin:
            request = json.loads(line)

            def emit(**event):
                print(json.dumps(dict(id=request['id'], **event)), file=replies, flush=True)

            try:
                code = run_images(request['argv'], engine=engine, log=lambda message: emit(log=message))
                emit(done=True, code=code)
            except (Exception, SystemExit) as error:
                emit(error=str(error) or 'Image generation failed.')
                return 1
    return 0


def limit_worker_embeddings(engine, req):
    # MFLUX's text embedding dictionary is otherwise unbounded in a resident desktop
    # process. Keep only this request's prompts; the separate CLI daemon has its own cache.
    if engine.model is not None:
        cache = engine.model.prompt_cache
        for old in tuple(cache):
            if old not in (req['prompt'], req['neg']):
                del cache[old]


def run_images(argv, engine=None, log=None):
    original_argv = argv
    if argv[:1] == ["edit"]:
        rest, imgs = [], []
        for x in argv[1:]:
            p = Path(x).expanduser()
            if not x.startswith("-") and not (rest and rest[-1] in ("-o", "--out", "--mask", "-i", "--image")) and (
                    p.is_dir() or (p.suffix.lower() in IMG_EXT and p.is_file())):
                imgs += ["-i", x]
            else:
                rest.append(x)
        argv = imgs + rest
        if not imgs and "-i" not in argv and "--image" not in argv:
            raise SystemExit("usage: abimg edit IMG|DIR [IMG ...] \"instruction\" [options]")
    fixed = []
    for i, x in enumerate(argv):  # "-u" with no number before the prompt -> scale 1.0
        fixed.append(x)
        if x in ("-u", "--uncensored-lora"):
            nxt = argv[i + 1] if i + 1 < len(argv) else ""
            try:
                float(nxt)
            except ValueError:
                fixed.append("-1")  # auto: mode-dependent default
    a = build_parser().parse_args(fixed)
    req = make_request(a)
    req['argv'] = original_argv
    if engine is not None:
        limit_worker_embeddings(engine, req)
    if req["batch"]:
        srcs = len({it["source"] for it in req["items"]})
        size = f"batch edit of {srcs} image(s)" + (f" + {len(req['items'][0]['images']) - 1} reference(s)" if len(req["items"][0]["images"]) > 1 else "") + f" @~{req['res']}²"
    elif req["items"]:
        size = f"~{req['res']}² edit of {len(req['images'])} image(s)"
    else:
        size = f"{req['width']}x{req['height']}"
    desc = f"{size}, mode {req['mode']}, seed(s) {' '.join(map(str, req['seeds']))}, q={req['quantize'] or 'bf16'}"
    if a.uncensored_lora is not None:
        desc += f", uncensored-lora {a.uncensored_lora}"
    print("abimg: " + desc, file=sys.stderr)
    st = daemon_status() if engine is None and not PORTABLE and not a.no_daemon and daemon_alive() else None
    st = restart_if_stale(st, lambda m: print(m, file=sys.stderr, flush=True))
    if PORTABLE:
        from portable_engine import run
        outs = run(req, HOME, write_run_json, lambda m: print(m, file=sys.stderr, flush=True))
    elif st:
        staged = stage_inputs(req)
        try:
            r = talk(req)
        finally:
            if staged:
                import shutil
                shutil.rmtree(staged, ignore_errors=True)
        if "error" in r:
            print("error:", r["error"], file=sys.stderr); return 1
        outs = r["outs"]
    else:
        import abimg_engine as E
        outs, _ = run_request(engine or E.Engine(), req, log or (lambda m: print(m, file=sys.stderr, flush=True)))
    if req["run_dir"]:
        print(f"abimg: run folder {req['run_dir']}", file=sys.stderr)
    if not outs:  # nothing produced: say why and fail, so callers (and the app) don't treat it as success
        why = ""
        try:
            fails = json.loads((Path(req["run_dir"]) / "run.json").read_text()).get("failures") or [] if req["run_dir"] else []
            if fails:
                why = f"{Path(fails[0].get('source') or fails[0].get('out') or '').name}: {fails[0].get('error')}"
        except Exception:
            pass
        message = "error: no images were produced" + (f" ({why})" if why else "")
        if engine is not None:
            raise RuntimeError(message)
        print(message, file=sys.stderr)
        return 1
    for o in outs:
        print(o)
        if a.open:
            if sys.platform == "win32":
                os.startfile(o)
            else:
                subprocess.run(["open" if sys.platform == "darwin" else "xdg-open", o])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
