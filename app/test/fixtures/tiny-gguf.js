'use strict';
// A synthetic one-layer transformer, not downloaded or trained. Its residual stream selects OK
// after any ordinary token, then EOS after OK. Exercises the actual packaged parser and decoder.
function tinyChatModel() {
  const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const u64 = (n) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    return b;
  };
  const f32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeFloatLE(n);
    return b;
  };
  const str = (s) => {
    const b = Buffer.from(s);
    return Buffer.concat([u64(b.length), b]);
  };
  const aligned = (n) => Math.ceil(n / 32) * 32;
  const metadata = [];
  const field = (key, type, bytes) => metadata.push(Buffer.concat([str(key), u32(type), bytes]));
  const array = (key, type, values) => field(key, 9, Buffer.concat([u32(type), u64(values.length), ...values]));

  field('general.architecture', 8, str('llama'));
  field('general.name', 8, str('Abliterato test fixture'));
  const width = 16;
  for (const [key, value] of Object.entries({
    context_length: 8192,
    embedding_length: width,
    block_count: 1,
    feed_forward_length: 32,
    'attention.head_count': 1,
    'attention.head_count_kv': 1,
    'rope.dimension_count': width
  })) {
    field('llama.' + key, 4, u32(value));
  }
  field('llama.attention.layer_norm_rms_epsilon', 6, f32(0.00001));
  field('tokenizer.ggml.model', 8, str('llama'));
  field('tokenizer.chat_template', 8, str('chatml'));
  const tokens = [
    '<unk>',
    '<s>',
    '</s>',
    'OK',
    '▁',
    ...Array.from({ length: 256 }, (_, i) => `<0x${i.toString(16).toUpperCase().padStart(2, '0')}>`)
  ];
  array('tokenizer.ggml.tokens', 8, tokens.map(str));
  array(
    'tokenizer.ggml.scores',
    6,
    tokens.map(() => f32(0))
  );
  array(
    'tokenizer.ggml.token_type',
    5,
    tokens.map((_, i) => u32([2, 3, 3, 1, 1][i] ?? 6))
  );
  field('tokenizer.ggml.bos_token_id', 4, u32(1));
  field('tokenizer.ggml.eos_token_id', 4, u32(2));

  const descriptors = [],
    chunks = [];
  let offset = 0;
  function tensor(name, dimensions, fill) {
    const length = dimensions.reduce((a, b) => a * b, 1);
    const bytes = Buffer.alloc(aligned(length * 4));
    if (fill) for (let i = 0; i < length; i++) bytes.writeFloatLE(fill(i), 4 * i);
    descriptors.push(Buffer.concat([str(name), u32(dimensions.length), ...dimensions.map(u64), u32(0), u64(offset)]));
    chunks.push(bytes);
    offset += bytes.length;
  }
  tensor('token_embd.weight', [width, tokens.length], (i) =>
    Number(i % width === (Math.floor(i / width) === 3 ? 1 : 0))
  );
  tensor('output.weight', [width, tokens.length], (i) => Number(i === 3 * width || i === 2 * width + 1));
  for (const name of ['output_norm', 'blk.0.attn_norm', 'blk.0.ffn_norm']) tensor(name + '.weight', [width], () => 1);
  for (const name of ['attn_q', 'attn_k', 'attn_v', 'attn_output']) tensor(`blk.0.${name}.weight`, [width, width]);
  for (const name of ['ffn_gate', 'ffn_up']) tensor(`blk.0.${name}.weight`, [width, 32]);
  tensor('blk.0.ffn_down.weight', [32, width]);
  const header = Buffer.concat([
    Buffer.from('GGUF'),
    u32(3),
    u64(descriptors.length),
    u64(metadata.length),
    ...metadata,
    ...descriptors
  ]);
  return Buffer.concat([header, Buffer.alloc(aligned(header.length) - header.length), ...chunks]);
}

module.exports = { tinyChatModel };
