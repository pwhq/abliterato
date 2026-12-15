import sys, time, subprocess, json
sys.path.insert(0, "lib")
import abimg_engine as E
import mlx.core as mx
import numpy as np
from PIL import Image
P = "add round tortoiseshell glasses, keep everything else unchanged"
RES = int(sys.argv[1]) if len(sys.argv) > 1 else 1024
SIZES = [int(x) for x in sys.argv[2].split(",")] if len(sys.argv) > 2 else [1, 2, 4]
def swap():
    return subprocess.run(["sysctl", "-n", "vm.swapusage"], capture_output=True, text=True).stdout.strip()
eng = E.Engine()
pre = E.PRESETS["fast"]
t = time.time(); eng.load(8, pre["loras"], edit=True); print(f"load {time.time()-t:.1f}s", flush=True)
import mflux.models.qwen21.variants.edit.qwen_image_21_edit as ed
ed.EDIT_SCHEDULERS = tuple(ed.EDIT_SCHEDULERS) + ("lightning_v2rl",)
m = eng.model
srcs = [f"bench/batch-src/cafe-{c}.png" for c in "abcdefgh"]
prep = {s: E.prepare_edit_images([s], RES) for s in srcs}
from mflux.models.qwen21.latent_creator.qwen_image21_latent_creator import QwenImage21LatentCreator as LC
def item(s, seed):
    ims = prep[s]
    return dict(seed=seed, images=ims, size=LC.dimensions(RES, ims[0].width / ims[0].height))
# equivalence check vs stock
if RES == 1024 and 1 in SIZES:
    E.reset_peak(); t = time.time()
    ref = m.generate_image(seed=7, prompt=P, num_inference_steps=4, guidance=1.0, image_paths=[srcs[0]], output_resolution=RES, scheduler="lightning_v2rl")
    ts = time.time() - t
    ref.image.save("bench/batch-stock.png")
    t = time.time(); mine = E.edit_batch(m, P, [item(srcs[0], 7)], 4, "lightning_v2rl", RES)[0]; tm = time.time() - t
    mine.save("bench/batch-mine.png")
    a = np.asarray(ref.image.convert("RGB")).astype(int); b = np.asarray(mine.convert("RGB")).astype(int)
    print(f"stock {ts:.1f}s  mine {tm:.1f}s  maxdiff {np.abs(a-b).max()} meandiff {np.abs(a-b).mean():.3f}", flush=True)
N = 4
for B in SIZES:
    print("swap before", swap(), flush=True)
    E.reset_peak(); t = time.time(); steps_t = []
    outs = []
    for i in range(0, N, B):
        chunk = [item(srcs[j], 100 + j) for j in range(i, min(N, i + B))]
        tc = time.time()
        outs += E.edit_batch(m, P, chunk, 4, "lightning_v2rl", RES, log=lambda k: steps_t.append(time.time()))
        print(f"  chunk {i//B}: {time.time()-tc:.1f}s", flush=True)
    tt = time.time() - t
    for j, o in enumerate(outs):
        o.save(f"bench/batch-B{B}-{RES}-{j}.png")
    print(f"B={B} res={RES}: {tt:.1f}s for {N} -> {tt/N:.1f} s/img, peak {E.peak_gb():.1f} GB; swap after {swap()}", flush=True)
    mx.clear_cache()
