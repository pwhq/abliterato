"""abimg engine: Qwen-Image-2.1 (+ Heretic encoder) on mflux, with fast-mode extras.

- extends mflux's Qwen-Image-2.1 LoRA mapping with the non-block layers (img_in, txt_in,
  proj_out, norm_out) that lightx2v Lightning v2-RL also trains;
- registers fixed-sigma schedulers for the distilled LoRAs;
- Engine keeps a model loaded and only reloads when quantization/LoRAs change.
"""
import hashlib
import os
import time

import offline  # noqa: F401  (must precede mflux/huggingface_hub imports)
from pathlib import Path

import mlx.core as mx

from mflux.models.common.lora.mapping.lora_mapping import LoRATarget
from mflux.models.common.schedulers import register_contrib
from mflux.models.common.schedulers.base_scheduler import BaseScheduler
from mflux.models.qwen21.weights import qwen21_lora_mapping as _lm
from mflux.models.qwen21.model.qwen21_transformer.qwen21_transformer_block import Qwen21TransformerBlock

CODE_ROOT = Path(__file__).resolve().parent.parent
HOME = Path(os.environ.get("ABIMG_HOME") or CODE_ROOT).resolve()  # runtime data: models/, loras/ (see abimg_cli.py)
MODEL_DIR = HOME / "models" / "qwen-image-2.1-heretic"
LORAS = HOME / "loras"

# ---------------------------------------------------------------- LoRA mapping patch
_orig_get_mapping = _lm.Qwen21LoRAMapping.get_mapping


def _variants(patterns, ab, ud):
    out = []
    for pat in patterns:
        out.append(pat)
        if f".lora_{ab}.weight" in pat:
            out.append(pat.replace(f".lora_{ab}.weight", f".lora_{ud}.weight"))
            out.append(pat.replace(f".lora_{ab}.weight", f".lora.{ud}.weight"))
    return out


def _alphas(patterns):
    return [pat.replace(".lora_B.weight", ".alpha") for pat in patterns if ".lora_B.weight" in pat]


def _extended_mapping():
    """mflux's mapping + kohya/lightx2v spellings (lora_up/down, lora.up/down, .alpha) + non-block layers."""
    base = list(_orig_get_mapping())
    for path in ("img_in", "proj_out", "norm_out.linear", "txt_in.in_layer", "txt_in.out_layer"):
        base.append(LoRATarget(
            model_path=path,
            possible_up_patterns=[f"{p}.{path}.lora_B.weight" for p in ("transformer", "diffusion_model")],
            possible_down_patterns=[f"{p}.{path}.lora_A.weight" for p in ("transformer", "diffusion_model")],
        ))
    out = []
    for t in base:
        t.possible_alpha_patterns = list(t.possible_alpha_patterns) + (
            [] if "gate_up" in "".join(t.possible_up_patterns) else _alphas(t.possible_up_patterns))
        t.possible_up_patterns = _variants(t.possible_up_patterns, "B", "up")
        t.possible_down_patterns = _variants(t.possible_down_patterns, "A", "down")
        out.append(t)
    return out


_lm.Qwen21LoRAMapping.get_mapping = staticmethod(_extended_mapping)

# Backport the Qwen reference-KV lifetime fix from mflux#1023 to our pinned 0.24.0.
# The caller evaluates x alone. Evaluate its sibling K/V slices in the same pass so
# every block's full intermediate tensors do not survive until denoising step two.
_reference_block = Qwen21TransformerBlock.forward_reference


def _reference_with_evaluated_cache(self, *args, **kwargs):
    x, stored = _reference_block(self, *args, **kwargs)
    if stored is not None:
        mx.eval(x, *stored)
    return x, stored


Qwen21TransformerBlock.forward_reference = _reference_with_evaluated_cache


# ---------------------------------------------------------------- fixed-sigma schedulers
class _FixedSigmas(BaseScheduler):
    NODES: tuple = ()

    def __init__(self, config):
        self.config = config
        n = config.num_inference_steps
        if n != len(self.NODES):
            raise ValueError(f"{type(self).__name__} needs exactly {len(self.NODES)} steps (got {n})")
        self._sigmas = mx.array(list(self.NODES) + [0.0], dtype=mx.float32)
        self._timesteps = mx.arange(n, dtype=mx.float32)

    @property
    def sigmas(self):
        return self._sigmas

    @property
    def timesteps(self):
        return self._timesteps

    def step(self, noise, timestep, latents, **kwargs):
        dt = (self._sigmas[timestep + 1] - self._sigmas[timestep]).astype(latents.dtype)
        return latents + noise.astype(latents.dtype) * dt


class LightningV2RLScheduler(_FixedSigmas):
    # lightx2v/Qwen-Image-2.1-Lightning-v2-RL inference_config.json: pre-shifted, no dynamic shift.
    NODES = (1.0, 0.95418, 0.89508, 0.704534)


register_contrib(LightningV2RLScheduler, "lightning_v2rl")

# ---------------------------------------------------------------- presets
PRESETS = {
    # name: (lora files [(path, scale)], steps, scheduler, guidance)
    "fast": dict(loras=[(LORAS / "lightning-v2rl-4step.safetensors", 1.0)], steps=4, scheduler="lightning_v2rl", guidance=1.0),
    "lightning-v1": dict(loras=[(LORAS / "_lightning_v1/pytorch_lora_weights.safetensors", 1.0)], steps=4, scheduler="linear", guidance=1.0),
    "turbo8": dict(loras=[(LORAS / "turbo-8step.safetensors", 1.0)], steps=8, scheduler="linear", guidance=1.0),
    "hq": dict(loras=[], steps=40, scheduler="linear", guidance=1.0),
}


def set_cache_limit(gb):
    """MLX keeps freed GPU buffers in a cache that by default may grow to the whole working set; on a
    48 GB Mac that pushes a 27 GB edit to a ~36 GB footprint and into swap. Keep it small."""
    try:
        mx.set_cache_limit(int(gb * 1e9))
    except AttributeError:
        mx.metal.set_cache_limit(int(gb * 1e9))


set_cache_limit(float(os.environ.get("ABIMG_MLX_CACHE_GB", "2")))


def peak_gb():
    try:
        return mx.get_peak_memory() / 1e9
    except AttributeError:
        return mx.metal.get_peak_memory() / 1e9


def reset_peak():
    try:
        mx.reset_peak_memory()
    except AttributeError:
        mx.metal.reset_peak_memory()


class Engine:
    def __init__(self):
        self.model = None
        self.key = None

    def load(self, quantize, loras, model_path=None, edit=False):
        key = ("edit" if edit else "t2i", quantize, tuple((str(p), float(s)) for p, s in loras), str(model_path or MODEL_DIR))
        if self.model is not None and key == self.key:
            return 0.0
        from mflux.models.common.config import ModelConfig
        if edit:
            from mflux.models.qwen21.variants.edit.qwen_image_21_edit import QwenImage21Edit as QwenImage21
        else:
            from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21

        mp = Path(model_path or MODEL_DIR).expanduser().resolve()
        if not mp.is_dir():
            raise FileNotFoundError(f"model dir not found: {mp} (abimg only loads local weights; finish Setup in Abliterato or run ./download.sh)")
        for p, _ in loras:
            if not Path(p).is_file():
                raise FileNotFoundError(f"LoRA not found locally: {p}")
        self.model = None
        mx.clear_cache()
        t = time.time()
        self.model = QwenImage21(
            quantize=quantize,
            model_path=str(mp),
            model_config=ModelConfig.qwen_image_21(),
            lora_paths=[str(p) for p, _ in loras] or None,
            lora_scales=[float(s) for _, s in loras] or None,
        )
        self.key = key
        return time.time() - t

    def generate(self, prompt, seed, width, height, steps, scheduler, guidance, negative, out,
                  step_cache_ratio=None):
        t = time.time()
        img = self.model.generate_image(
            seed=seed, prompt=prompt, num_inference_steps=steps, width=width, height=height,
            guidance=guidance, scheduler=scheduler,
            negative_prompt=negative if guidance and guidance > 1 else None,
            step_cache_ratio=step_cache_ratio,
        )
        Path(out).parent.mkdir(parents=True, exist_ok=True)
        img.save(path=str(out))
        return time.time() - t

    def edit(self, prompt, images, seed, steps, scheduler, guidance, negative, out, width=None, height=None,
             resolution=1024, strength=1.0, mask=None):
        import mflux.models.qwen21.variants.edit.qwen_image_21_edit as ed
        if scheduler not in ed.EDIT_SCHEDULERS:
            # the edit loop does its own Euler update over scheduler.sigmas, which is exactly right
            # for a fixed-sigma schedule
            ed.EDIT_SCHEDULERS = tuple(ed.EDIT_SCHEDULERS) + (scheduler,)
        t = time.time()
        img = self.model.generate_image(
            seed=seed, prompt=prompt, num_inference_steps=steps, width=width, height=height,
            guidance=guidance, negative_prompt=negative if guidance and guidance > 1 else None,
            image_paths=[str(i) for i in images], output_resolution=resolution, use_kv_cache=True,
            mask_image=mask, strength=strength, scheduler=scheduler,
        )
        Path(out).parent.mkdir(parents=True, exist_ok=True)
        img.save(path=str(out))
        return time.time() - t


# ---------------------------------------------------------------- batched editing
def memory_info():
    """(recommended GPU working-set bytes, currently active bytes)."""
    try:
        info = mx.device_info()
    except AttributeError:
        info = mx.metal.device_info()
    try:
        active = mx.get_active_memory()
    except AttributeError:
        active = mx.metal.get_active_memory()
    return int(info.get("max_recommended_working_set_size", info.get("memory_size", 0) * 0.75)), int(active)


def prepare_edit_images(paths, resolution):
    """CPU-only: open (EXIF-oriented), RGBA, resize like mflux's edit. Safe to run in a worker thread."""
    from PIL import Image
    from mflux.models.qwen21.latent_creator.qwen_image21_latent_creator import QwenImage21LatentCreator as LC
    from mflux.utils.exif_orientation import open_oriented
    imgs = [open_oriented(str(p)).convert("RGBA") for p in paths]
    return [im.resize(LC.dimensions(resolution, im.width / im.height), Image.Resampling.LANCZOS) for im in imgs]


def _to_pil(decoded):
    from mflux.utils.image_util import ImageUtil
    return ImageUtil.to_pil(decoded)


def _edit_conditioning(model, prompt, images, previous):
    import numpy as np
    from mflux.models.qwen21.latent_creator.qwen_image21_latent_creator import QwenImage21LatentCreator as LC

    # Request-local. Identical filenames, aspect ratios or placeholder tokens alone are
    # insufficient: use the exact resized RGBA pixels and order supplied to the encoder.
    keys = tuple((im.size, hashlib.sha256(im.tobytes()).digest()) for im in images) if previous is not None else ()
    if previous and previous['order'] == keys and previous['prompt'] == prompt:
        return previous['embedding'], previous['slots'], [previous['latents'][key] for key in keys]
    pe, slots = model._encode_prompt(prompt, images)
    old_latents = previous.get('latents', {}) if previous else {}
    latents = []
    for index, im in enumerate(images):
        latent = old_latents.get(keys[index]) if keys else None
        if latent is None:
            pixels = mx.array(np.asarray(im).astype(np.float32) / 127.5 - 1).transpose(2, 0, 1)[None]
            latent = LC.pack_latents(model.vae.encode(pixels)).astype(pe.dtype)
        latents.append(latent)
    if previous is not None:
        previous.clear()
        if pe.nbytes + np.asarray(slots).nbytes + sum(x.nbytes for x in latents) <= 64 * 1024**2:
            previous.update(prompt=prompt, order=keys, embedding=pe, slots=slots, latents=dict(zip(keys, latents)))
    return pe, slots, latents


def edit_batch(model, prompt, items, steps, scheduler, resolution=1024, log=None, conditioning=None):
    """Same math as QwenImage21Edit.generate_image (strength 1, no mask, no CFG), but runs several
    edits through the DiT in ONE forward pass per step (batch dimension = len(items)).

    items: list of dicts {"seed": int, "images": [PIL RGBA already resized], "size": (w, h)}; all items
    must share reference sizes and output size (the caller groups them). Returns list of PIL images.
    """
    import numpy as np
    from mflux.models.common.config.config import Config
    from mflux.models.qwen21.latent_creator.qwen_image21_latent_creator import QwenImage21LatentCreator as LC
    from mflux.models.qwen21.model.qwen21_scheduler import Qwen21TurboScheduler
    from mflux.models.qwen21.model.qwen21_transformer.qwen21_layout import QwenImage21Layout
    from mflux.models.common.vae.vae_util import VAEUtil
    w, h = items[0]["size"]
    config = Config(model_config=model.model_config, num_inference_steps=steps, width=w, height=h, guidance=1.0,
                    scheduler=Qwen21TurboScheduler.for_model(model.model_config, scheduler))
    sig = config.scheduler.sigmas
    embeds, conds, lats, layout = [], [], [], None
    for it in items:
        pe, slots, c = _edit_conditioning(model, prompt, it['images'], conditioning)
        if layout is None:
            shapes = [(1, im.height // 16, im.width // 16) for im in it["images"]] + [(1, h // 16, w // 16)]
            layout = QwenImage21Layout.create(slots, shapes, model.transformer.axes)
            slots0, len0 = np.asarray(slots).tobytes(), pe.shape[1]
        elif pe.shape[1] != len0 or np.asarray(slots).tobytes() != slots0:
            raise ValueError("batch items have different token layouts")
        mx.random.seed(it["seed"])
        lat = LC.pack_latents(mx.random.normal((1, 64, 1, h // 16, w // 16)).astype(pe.dtype))
        mx.eval(pe, *c, lat)
        embeds.append(pe); conds.append(mx.concatenate(c, axis=1)); lats.append(lat)
    pe = mx.concatenate(embeds, axis=0)
    cond = mx.concatenate(conds, axis=0)
    latents = mx.concatenate(lats, axis=0)
    del embeds, conds, lats
    cache = []
    with model.transformer.inference_projections():
        for t in config.time_steps:
            x = mx.concatenate([cond, latents], axis=1)
            timestep = (sig[t: t + 1] * 1000).astype(latents.dtype) / 1000
            noise = model.transformer(x, pe, timestep, layout, cache)
            latents = (latents.astype(mx.float32) + (sig[t + 1] - sig[t]) * noise.astype(mx.float32)).astype(latents.dtype)
            mx.eval(latents)
            if log:
                log(t + 1)
    del cache, cond, pe
    mx.clear_cache()
    outs = []
    for b in range(latents.shape[0]):
        unpacked = LC.unpack_latents(latents[b:b + 1], h, w).astype(mx.float32)
        dec = VAEUtil.decode(model.vae, unpacked, model.tiling_config)
        mx.eval(dec)
        outs.append(_to_pil(dec))
    return outs
