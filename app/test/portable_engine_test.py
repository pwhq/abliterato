"""Portable CLI/PNG metadata and native option contract, without weights or a download."""
import json
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))

import abimg_cli as cli
import portable_engine as engine
from PIL import Image


class PortableEngineTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.model = self.home / "models/portable"
        self.out = self.home / "outputs/test"
        self.out.mkdir(parents=True)
        for name in engine.COMPONENTS.values():
            path = self.model / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"weight fixture")
        lora = self.home / "loras" / engine.PRESETS["fast"][1]
        lora.parent.mkdir(parents=True)
        lora.write_bytes(b"adapter fixture")
        self.native = Mock()
        self.native.img_gen_opt_create.return_value = 1
        self.native.image_tensor.return_value = 2
        self.native.pixels.return_value = Image.new("RGB", (64, 32), "blue")
        native = patch.object(engine, "Library", return_value=self.native)
        native.start()
        self.addCleanup(native.stop)
        # The CLI may have been imported by another test before this fixture was discovered.
        for name, value in [("PORTABLE", True), ("HOME", self.home), ("OUTDIR", self.home / "outputs")]:
            setting = patch.object(cli, name, value)
            setting.start()
            self.addCleanup(setting.stop)

    def execute(self, *args):
        return cli.main([*args, "-o", str(self.out) + "/", "--", "fixture prompt"])

    def test_seeded_generation_goes_through_cli_and_writes_real_png_and_manifest(self):
        self.assertEqual(self.execute("--size", "64x32", "--seed", "7", "-n", "2"), 0)
        run = json.loads((self.out / "run.json").read_text())
        self.assertEqual([r["seed"] for r in run["results"]], [7, 8])
        self.assertEqual(run["settings"]["quantize"], "GGUF Q4")
        self.assertEqual(self.native.ctx_create.call_count, 1)
        self.assertEqual(self.native.generate_image.call_count, 2)
        self.assertEqual(self.native.opt_set_floats.call_args.args[1], b"sample.sigmas")
        self.assertEqual(self.native.opt_set_loras.call_args.args[1], b"loras")
        with Image.open(self.out / "seed_7.png") as im:
            self.assertEqual(json.loads(im.info["abimg"])["prompt"], "fixture prompt")

    def test_multi_reference_edit_and_mask_reach_native_options(self):
        paths = []
        for name in ["source", "reference", "mask"]:
            p = self.home / f"{name}.png"
            Image.new("RGB", (64, 32), "white").save(p)
            paths.append(str(p))
        self.assertEqual(self.execute("edit", *paths[:2], "--mask", paths[2], "--strength", ".5", "--hq", "--size", "64x32"), 0)
        self.assertEqual(self.native.opt_set_tensors.call_args.args[1], b"ref_images")
        self.assertEqual(self.native.opt_set_tensors.call_args.args[3], 2)
        self.assertEqual([call.args[1] for call in self.native.opt_set_tensor.call_args_list], [b"init_image", b"mask_image"])
        self.assertEqual(json.loads((self.out / "run.json").read_text())["kind"], "edit")

    def test_missing_weight_is_a_local_error_before_native_loading(self):
        (self.model / engine.COMPONENTS[b"llm_path"]).unlink()
        with self.assertRaisesRegex(FileNotFoundError, "Missing local weight"):
            self.execute("--hq")
        self.native.ctx_create.assert_not_called()
        with self.assertRaises(cli.offline.NetworkBlocked):
            socket.getaddrinfo("offline-probe.invalid", 443)


if __name__ == "__main__":
    unittest.main()
