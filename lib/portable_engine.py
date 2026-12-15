"""Local CPU inference using the pinned stable-diffusion.cpp C API (no CLI, RPC or HTTP server)."""
import offline  # Must precede backend and image imports.

import ctypes as C
import json
import math
import os
import sys
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

from PIL import Image, ImageOps
from PIL.PngImagePlugin import PngInfo


class Lora(C.Structure):
    _fields_ = [("high_noise", C.c_bool), ("multiplier", C.c_float), ("path", C.c_char_p)]


class Library:
    """Bind the opaque-handle API. All options copy their inputs or retain their tensors."""
    def __init__(self):
        name = {"win32": "stable-diffusion.dll", "linux": "libstable-diffusion.so"}[sys.platform]
        bundled = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent)) / name
        development_library = None if getattr(sys, "frozen", False) else os.environ.get("ABIMG_SD_LIBRARY")
        lib = C.CDLL(str(Path(development_library or bundled).resolve()))
        ptr, size, string, i64 = C.c_void_p, C.c_size_t, C.c_char_p, C.c_int64
        def bind(name, result, *args):
            fn = getattr(lib, "sd_" + name)
            fn.argtypes, fn.restype = args, result
            setattr(self, name, fn)
        bind("get_last_error", string)
        bind("ctx_opt_create", ptr)
        bind("img_gen_opt_create", ptr)
        bind("opt_free", None, ptr)
        bind("opt_set_string", C.c_int, ptr, string, string)
        bind("opt_set_int", C.c_int, ptr, string, i64)
        bind("opt_set_float", C.c_int, ptr, string, C.c_double)
        bind("opt_set_floats", C.c_int, ptr, string, C.POINTER(C.c_float), size)
        bind("opt_set_loras", C.c_int, ptr, string, C.POINTER(Lora), size)
        bind("opt_set_tensor", C.c_int, ptr, string, ptr)
        bind("opt_set_tensors", C.c_int, ptr, string, C.POINTER(ptr), size)
        bind("ctx_create", C.c_int, ptr, C.POINTER(ptr))
        bind("ctx_free", None, ptr)
        bind("tensor_create", ptr, C.c_int, size, C.POINTER(i64), ptr, size)
        bind("tensor_free", None, ptr)
        bind("tensor_rank", size, ptr)
        bind("tensor_type", C.c_int, ptr)
        bind("tensor_dim", i64, ptr, size)
        bind("tensor_byte_size", size, ptr)
        bind("tensor_data", ptr, ptr)
        bind("generate_image", C.c_int, ptr, ptr, C.POINTER(ptr))
        bind("result_get_image", ptr, ptr, size)
        bind("result_free", None, ptr)

    def check(self, status):
        if status:
            raise RuntimeError((self.get_last_error() or b"native inference failed").decode("utf-8", "replace"))

    def image_tensor(self, stack, image):
        data = image.tobytes()
        shape = (C.c_int64 * 3)(len(image.getbands()), image.width, image.height)
        tensor = self.tensor_create(1, 3, shape, data, len(data))  # U8, contiguous channels first
        if not tensor:
            raise ValueError("Could not create an image tensor")
        stack.callback(self.tensor_free, tensor)
        return tensor

    def pixels(self, tensor):
        if not tensor or self.tensor_type(tensor) != 1 or self.tensor_rank(tensor) != 3:
            raise ValueError("Engine did not return a U8 image")
        channels, width, height = (self.tensor_dim(tensor, i) for i in range(3))
        length = self.tensor_byte_size(tensor)
        mode = {1: "L", 3: "RGB", 4: "RGBA"}.get(channels)
        if not mode or width < 1 or height < 1 or length != width * height * channels:
            raise ValueError("Invalid native image dimensions")
        return Image.frombytes(mode, (width, height), C.string_at(self.tensor_data(tensor), length))


def probe():
    """Exercise the shipped library, its ABI and Pillow without needing weights or networking."""
    lib = Library()
    with ExitStack() as stack:
        sample = Image.new("RGB", (2, 3), (18, 52, 86))
        tensor = lib.image_tensor(stack, sample)
        if lib.pixels(tensor).tobytes() != sample.tobytes():
            raise RuntimeError("Native image ABI probe failed")
    print("ABLITERATO_PORTABLE_OK")


COMPONENTS = {
    b"diffusion_model_path": "qwen_image_2.1-Q4_K.gguf",
    b"llm_path": "qwen3vl_8b_heretic-Q4_K_M.gguf",
    b"llm_vision_path": "mmproj-qwen3vl_8b_heretic-f16.gguf",
    b"vae_path": "vae/qwen_image_2.1_vae_bf16.safetensors",
}
PRESETS = {
    "fast": (4, "_lightning_v2rl/qwen_image_21_lightning_v2_rl_4steps_lora_rank64.safetensors", [1, .95418, .89508, .704534, 0]),
    "turbo8": (8, "_comfy/loras/p_q_image_2.1_8_steps_v0.1_comfyui_bf16.safetensors", [1, .978453, .95418, .926626, .89508, .845148, .704534, .414568, 0]),
    "hq": (40, None, []),
}


def dimensions(res, ratio):
    return tuple(max(32, round(n / 32) * 32) for n in (res * math.sqrt(ratio), res / math.sqrt(ratio)))


def read_image(path, mode):
    with Image.open(path) as im:
        return ImageOps.exif_transpose(im).convert(mode)


def render(lib, ctx, req, item, settings, sigmas, loras):
    with ExitStack() as stack:
        opt = lib.img_gen_opt_create()
        if not opt:
            raise MemoryError("Could not allocate generation options")
        stack.callback(lib.opt_free, opt)
        refs = [read_image(p, "RGBA") for p in item.get("images", [])]
        width, height = req["width"], req["height"]
        if refs and not req["explicit_size"]:
            width, height = dimensions(req["res"], refs[0].width / refs[0].height)
        if width < 32 or height < 32 or width % 32 or height % 32:
            raise ValueError("Qwen-Image-2.1 needs dimensions divisible by 32")
        for key, value in [(b"width", width), (b"height", height), (b"seed", item["seed"]), (b"sample.steps", settings["steps"])]:
            lib.check(lib.opt_set_int(opt, key, value))
        lib.check(lib.opt_set_string(opt, b"sample.method", b"euler"))
        lib.check(lib.opt_set_string(opt, b"prompt", req["prompt"].encode()))
        lib.check(lib.opt_set_string(opt, b"negative_prompt", req["neg"].encode()))
        lib.check(lib.opt_set_float(opt, b"sample.guidance.txt_cfg", settings["guidance"]))
        if sigmas:
            lib.check(lib.opt_set_floats(opt, b"sample.sigmas", (C.c_float * len(sigmas))(*sigmas), len(sigmas)))
        if loras:
            values = (Lora * len(loras))(*(Lora(False, scale, str(p).encode()) for p, scale in loras))
            lib.check(lib.opt_set_loras(opt, b"loras", values, len(values)))
        if refs:
            tensors = [lib.image_tensor(stack, im.resize(dimensions(req["res"], im.width / im.height), Image.Resampling.LANCZOS)) for im in refs]
            lib.check(lib.opt_set_tensors(opt, b"ref_images", (C.c_void_p * len(tensors))(*tensors), len(tensors)))
            if req["mask"] or req["strength"] < 1:
                source = refs[0].convert("RGB").resize((width, height), Image.Resampling.LANCZOS)
                lib.check(lib.opt_set_tensor(opt, b"init_image", lib.image_tensor(stack, source)))
                lib.check(lib.opt_set_float(opt, b"strength", req["strength"]))
                if req["mask"]:
                    mask = read_image(req["mask"], "L").resize((width, height), Image.Resampling.NEAREST)
                    lib.check(lib.opt_set_tensor(opt, b"mask_image", lib.image_tensor(stack, mask)))
        result = C.c_void_p()
        lib.check(lib.generate_image(ctx, opt, C.byref(result)))
        stack.callback(lib.result_free, result)
        return lib.pixels(lib.result_get_image(result, 0))


def run(req, home, write_run_json, log):
    if req["quantize"] != 4 or req.get("cache_ratio") is not None:
        raise ValueError("The CPU backend uses the installed Q4 GGUF weights; MLX quantization and step caching are unavailable")
    model = Path(req["model"] or home / "models/portable")
    steps, adapter, sigmas = PRESETS[req["mode"]]
    loras = [(home / "loras" / adapter, 1.)] if adapter else []
    loras.extend((Path(p), scale) for p, scale in req["loras"])
    if req["steps"] and not sigmas:
        steps = req["steps"]
    for p in [*(model / name for name in COMPONENTS.values()), *(p for p, _ in loras)]:
        if not p.is_file():
            raise FileNotFoundError(f"Missing local weight: {p}. Finish Setup in Abliterato.")
    settings = dict(mode=req["mode"], backend="stable-diffusion.cpp", model=str(model), quantize="GGUF Q4",
                    width=req["width"], height=req["height"], res=req["res"], steps=steps, guidance=req["guidance"] if req["guidance"] is not None else (6. if adapter is None else 1.),
                    loras=[[str(p), scale] for p, scale in loras], strength=req["strength"], mask=req["mask"])
    start = time.monotonic()
    records, outputs = [], []
    lib = Library()
    with ExitStack() as stack:
        params = lib.ctx_opt_create()
        if not params:
            raise MemoryError("Could not allocate model options")
        stack.callback(lib.opt_free, params)
        for key, filename in COMPONENTS.items():
            lib.check(lib.opt_set_string(params, key, str(model / filename).encode()))
        ctx = C.c_void_p()
        lib.check(lib.ctx_create(params, C.byref(ctx)))
        stack.callback(lib.ctx_free, ctx)
        items = req["items"] or [dict(seed=s, out=o) for s, o in zip(req["seeds"], req["outs"])]
        for index, item in enumerate(items, 1):
            t = time.monotonic()
            output = Path(item["out"])
            tmp = None
            record = {"seed": item["seed"], "out": str(output), "source": item.get("source"), "references": item.get("images", [])[1:]}
            try:
                image = render(lib, ctx, req, item, settings, sigmas, loras)
                output.parent.mkdir(parents=True, exist_ok=True)
                meta = PngInfo()
                meta.add_text("abimg", json.dumps({**settings, "prompt": req["prompt"], "seed": item["seed"], "images": item.get("images", [])}))
                with tempfile.NamedTemporaryFile(dir=output.parent, prefix=".abimg-", suffix=".part", delete=False) as pending:
                    tmp = Path(pending.name)
                    image.save(pending, format="PNG", pnginfo=meta)
                os.replace(tmp, output)
                record.update(size=list(image.size), seconds=round(time.monotonic() - t, 2))
                outputs.append(str(output))
                log(f"[{index}/{len(items)}] seed {item['seed']}: {record['seconds']}s -> {output}")
            except (OSError, ValueError, RuntimeError) as error:
                record["error"] = str(error)
                log(f"[{index}/{len(items)}] FAILED: {error}")
            finally:
                if tmp is not None:
                    tmp.unlink(missing_ok=True)
            records.append(record)
    write_run_json(req, settings, records, time.time() - (time.monotonic()-start))
    return outputs
