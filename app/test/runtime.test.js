// ELECTRON_RUN_AS_NODE=1 electron --test test/ : the first-run state machine with a fake uv, a fake Python and a fake Hugging Face
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Runtime } = require('../src/setup/runtime');
const { resolvePaths } = require('../src/setup/paths');
const { makeEntry, startFakeHf, manifestFor } = require('./fake_hf');

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

// A fake "app": CODE_ROOT with lib/, RUNTIME_SRC with uv + a CPython tarball + wheels, HOME empty.
function fixture(t, { files, hf }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-rt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const code = path.join(root, 'code'), vendor = path.join(root, 'vendor'), home = path.join(root, 'home');
  fs.mkdirSync(path.join(code, 'lib'), { recursive: true }); fs.mkdirSync(path.join(vendor, 'wheels'), { recursive: true });
  fs.writeFileSync(path.join(code, 'abimg'), '#!/bin/bash\necho fake abimg\n', { mode: 0o755 });
  fs.writeFileSync(path.join(code, 'lib', 'requirements.lock'), 'mflux==0.24.0\n');
  fs.writeFileSync(path.join(code, 'lib', 'models_post.py'), '# fake\n');
  fs.writeFileSync(path.join(code, 'lib', 'models.json'), JSON.stringify({...manifestFor(files, { hosts: hf.hosts }), minimum_memory_gb: 1}));
  // fake python: answers the import probe, and the post step
  const pyTree = path.join(root, 'pytree', 'python', 'bin'); fs.mkdirSync(pyTree, { recursive: true });
  fs.writeFileSync(path.join(pyTree, 'python3.13'), '#!/bin/bash\ncase "$*" in *models_post*) echo "post: ok"; echo POST_DONE;; *) echo ok;; esac\n', { mode: 0o755 });
  const tar = path.join(vendor, 'cpython-3.13.0+0-aarch64-apple-darwin-install_only_stripped.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', tar, '-C', path.join(root, 'pytree'), 'python']);
  // fake uv: venv copies the given --python into <dir>/bin/python; pip sync succeeds
  fs.writeFileSync(path.join(vendor, 'uv'), `#!/bin/bash
if [ "$1" = venv ]; then py=""; for ((i=1;i<=$#;i++)); do if [ "\${!i}" = --python ]; then j=$((i+1)); py="\${!j}"; fi; done; dir="\${@: -1}"; mkdir -p "$dir/bin"; cp "$py" "$dir/bin/python"; chmod +x "$dir/bin/python"; echo "Creating virtual environment at: $dir"; exit 0; fi
if [ "$1" = pip ]; then echo "Resolved 1 package"; echo " + mflux==0.24.0"; exit 0; fi
echo "fake uv: unknown command $1" >&2; exit 1
`, { mode: 0o755 });
  fs.writeFileSync(path.join(vendor, 'runtime.json'), JSON.stringify({ uv: { version: 'fake', sha256: sha(path.join(vendor, 'uv')) }, python: { version: '3.13.0', sha256: sha(tar) }, wheels: { count: 0 } }));
  const P = resolvePaths({ packaged: false, resourcesPath: root, appDataDir: root, env: { ABIMG_HOME: home, ABIMG_MODELS_MANIFEST: path.join(code, 'lib', 'models.json') }, appDir: root });
  // Exercise the development installer against the local vendor fixture.
  Object.assign(P, { portable: false, CODE_ROOT: code, LIB: path.join(code, 'lib'), CLI: path.join(code, 'abimg'), LOCK: path.join(code, 'lib', 'requirements.lock'), POST: path.join(code, 'lib', 'models_post.py'),
    RUNTIME_SRC: vendor, UV_SRC: path.join(vendor, 'uv'), WHEELS: path.join(vendor, 'wheels'), RUNTIME_META: path.join(vendor, 'runtime.json'), PY_TAR: tar });
  return { root, code, vendor, home, P };
}

test('status on an empty HOME: nothing installed, bundled runtime present', async (t) => {
  const files = [makeEntry('m.bin', 5000)];
  const hf = await startFakeHf({ files });
  try {
    const f = fixture(t, { files, hf });
    const rt = new Runtime(f.P, { env: { ABIMG_HF_BASE: hf.base } });
    const st = await rt.status();
    assert.equal(st.ready, false); assert.equal(st.runtime, 'missing'); assert.equal(st.models, 'missing');
    assert.equal(st.bundledRuntime, true); assert.equal(st.present.bytes, 0); assert.equal(st.totalBytes, 5000);
    assert.ok(st.needBytes > 5000);
  } finally { await hf.close(); }
});

test('a packaged Mac uses its own Python on a fresh home and after an interrupted legacy install', async (t) => {
  const files = [makeEntry('m.bin', 5000)];
  const hf = await startFakeHf({ files });
  t.after(() => hf.close());
  const { P, home, root } = fixture(t, { files, hf });
  Object.assign(P, { packaged: true, PY: path.join(root, 'pytree/python/bin/python3.13') });
  const rt = new Runtime(P, { env: { ABIMG_HF_BASE: hf.base } });
  assert.equal((await rt.status()).runtime, 'ready'); // HOME did not exist when the probe started
  rt.writeState({ runtime: 'partial', models: 'downloaded', post_done: false, cli: '/old/path' });
  fs.mkdirSync(path.join(home, '.venv/bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.venv/bin/python'), 'must never be executed');
  const retry = new Runtime(P, { env: { ABIMG_HF_BASE: hf.base } });
  assert.equal((await retry.setupAll()).ready, true);
  assert.equal(retry.readState().cli, P.CLI);
  assert.equal(fs.existsSync(P.UV), false);
  fs.renameSync(P.PY, P.PY + '.missing');
  await assert.rejects(retry.setupAll(), /bundled picture engine/);
});

test('setupAll installs the runtime, downloads the models, runs post, and records runtime.json', async (t) => {
  const files = [makeEntry('weights.safetensors', 120000), makeEntry('config.json', 500)];
  const hf = await startFakeHf({ files });
  try {
    const f = fixture(t, { files, hf });
    const events = [];
    const rt = new Runtime(f.P, { env: { ABIMG_HF_BASE: hf.base }, emit: e => events.push(e), appVersion: '9.9.9' });
    const st = await rt.setupAll();
    assert.equal(st.ready, true); assert.equal(st.runtime, 'ready'); assert.equal(st.models, 'ready');
    const phases = events.filter(e => e.status === 'start' || e.status === 'done').map(e => `${e.phase}:${e.status}`);
    assert.ok(phases.includes('runtime:start') && phases.includes('runtime:done'));
    assert.ok(phases.includes('models:start') && phases.includes('models:done'));
    assert.ok(phases.includes('post:start') && phases.includes('post:done'));
    assert.equal(phases.at(-1), 'all:done');
    assert.ok(events.some(e => e.phase === 'models' && e.status === 'progress' && e.doneBytes === 120500));
    const state = JSON.parse(fs.readFileSync(path.join(f.home, 'runtime.json'), 'utf8'));
    assert.equal(state.runtime, 'ready'); assert.equal(state.models, 'ready'); assert.equal(state.post_done, true);
    assert.equal(state.lock_sha, sha(f.P.LOCK)); assert.equal(state.models_manifest_sha, sha(f.P.MANIFEST));
    assert.equal(state.home, f.home); assert.equal(state.app, '9.9.9'); assert.equal(state.python, '3.13.0');
    assert.ok(fs.existsSync(path.join(f.home, '.venv', 'bin', 'python')));
    assert.ok(fs.existsSync(path.join(f.home, 'bin', 'uv')));
    assert.ok(fs.existsSync(path.join(f.home, 'python', 'bin', 'python3.13')));
    assert.deepEqual(fs.readFileSync(path.join(f.home, 'models', 'test', 'weights.safetensors')), files[0].bytes);
    // a fresh Runtime (new launch) sees it as ready without redoing anything
    const rt2 = new Runtime(f.P, { env: { ABIMG_HF_BASE: hf.base } });
    const again = await rt2.status(); assert.equal(again.ready, true);
  } finally { await hf.close(); }
});

test('a moved runtime or a changed lock is reported, not silently used', async (t) => {
  const files = [makeEntry('m.bin', 3000)];
  const hf = await startFakeHf({ files });
  try {
    const f = fixture(t, { files, hf });
    const rt = new Runtime(f.P, { env: { ABIMG_HF_BASE: hf.base } });
    await rt.setupAll();
    const stateFile = path.join(f.home, 'runtime.json');
    fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFile, 'utf8')), home: '/somewhere/else' }));
    let st = await new Runtime(f.P, { env: {} }).status();
    assert.equal(st.runtime, 'broken'); assert.match(st.reasons.join(' '), /cannot be moved/);
    rt.writeState({ home: f.home });
    fs.appendFileSync(f.P.LOCK, 'numpy==2.0.0\n');
    st = await new Runtime(f.P, { env: {} }).status();
    assert.equal(st.runtime, 'stale'); assert.equal(st.models, 'ready');
    // and a changed manifest marks the models stale
    fs.writeFileSync(f.P.MANIFEST, JSON.stringify(manifestFor([...files, makeEntry('extra.bin', 100)], { hosts: hf.hosts })));
    st = await new Runtime(f.P, { env: {} }).status();
    assert.equal(st.models, 'stale');
  } finally { await hf.close(); }
});

test('cancelling pauses the download; the next run resumes and finishes', async (t) => {
  const files = [makeEntry('slow.bin', 300000)];
  const hf = await startFakeHf({ files, slowMs: 12 });
  try {
    const f = fixture(t, { files, hf });
    const events = [];
    let cancelled = false;
    const rt = new Runtime(f.P, { env: { ABIMG_HF_BASE: hf.base }, emit: e => { events.push(e); if (!cancelled && e.phase === 'models' && e.status === 'progress' && e.doneBytes > 30000) { cancelled = true; rt.cancel(); } } });
    await assert.rejects(rt.setupAll());
    assert.ok(events.some(e => e.phase === 'all' && e.status === 'cancelled'));
    assert.ok(fs.existsSync(path.join(f.home, 'models', 'test', 'slow.bin.part')));
    const st = await rt.status(); assert.equal(st.models, 'partial'); assert.ok(st.present.bytes > 0);
    const fin = await rt.setupAll(); assert.equal(fin.ready, true);
  } finally { await hf.close(); }
});

test('refuses to start when the preflight finds a blocker', async (t) => {
  const files = [makeEntry('m.bin', 3000)];
  const hf = await startFakeHf({ files });
  try {
    const f = fixture(t, { files, hf });
    const rt = new Runtime(f.P, { env: { ABIMG_HF_BASE: hf.base } });
    const real = rt.status.bind(rt);
    rt.status = async (o) => { const s = await real(o); s.preflight = { ok: false, blockers: ['Not enough free space: test'], warnings: [] }; return s; };
    await assert.rejects(rt.setupAll(), /Not enough free space/);
    assert.ok(!fs.existsSync(path.join(f.home, '.venv')));
  } finally { await hf.close(); }
});
