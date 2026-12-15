"""CLI planning, run metadata, offline behavior and model preparation without loading inference weights."""
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from types import ModuleType
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'lib'))
import abimg_cli as cli
from abchat import Chat
import models_post


class EngineContracts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()

    def test_recursive_batch_disambiguates_names_seeds_and_references(self):
        pictures = self.home / 'pictures'
        for sub in ('a', 'b', '.hidden'):
            (pictures / sub).mkdir(parents=True)
            (pictures / sub / 'same.png').touch()
        reference = self.home / 'reference.png'
        reference.touch()
        args = cli.build_parser().parse_args(['-i', str(pictures), '-r', '-i', str(reference), '-n', '2', '-S', '7', '-o', str(self.home) + '/', '--', 'Edit the sky'])
        req = cli.make_request(args)
        self.assertEqual(req['seeds'], [7, 8])
        self.assertEqual([Path(p).name for p in req['outs']], ['same_edit_seed_7.png','same_edit_seed_8.png','same-2_edit_seed_7.png','same-2_edit_seed_8.png'])
        self.assertTrue(all(item['images'] == [item['source'], str(reference)] for item in req['items']))
        self.assertEqual({Path(item['source']).parent.name for item in req['items']}, {'a','b'})

    def test_too_many_reference_files_fails_before_creating_a_run(self):
        args = []
        for i in range(11):
            file = self.home / f'{i}.png'
            file.touch()
            args.extend(['-i', str(file)])
        out = self.home / 'out'
        with self.assertRaisesRegex(SystemExit, '10 reference'):
            cli.make_request(cli.build_parser().parse_args([*args,'-o',str(out) + '/', '--','test']))
        self.assertFalse(out.exists())

    def test_run_directory_collisions_do_not_replace_prior_data(self):
        first = cli.new_run_dir(self.home)
        (first / 'run.json').write_text('existing')
        self.assertNotEqual(first, cli.new_run_dir(self.home))
        self.assertEqual((first / 'run.json').read_text(), 'existing')

    def test_preparing_an_upgraded_encoder_is_idempotent_and_preserves_original(self):
        config = self.home / 'config.json'
        op = {'file':config.name}
        for theta in (1000, 2000):
            raw = json.dumps({'text_config':{'rope_parameters':{'rope_theta':theta,'mrope_section':[1,2,3]}}})
            config.write_text(raw)
            self.assertEqual(models_post.patch_text_encoder_config(self.home,op), 'patched')
            self.assertEqual(json.loads(config.read_text())['text_config']['rope_theta'], theta)
            self.assertEqual(models_post.patch_text_encoder_config(self.home,op), 'already patched')
            self.assertEqual((self.home / 'config.json.orig').read_text(), raw)

    def test_rekey_retry_publishes_the_mlx_filename_atomically(self):
        source, dest = self.home / 'source.safetensors', self.home / 'turbo.safetensors'
        source.write_bytes(b'source')
        legacy = self.home / 'turbo.safetensors.part.safetensors'
        legacy.write_bytes(b'old partial output')
        op = {'src': source.name, 'dst': dest.name}
        mlx = ModuleType('mlx')
        mlx.core = Mock()
        mlx.core.load.return_value = {'layer': 1}

        def save(filename, tensors):
            # Match MLX's path behavior without requiring MLX on non-Mac test runners.
            out = Path(filename if filename.endswith('.safetensors') else filename + '.safetensors')
            self.assertFalse(dest.exists())
            self.assertEqual(tensors, {'transformer.layer': 1})
            out.write_bytes(b'converted')
            if mlx.core.save_safetensors.call_count == 1:
                raise OSError('interrupted save')

        mlx.core.save_safetensors.side_effect = save
        with patch.dict(sys.modules, {'mlx': mlx, 'mlx.core': mlx.core}):
            with self.assertRaisesRegex(OSError, 'interrupted save'):
                models_post.rekey_lora(self.home, op)
            self.assertEqual(set(self.home.iterdir()), {source, legacy})
            self.assertEqual(models_post.rekey_lora(self.home, op), 'written')
            self.assertEqual(dest.read_bytes(), b'converted')
            self.assertEqual(set(self.home.iterdir()), {source, dest})
            self.assertEqual(models_post.rekey_lora(self.home, op), 'exists')
            self.assertEqual(mlx.core.save_safetensors.call_count, 2)

    def test_chat_reuse_matches_tokens_and_never_reuses_another_threads_state(self):
        chat = Chat.__new__(Chat)
        chat.model = Mock()
        chat.thread, chat.tokens, chat.cache = 'a', [1, 2, 3, 4], Mock()
        self.assertEqual(chat.reuse('a', [1, 2, 5]), 2)
        chat.cache.crop.assert_called_once_with(-2)
        self.assertEqual(chat.reuse('a', [1, 2]), 1)  # logits need the final prompt token
        self.assertEqual(chat.reuse('b', [1, 2, 3, 4]), 0)
        self.assertIsNone(chat.cache)
        self.assertIsNone(chat.model.model.rope_deltas)

    def test_private_image_requests_use_the_owned_engine_and_store_the_real_arguments(self):
        engine = Mock()
        engine.model.prompt_cache = {'Blue cup': 1, 'Old request': 2}
        backend = ModuleType('abimg_engine')
        def generate(value, request, log):
            self.assertIs(value, engine)
            self.assertEqual(request['argv'], argv)
            self.assertEqual(request['width'], 768)
            return request['outs'], 0.1
        with patch.dict(sys.modules, {'abimg_engine': backend}), patch.object(cli, 'PORTABLE', False), \
             patch.object(cli, 'daemon_alive', side_effect=AssertionError('contacted shared daemon')), \
             patch.object(cli, 'run_request', side_effect=generate):
            for seed in (1, 2):
                argv = ['--size', '768x768', '-S', str(seed), '-o', str(self.home) + '/', '--', 'Blue cup']
                self.assertEqual(cli.run_images(argv, engine=engine), 0)
                self.assertEqual(engine.model.prompt_cache, {'Blue cup': 1})

    def test_inference_imports_install_offline_flags_and_refuse_internet_sockets(self):
        for key in ('HF_HUB_OFFLINE','TRANSFORMERS_OFFLINE','HF_HUB_DISABLE_TELEMETRY'):
            self.assertEqual(os.environ[key], '1')
        with socket.socket() as sock, self.assertRaises(cli.offline.NetworkBlocked):
            sock.connect_ex(('127.0.0.1', 1))
        with self.assertRaises(cli.offline.NetworkBlocked):
            socket.getaddrinfo('fixture.invalid', 443)


if __name__ == '__main__':
    unittest.main()
