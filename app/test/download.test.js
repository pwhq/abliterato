// ELECTRON_RUN_AS_NODE=1 electron --test test/ : the setup downloader against a local fake Hugging Face (no network)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { downloadManifest, presentBytes, hostAllowed, BlockedHost, IntegrityError, Aborted } = require('../src/setup/download');
const { makeEntry, startFakeHf, manifestFor } = require('./fake_hf');

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abl-dl-'));
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test('an installed, prepared encoder config counts as complete only for the pinned input and expected patch', async t => {
  const home = tmpHome(); t.after(() => fs.rmSync(home, {recursive:true,force:true}));
  const original = {text_config:{rope_parameters:{rope_theta:1000,mrope_section:[1,2,3]}}};
  const raw = Buffer.from(JSON.stringify(original));
  const file = {entry:{path:'config.json',size:raw.length,oid:crypto.createHash('sha1').update(`blob ${raw.length}\0`).update(raw).digest('hex')},bytes:raw};
  const manifest = manifestFor([file]); manifest.post=[{op:'patch_text_encoder_config',file:'models/test/config.json'}];
  const dest=path.join(home,manifest.post[0].file); fs.mkdirSync(path.dirname(dest),{recursive:true}); fs.writeFileSync(dest+'.orig',raw);
  original.text_config.rope_theta=1000; original.text_config.rope_scaling={mrope_section:[1,2,3],mrope_interleaved:true,rope_type:'default'};
  fs.writeFileSync(dest,JSON.stringify(original));
  assert.equal((await presentBytes(manifest,home)).complete,1);
  assert.equal((await downloadManifest(manifest,home,{forceVerify:true})).skipped,1);
  original.text_config.rope_theta=999; fs.writeFileSync(dest,JSON.stringify(original)); assert.equal((await presentBytes(manifest,home)).complete,0);
});

test('hostAllowed: exact and wildcard patterns', () => {
  const hosts = ['huggingface.co', '*.hf.co'];
  assert.ok(hostAllowed('huggingface.co', hosts));
  assert.ok(hostAllowed('cas-bridge.xethub.hf.co', hosts));
  assert.ok(hostAllowed('hf.co', hosts));
  assert.ok(!hostAllowed('evil.com', hosts));
  assert.ok(!hostAllowed('huggingface.co.evil.com', hosts));
  assert.ok(!hostAllowed('nothf.co', hosts));
});

test('downloads a manifest, verifies hashes, records progress and the verified cache', async () => {
  const files = [makeEntry('a/big.safetensors', 300000), makeEntry('config.json', 900), makeEntry('b/mid.bin', 50000)];
  const hf = await startFakeHf({ files });
  const home = tmpHome();
  try {
    const m = manifestFor(files);
    const prog = [];
    const r = await downloadManifest(m, home, { baseUrl: hf.base, hosts: hf.hosts, onProgress: p => prog.push(p) });
    assert.equal(r.files, 3); assert.equal(r.skipped, 0);
    for (const f of files) assert.deepEqual(fs.readFileSync(path.join(home, 'models/test', f.entry.path)), f.bytes);
    assert.equal(prog.at(-1).doneBytes, m.total_bytes); assert.equal(prog.at(-1).filesDone, 3);
    const verified = JSON.parse(fs.readFileSync(path.join(home, 'models', '.verified.json'), 'utf8'));
    assert.equal(Object.keys(verified).length, 3);
    assert.ok(!fs.existsSync(path.join(home, 'models/test/a/big.safetensors.part')));
    // second run: everything skipped without touching the network
    const before = hf.hits.length;
    const r2 = await downloadManifest(m, home, { baseUrl: hf.base, hosts: hf.hosts });
    assert.equal(r2.skipped, 3); assert.equal(hf.hits.length, before);
    const pb = await presentBytes(m, home); assert.equal(pb.bytes, m.total_bytes); assert.equal(pb.complete, 3);
  } finally { await hf.close(); }
});

test('resumes a .part with a Range request and only transfers the rest', async () => {
  const files = [makeEntry('big.bin', 200000)];
  const hf = await startFakeHf({ files });
  const home = tmpHome();
  try {
    const dest = path.join(home, 'models/test/big.bin');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest + '.part', files[0].bytes.subarray(0, 120000));
    const m = manifestFor(files);
    let transferred = 0;
    await downloadManifest(m, home, { baseUrl: hf.base, hosts: hf.hosts, onProgress: p => { transferred = p.doneBytes; } });
    assert.equal(sha(dest), files[0].entry.sha256);
    const ranged = hf.hits.filter(h => h.range);
    assert.ok(ranged.length >= 1, 'a Range request was made'); assert.equal(ranged[0].range, 'bytes=120000-');
    assert.equal(transferred, 200000);
  } finally { await hf.close(); }
});

test('restarts cleanly when the server ignores Range', async () => {
  const files = [makeEntry('ig.bin', 100000)];
  const hf = await startFakeHf({ files, modes: { 'ig.bin': 'ignore-range' } });
  const home = tmpHome();
  try {
    const dest = path.join(home, 'models/test/ig.bin');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest + '.part', Buffer.alloc(30000, 7)); // garbage prefix the server will not honour
    await downloadManifest(manifestFor(files), home, { baseUrl: hf.base, hosts: hf.hosts });
    assert.equal(sha(dest), files[0].entry.sha256);
  } finally { await hf.close(); }
});

test('retries after a dropped connection and resumes from the bytes it has', async () => {
  const files = [makeEntry('flaky.bin', 160000)];
  const hf = await startFakeHf({ files, modes: { 'flaky.bin': 'flaky' } });
  const home = tmpHome();
  try {
    const logs = [];
    await downloadManifest(manifestFor(files), home, { baseUrl: hf.base, hosts: hf.hosts, onLog: l => logs.push(l) });
    assert.equal(sha(path.join(home, 'models/test/flaky.bin')), files[0].entry.sha256);
    assert.ok(logs.some(l => /retry/.test(l)), 'a retry was logged');
    assert.ok(hf.hits.some(h => h.range && h.url.startsWith('/cdn/')), 'the retry resumed with Range');
  } finally { await hf.close(); }
});

test('a checksum mismatch deletes the .part and fails after its retries', async () => {
  const files = [makeEntry('bad.bin', 20000)];
  const hf = await startFakeHf({ files, modes: { 'bad.bin': 'corrupt' } });
  const home = tmpHome();
  try {
    await assert.rejects(downloadManifest(manifestFor(files), home, { baseUrl: hf.base, hosts: hf.hosts, retries: 0 }), (e) => e instanceof IntegrityError);
    assert.ok(!fs.existsSync(path.join(home, 'models/test/bad.bin.part')));
    assert.ok(!fs.existsSync(path.join(home, 'models/test/bad.bin')));
  } finally { await hf.close(); }
});

test('a redirect to a host outside the allowlist is refused', async () => {
  const files = [makeEntry('evil.bin', 10000)];
  const hf = await startFakeHf({ files, modes: { 'evil.bin': 'evil' } });
  const home = tmpHome();
  try {
    await assert.rejects(downloadManifest(manifestFor(files), home, { baseUrl: hf.base, hosts: hf.hosts }), (e) => e instanceof BlockedHost && /evil\.invalid/.test(e.message));
  } finally { await hf.close(); }
});

test('refuses a base URL whose host is not allowed, before connecting', async () => {
  const files = [makeEntry('x.bin', 1000)];
  await assert.rejects(downloadManifest(manifestFor(files), tmpHome(), { baseUrl: 'https://evil.example', hosts: ['huggingface.co'] }), (e) => e instanceof BlockedHost);
});

test('cancel keeps the partial file and a later run finishes it', async () => {
  const files = [makeEntry('slow.bin', 400000)];
  const hf = await startFakeHf({ files, slowMs: 15 });
  const home = tmpHome();
  try {
    const ctrl = new AbortController();
    const m = manifestFor(files);
    const run = downloadManifest(m, home, { baseUrl: hf.base, hosts: hf.hosts, signal: ctrl.signal, onProgress: p => { if (p.doneBytes > 40000 && !ctrl.signal.aborted) ctrl.abort(); } });
    await assert.rejects(run, (e) => e instanceof Aborted);
    const part = path.join(home, 'models/test/slow.bin.part');
    assert.ok(fs.existsSync(part)); const partial = fs.statSync(part).size; assert.ok(partial > 0 && partial < 400000);
    const pb = await presentBytes(m, home); assert.equal(pb.bytes, partial);
    await downloadManifest(m, home, { baseUrl: hf.base, hosts: hf.hosts });
    assert.equal(sha(path.join(home, 'models/test/slow.bin')), files[0].entry.sha256);
  } finally { await hf.close(); }
});
