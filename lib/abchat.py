"""Offline Qwen3-VL chat with the full text and vision weights installed by Setup."""
import offline  # Install the socket guard before importing model libraries.

import json
import os
from pathlib import Path
import sys
import time


class Chat:
    def __init__(self):
        import torch
        from transformers import (
            AutoTokenizer,
            Qwen3VLForConditionalGeneration,
        )

        self.root = Path(os.environ['ABIMG_HOME']) / 'models/qwen-image-2.1-heretic'
        self.device = 'mps' if torch.backends.mps.is_available() else 'cpu'
        self.tokenizer = AutoTokenizer.from_pretrained(self.root / 'processor', local_files_only=True, trust_remote_code=False)
        self.processor = None
        self.model = Qwen3VLForConditionalGeneration.from_pretrained(
            self.root / 'text_encoder', local_files_only=True, trust_remote_code=False,
            use_safetensors=True, dtype=torch.bfloat16, attn_implementation='eager').to(self.device)
        self.sdpa = self.device == 'mps' and os.environ.get('ABIMG_CHAT_ATTENTION') != 'eager'
        if self.sdpa:
            try:
                self.model.set_attn_implementation({'text_config': 'sdpa', 'vision_config': 'eager'})
            except (ValueError, NotImplementedError):
                self.model.set_attn_implementation('eager')
                self.sdpa = False
        self.clear_history()

    def clear_history(self):
        self.cache = None
        self.tokens = []
        self.thread = None
        self.model.model.rope_deltas = None

    def prepare(self, messages):
        from PIL import Image, ImageOps
        from transformers import AutoImageProcessor

        rows, images = [], []
        for row in messages:
            content = row['content']
            if row.get('images'):
                parts = []
                for filename in row['images']:
                    with Image.open(filename) as original:
                        image = ImageOps.exif_transpose(original).convert('RGB')
                        image.thumbnail((768, 768))
                        images.append(image)
                    parts.append({'type': 'image'})
                content = [*parts, {'type': 'text', 'text': content}]
            rows.append({'role': row['role'], 'content': content})
        text = self.tokenizer.apply_chat_template(rows, tokenize=False, add_generation_prompt=True)
        vision = {}
        if images:
            if self.processor is None:
                self.processor = AutoImageProcessor.from_pretrained(self.root / 'processor', backend='pil', local_files_only=True, trust_remote_code=False)
            vision = self.processor(images=images, return_tensors='pt')
            parts = text.split('<|image_pad|>')
            if len(parts) != len(images) + 1:
                raise ValueError('Unexpected image placeholder in this conversation.')
            text = parts[0]
            for grid, suffix in zip(vision['image_grid_thw'], parts[1:]):
                text += '<|image_pad|>' * (int(grid.prod()) // self.processor.merge_size**2) + suffix
        inputs = self.tokenizer(text, return_tensors='pt')
        inputs.update(vision)
        if images:
            inputs['mm_token_type_ids'] = (inputs['input_ids'] == self.tokenizer.convert_tokens_to_ids('<|image_pad|>')).long()
        return text, inputs

    def reuse(self, thread, tokens):
        # Comparing rendered IDs also catches edited attachments, tools, grants and windowed history.
        shared = 0
        if thread and thread == self.thread and self.cache is not None:
            limit = min(len(tokens) - 1, len(self.tokens))  # keep a real token for next-token logits
            while shared < limit and tokens[shared] == self.tokens[shared]:
                shared += 1
        if shared:
            self.cache.crop(shared - len(self.tokens))  # Transformers 5.22 takes a negative removal count
            self.tokens = self.tokens[:shared]
        else:
            self.clear_history()
        return shared

    def generate(self, request, emit, started):
        import torch
        from transformers import DynamicCache, TextStreamer

        class Stream(TextStreamer):
            first_token = None

            def put(self, value):
                if not self.next_tokens_are_prompt and self.first_token is None:
                    self.first_token = time.monotonic()
                super().put(value)

            def on_finalized_text(self, text, stream_end=False):
                if text:
                    emit(text=text)

        text, inputs = self.prepare(request['messages'])
        count = inputs['input_ids'].shape[1]
        if request.get('countOnly'):
            return dict(prompt=count)
        if request.get('compactAt', 0) > 0 and count >= request['compactAt']:
            return dict(compact=True, prompt=count)
        if count > 14848:
            raise ValueError('This conversation is too long for one turn. Shorten the request or start a new chat.')
        # The same image placeholders can represent different pixels. Never reuse multimodal KV.
        thread = request.get('thread') if 'pixel_values' not in inputs else None
        tokens = inputs['input_ids'][0].tolist()
        shared = self.reuse(thread, tokens)
        inputs = inputs.to(self.device)
        if shared:
            # All four Qwen position axes coincide for text. The generation helper slices the
            # full positions and IDs together, keeping the full attention mask for cached suffixes.
            inputs['position_ids'] = torch.arange(len(tokens), device=self.device).view(1, 1, -1).expand(4, 1, -1)
        emit(phase='reading')
        if text.rstrip().endswith('<think>'):
            emit(text='<think>')
        with torch.inference_mode():
            while True:
                streamer = Stream(self.tokenizer, skip_prompt=True, skip_special_tokens=True)
                cache = self.cache if shared else DynamicCache(config=self.model.config.get_text_config())
                try:
                    result = self.model.generate(**inputs, max_new_tokens=1536, do_sample=False, streamer=streamer,
                                                 past_key_values=cache, return_dict_in_generate=True)
                    break
                except (NotImplementedError, RuntimeError) as error:
                    unsupported = any(s in str(error).lower() for s in ('attention', 'sdpa', 'not implemented'))
                    if not self.sdpa or not unsupported or streamer.first_token is not None:
                        raise
                # The installed MPS backend may not implement a mask/shape on an older macOS.
                # Retry only before the first sampled token, from a fresh cache.
                self.model.set_attn_implementation('eager')
                self.sdpa = False
                self.clear_history()
                inputs.pop('position_ids', None)
                shared = 0
                del cache
            if thread and cache.get_seq_length() <= result.sequences.shape[1]:
                self.thread = thread
                self.tokens = result.sequences[0, :cache.get_seq_length()].tolist()
                self.cache = cache
            else:
                self.clear_history()
        return dict(prompt=len(tokens), cached=shared, tokens=result.sequences.shape[1] - len(tokens),
                    first_ms=round(1000 * ((streamer.first_token or time.monotonic()) - started), 2))


def main():
    worker = sys.argv[1:] == ['--worker']
    chat = None
    for line in sys.stdin if worker else [sys.stdin.read()]:
        request = json.loads(line)

        def emit(**event):
            if worker:
                print(json.dumps({'id': request['id'], **event}), flush=True)
            elif 'phase' in event:
                print('abliterato:' + event['phase'], file=sys.stderr, flush=True)
            elif 'text' in event:
                print(event['text'], end='', flush=True)

        started = time.monotonic()
        try:
            if chat is None:
                emit(phase='loading')
                chat = Chat()
            emit(done=True, **chat.generate(request, emit, started))
        except Exception as error:
            if worker:
                emit(error=f'Chat could not finish: {error}')
            raise


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        sys.exit(f'Chat could not finish: {error}')
