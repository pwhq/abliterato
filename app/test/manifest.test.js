// ELECTRON_RUN_AS_NODE=1 electron --test test/ : lib/models.json stays internally consistent
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path');
const { plan } = require('../src/setup/download');
const { preflight } = require('../src/setup/preflight');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'models.json'), 'utf8'));
const globRe = (g) => new RegExp('^' + g.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');

test('sizes add up and every file is pinned to a commit with a hash', () => {
  let total = 0;
  for (const r of manifest.repos) {
    assert.match(r.revision, /^[0-9a-f]{40}$/, r.repo);
    assert.ok(r.files.length, r.repo);
    for (const f of r.files) {
      assert.ok(Number.isInteger(f.size) && f.size > 0, f.path);
      assert.ok(/^[0-9a-f]{64}$/.test(f.sha256 || '') || /^[0-9a-f]{40}$/.test(f.oid || ''), `${r.repo}/${f.path} has no hash`);
      assert.ok(!f.path.startsWith('/') && !f.path.includes('..'), f.path);
      total += f.size;
    }
  }
  assert.equal(total, manifest.total_bytes);
  assert.ok(total > 30e9 && total < 40e9, 'about 35 GB');
});

test('every listed file matches an include pattern (so download.sh fetches the same set)', () => {
  for (const r of manifest.repos) for (const f of r.files) {
    assert.ok(r.include.some(g => globRe(g).test(f.path)), `${r.repo}: ${f.path} not covered by ${r.include.join(', ')}`);
  }
});

test('post steps refer to files the manifest produces', () => {
  const rels = new Set(plan(manifest, '/h', { includeOptional: true }).map(i => i.rel));
  for (const op of manifest.post) {
    if (op.op === 'patch_text_encoder_config') assert.ok(rels.has(op.file), op.file);
    if (op.op === 'rekey_lora') assert.ok(rels.has(op.src), op.src);
    if (op.op === 'symlink') assert.ok(rels.has(path.posix.join(path.posix.dirname(op.link), op.target)), op.target);
  }
  assert.ok(manifest.hosts.includes('huggingface.co'));
});

test('the required set excludes optional repos and the default plan is what Setup downloads', () => {
  const required = plan(manifest, '/h');
  const all = plan(manifest, '/h', { includeOptional: true });
  assert.ok(all.length > required.length);
  assert.ok(required.every(i => i.url.startsWith('https://huggingface.co/')));
  const lora = required.find(i => /uncensored|chatrlabs/.test(i.rel));
  assert.ok(lora, 'the uncensored LoRA ships with the default set');
});

test('preflight blocks the wrong hardware and warns on low memory', () => {
  const ok = preflight({ home: '/', needBytes: 0, platform: 'darwin', arch: 'arm64', release: '23.0.0', totalmem: 48 * 2 ** 30, rosetta: false });
  assert.ok(ok.ok); assert.equal(ok.warnings.length, 0);
  const intel = preflight({ home: '/', needBytes: 0, platform: 'darwin', arch: 'x64', release: '23.0.0', totalmem: 64 * 2 ** 30, rosetta: false });
  assert.ok(!intel.ok); assert.match(intel.blockers[0], /requires Apple silicon/);
  for (const platform of ['linux', 'win32']) {
    const checks = { home: '/', needBytes: 0, platform, release: platform === 'linux' ? '6.8' : '10.0', totalmem: 32 * 2 ** 30, rosetta: false };
    assert.ok(preflight({ ...checks, arch: 'x64' }).ok);
    assert.ok(!preflight({ ...checks, arch: 'ia32' }).ok);
  }
  const old = preflight({ home: '/', needBytes: 0, platform: 'darwin', arch: 'arm64', release: '22.6.0', totalmem: 48 * 2 ** 30, rosetta: false });
  assert.ok(!old.ok); assert.match(old.blockers[0], /macOS 14/);
  const low = preflight({ home: '/', needBytes: 0, platform: 'darwin', arch: 'arm64', release: '24.0.0', totalmem: 24 * 2 ** 30, rosetta: false });
  assert.ok(low.ok); assert.match(low.warnings[0], /32 GB/);
  const tiny = preflight({ home: '/', needBytes: 0, platform: 'darwin', arch: 'arm64', release: '24.0.0', totalmem: 8 * 2 ** 30, rosetta: false });
  assert.ok(!tiny.ok);
  const full = preflight({ home: '/', needBytes: 10 ** 18, platform: 'darwin', arch: 'arm64', release: '24.0.0', totalmem: 48 * 2 ** 30, rosetta: false });
  assert.ok(!full.ok); assert.match(full.blockers[0], /free space/);
});

test('the portable manifest pins the Q4 image model, abliterated encoder, vision projector and VAE', () => {
  const portable = require('../../lib/models-portable.json');
  assert.equal(portable.minimum_memory_gb, 16);
  const files = plan(portable, '/home');
  assert.equal(files.reduce((total, it) => total + it.entry.size, 0), portable.total_bytes);
  assert.ok(files.every(it => /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\//.test(it.url)));
  assert.ok(files.every(it => it.entry.sha256?.length === 64 || it.entry.oid?.length === 40));
  for (const pattern of [/qwen_image_2\.1-Q4_K\.gguf$/, /heretic-Q4_K_M\.gguf$/, /mmproj-.*heretic-f16\.gguf$/, /vae_bf16\.safetensors$/]) assert.ok(files.some(it => pattern.test(it.rel)));
});
