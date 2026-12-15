'use strict';
// First-run setup state machine: installs the Python runtime from the vendored uv + CPython + wheelhouse (offline),
// downloads the models from the manifest, runs the post steps, and records everything in HOME/runtime.json.
//
// runtime.json (atomic writes): { schema, app, home, runtime: ready|partial, python, uv, lock_sha,
//   models: ready|downloaded, models_manifest_sha, post_done, updated_at }
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { downloadManifest, presentBytes, Aborted } = require('./download');
const { preflight, GB } = require('./preflight');
const { engineEnv } = require('./paths');

const RUNTIME_BYTES = 1.7 * GB; // python + venv on disk
const HEADROOM_BYTES = 6 * GB; // .part files, uv cache, breathing room

function sha256(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
async function sha256Stream(p) {
  const h = crypto.createHash('sha256');
  await new Promise((res, rej) => { const s = fs.createReadStream(p); s.on('data', c => h.update(c)); s.on('end', res); s.on('error', rej); });
  return h.digest('hex');
}

class Runtime {
  constructor(P, { emit = () => {}, log = () => {}, appVersion = '0', env = process.env } = {}) {
    this.P = P; this.emit = emit; this.log = log; this.appVersion = appVersion; this.env = env;
    this.ctrl = null; this.phases = new Set(); this.children = new Set(); this.probeOk = null;
  }

  // ---- state file
  readState() { try { return JSON.parse(fs.readFileSync(this.P.STATE, 'utf8')); } catch { return {}; } }
  writeState(patch) {
    const s = { schema: 1, ...this.readState(), ...patch, app: this.appVersion, home: this.P.HOME, cli: this.P.CLI, lib: this.P.LIB, backend: this.P.portable ? 'portable' : 'mlx', updated_at: new Date().toISOString() };
    fs.mkdirSync(this.P.HOME, { recursive: true });
    const tmp = this.P.STATE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(s, null, 1) + '\n'); fs.renameSync(tmp, this.P.STATE);
    return s;
  }
  manifest() { return JSON.parse(fs.readFileSync(this.P.MANIFEST, 'utf8')); }
  lockSha() { try { return sha256(this.P.LOCK); } catch { return null; } }
  manifestSha() { try { return sha256(this.P.MANIFEST); } catch { return null; } }
  runtimeMeta() { try { return JSON.parse(fs.readFileSync(this.P.RUNTIME_META, 'utf8')); } catch { return null; } }
  get online() { return this.env.ABIMG_SETUP_ONLINE === '1'; }

  // ---- probes
  probePython(py = this.P.PY, timeoutMs = 30000) {
    return new Promise((resolve) => {
      let out = '';
      const c = spawn(py, ['-I', '-B', '-c', 'import mlx.core, mflux, huggingface_hub; print("ok")'], { env: engineEnv(this.P), cwd: this.P.packaged ? this.P.CODE_ROOT : this.P.HOME });
      const t = setTimeout(() => { c.kill('SIGKILL'); resolve(false); }, timeoutMs);
      c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d);
      c.on('error', () => { clearTimeout(t); resolve(false); });
      c.on('close', (code) => { clearTimeout(t); if (code !== 0) this.log('runtime probe failed', out.trim().slice(-400)); resolve(code === 0 && /ok/.test(out)); });
    });
  }

  /** Did the post steps already run (symlinks, re-keyed LoRA, patched config)? Used to adopt a pre-existing install. */
  postOutputsExist(manifest) {
    try {
      for (const op of manifest.post || []) {
        if (op.op === 'symlink' && !fs.existsSync(path.join(this.P.HOME, op.link))) return false;
        if (op.op === 'rekey_lora' && !fs.existsSync(path.join(this.P.HOME, op.dst))) return false;
        if (op.op === 'patch_text_encoder_config') { const c = JSON.parse(fs.readFileSync(path.join(this.P.HOME, op.file), 'utf8')); if (!c.text_config?.rope_theta) return false; }
      }
      return true;
    } catch { return false; }
  }

  async status({ probe = true } = {}) {
    const P = this.P, st = this.readState();
    const lock = this.lockSha(), man = this.manifestSha();
    const reasons = [];
    let runtime = 'missing';
    if (P.portable) {
      runtime = fs.existsSync(P.CLI) ? 'ready' : 'missing';
      if (runtime === 'missing') reasons.push('The bundled CPU engine is missing. Reinstall the app.');
      else if (P.packaged && st.models === 'ready' && st.cli !== P.CLI) this.writeState({ runtime: 'ready' });
    } else if (P.packaged) {
      // A previous version may have left a quarantined Python or stale venv in HOME. All packaged launches
      // use the signed bundle, including after moving the app or choosing another model storage folder.
      if (!fs.existsSync(P.PY)) runtime = 'missing';
      else {
        if (probe && this.probeOk == null) this.probeOk = await this.probePython();
        runtime = this.probeOk === false ? 'broken' : 'ready';
        if (this.probeOk && (st.runtime !== 'ready' || st.cli !== P.CLI || st.lock_sha !== lock || st.home !== P.HOME)) {
          this.writeState({ runtime: 'ready', lock_sha: lock });
        }
      }
      if (runtime !== 'ready') reasons.push('The bundled picture engine cannot start. Reinstall Abliterato.');
    } else if (fs.existsSync(P.PY)) {
      if (st.home && st.home !== P.HOME) { runtime = 'broken'; reasons.push('The engine was installed at another location and cannot be moved. Reinstall it.'); }
      else if (!st.runtime && probe) { // a runtime that predates runtime.json (the dev checkout): adopt it if it works
        if (this.probeOk == null) this.probeOk = await this.probePython();
        if (this.probeOk) { this.writeState({ runtime: 'ready', lock_sha: lock, adopted: true }); runtime = 'ready'; }
        else { runtime = 'broken'; reasons.push('The installed engine does not start. Reinstall it.'); }
      }
      else if (st.runtime !== 'ready') { runtime = 'partial'; }
      else if (lock && st.lock_sha !== lock) { runtime = 'stale'; reasons.push('This version of Abliterato ships updated engine packages.'); }
      else if (probe) {
        if (this.probeOk == null) this.probeOk = await this.probePython();
        runtime = this.probeOk ? 'ready' : 'broken';
        if (!this.probeOk) reasons.push('The installed engine no longer starts. Reinstall it.');
      } else runtime = 'ready';
    } else if (fs.existsSync(P.VENV)) { runtime = 'broken'; reasons.push('The engine installation is incomplete. Reinstall it.'); }
    let manifest = null, present = { bytes: 0, total: 0, complete: 0, files: 0 };
    try { manifest = this.manifest(); present = await presentBytes(manifest, P.HOME); } catch (e) { reasons.push('The model manifest is missing: ' + e.message); }
    let models = 'missing';
    if (manifest) {
      const stNow = this.readState();
      if (!this.ctrl && !P.portable && !stNow.models && present.complete === present.files && present.files > 0 && this.postOutputsExist(manifest)) { // adopt a complete pre-existing download only outside an active install
        this.writeState({ models: 'ready', post_done: true, models_manifest_sha: man, adopted: true }); models = 'ready';
      }
      else if (stNow.models === 'ready' && stNow.post_done && stNow.models_manifest_sha === man && present.complete === present.files) models = 'ready';
      else if (stNow.models === 'ready' && stNow.models_manifest_sha !== man) models = 'stale';
      else if (present.bytes > 0) models = 'partial';
    }
    const needBytes = (runtime === 'ready' || P.portable || P.packaged ? 0 : RUNTIME_BYTES) + Math.max(0, present.total - present.bytes) + (models === 'ready' ? 0 : HEADROOM_BYTES);
    const pf = preflight({home: P.HOME, needBytes, minimumMemoryGB: manifest?.minimum_memory_gb});
    return {
      ready: runtime === 'ready' && models === 'ready', runtime, models, reasons, present, needBytes, preflight: pf,
      bundledRuntime: P.packaged ? fs.existsSync(P.portable ? P.CLI : P.PY) : !!this.runtimeMeta() && !!P.PY_TAR && fs.existsSync(P.UV_SRC) && fs.existsSync(P.WHEELS), online: this.online,
      home: P.HOME, totalBytes: manifest?.total_bytes || 0, repos: manifest ? manifest.repos.filter(r => !r.optional).map(r => ({ repo: r.repo, license: r.license, bytes: r.files.reduce((a, f) => a + f.size, 0) })) : [],
      hosts: manifest?.hosts || [], active: [...this.phases], state: { runtime: st.runtime || null, models: st.models || null, python: st.python || null, app: st.app || null },
    };
  }

  // ---- running steps
  say(phase, line) { this.log(`setup ${phase}:`, line); this.emit({ type: 'setup', phase, status: 'log', line }); }
  exec(phase, cmd, args, { env, cwd, signal } = {}) {
    return new Promise((resolve, reject) => {
      const c = spawn(cmd, args, { env: env || engineEnv(this.P), cwd: cwd || this.P.HOME });
      this.children.add(c);
      let tail = '', last = [];
      const onData = (d) => { tail += d.toString(); const parts = tail.split(/[\r\n]/); tail = parts.pop(); for (const l of parts) if (l.trim()) { last.push(l.trim()); if (last.length > 30) last.shift(); this.say(phase, l.trim()); } };
      c.stdout.on('data', onData); c.stderr.on('data', onData);
      const onAbort = () => c.kill('SIGTERM');
      signal?.addEventListener('abort', onAbort, { once: true });
      c.on('error', (e) => { this.children.delete(c); reject(e); });
      c.on('close', (code, sig) => {
        this.children.delete(c); signal?.removeEventListener('abort', onAbort);
        if (tail.trim()) { last.push(tail.trim()); this.say(phase, tail.trim()); }
        if (signal?.aborted) return reject(new Aborted());
        if (code === 0) return resolve(last);
        reject(new Error(`${path.basename(cmd)} ${args[0] || ''} failed (${code ?? sig}): ${last.slice(-3).join(' | ')}`));
      });
    });
  }

  cancel() { if (this.ctrl) this.ctrl.abort(); for (const c of this.children) { try { c.kill('SIGTERM'); } catch {} } }

  async phase(name, fn) {
    if (this.phases.has(name)) throw new Error(`${name} is already running`);
    this.phases.add(name); this.emit({ type: 'setup', phase: name, status: 'start' });
    try {
      const r = await fn(this.ctrl.signal, (line) => this.say(name, line));
      this.emit({ type: 'setup', phase: name, status: 'done' }); return r;
    } catch (e) {
      const cancelled = e instanceof Aborted || this.ctrl.signal.aborted;
      this.log(`setup ${name} ${cancelled ? 'cancelled' : 'error'}`, String(e && e.stack || e));
      this.emit({ type: 'setup', phase: name, status: cancelled ? 'cancelled' : 'error', message: cancelled ? 'Cancelled.' : (e.message || String(e)) });
      throw e;
    } finally { this.phases.delete(name); }
  }

  uvEnv(offline) {
    return engineEnv(this.P, { UV_CACHE_DIR: path.join(this.P.HOME, '.uv-cache'), UV_NO_CONFIG: '1', UV_PYTHON_DOWNLOADS: offline ? 'never' : 'automatic',
      ...(offline ? { UV_OFFLINE: '1' } : {}), HOME: process.env.HOME });
  }

  async installRuntime(signal, say) {
    if (this.P.portable || this.P.packaged) throw new Error('The engine is part of the application. Reinstall the package for this platform.');
    const P = this.P, meta = this.runtimeMeta(), offline = !this.online;
    if (offline && !(meta && fs.existsSync(P.UV_SRC) && P.PY_TAR && fs.existsSync(P.WHEELS))) {
      throw new Error('This build does not include the engine installer. Reinstall Abliterato from abliterato.com.');
    }
    fs.mkdirSync(path.join(P.HOME, 'bin'), { recursive: true });
    say('Preparing the installer…');
    // Copy uv byte-by-byte (a plain copy carries no quarantine attribute), then verify it.
    const uvSrc = fs.existsSync(P.UV_SRC) ? P.UV_SRC : null;
    if (uvSrc) {
      await new Promise((res, rej) => { const r = fs.createReadStream(uvSrc), w = fs.createWriteStream(P.UV + '.tmp'); r.on('error', rej); w.on('error', rej); w.on('finish', res); r.pipe(w); });
      fs.chmodSync(P.UV + '.tmp', 0o755); fs.renameSync(P.UV + '.tmp', P.UV);
      if (meta?.uv?.sha256) { const got = await sha256Stream(P.UV); if (got !== meta.uv.sha256) throw new Error('The bundled installer failed its checksum.'); }
    } else if (!fs.existsSync(P.UV)) throw new Error('uv is not available (set ABIMG_UV or run bun run --cwd app fetch:uv).');
    if (signal.aborted) throw new Aborted();
    let pyArg;
    if (P.PY_TAR) {
      say('Unpacking Python…');
      if (meta?.python?.sha256) { const got = await sha256Stream(P.PY_TAR); if (got !== meta.python.sha256) throw new Error('The bundled Python failed its checksum.'); }
      const tmp = P.PYTHON_DIR + '.tmp'; await fsp.rm(tmp, { recursive: true, force: true }); await fsp.mkdir(tmp, { recursive: true });
      await this.exec('runtime', '/usr/bin/tar', ['-xzf', P.PY_TAR, '-C', tmp], { signal });
      await fsp.rm(P.PYTHON_DIR, { recursive: true, force: true }); await fsp.rename(path.join(tmp, 'python'), P.PYTHON_DIR); await fsp.rm(tmp, { recursive: true, force: true });
      pyArg = path.join(P.PYTHON_DIR, 'bin', 'python3.13');
    } else pyArg = '3.13';
    const venvTmp = P.VENV + '.tmp';
    await fsp.rm(venvTmp, { recursive: true, force: true });
    say('Creating the environment…');
    await this.exec('runtime', P.UV, ['venv', '--python', pyArg, '--no-config', venvTmp], { env: this.uvEnv(offline), signal });
    say('Installing engine packages…');
    const syncArgs = ['pip', 'sync', '--python', path.join(venvTmp, 'bin', 'python'), ...(offline ? ['--offline', '--no-index', '--find-links', P.WHEELS] : []), P.LOCK];
    await this.exec('runtime', P.UV, syncArgs, { env: this.uvEnv(offline), signal });
    say('Checking the engine…');
    if (!(await this.probePython(path.join(venvTmp, 'bin', 'python')))) throw new Error('The engine installed but does not start. See the log for details.');
    await fsp.rm(P.VENV, { recursive: true, force: true }); await fsp.rename(venvTmp, P.VENV);
    this.probeOk = true;
    this.writeState({ runtime: 'ready', python: meta?.python?.version || null, uv: meta?.uv?.version || null, lock_sha: this.lockSha() });
    say('Engine installed.');
  }

  async downloadModels(signal, say, { verify = false } = {}) {
    const manifest = this.manifest();
    const r = await downloadManifest(manifest, this.P.HOME, {
      signal, hosts: manifest.hosts, baseUrl: this.env.ABIMG_HF_BASE || undefined, forceVerify: verify, onLog: say,
      onProgress: (p) => this.emit({ type: 'setup', phase: 'models', status: 'progress', ...p }),
    });
    this.writeState({ models: 'downloaded', models_manifest_sha: this.manifestSha(), post_done: false });
    say(`Model files ready (${r.skipped} of ${r.files} were already on disk).`);
  }

  async post(signal, say) {
    say('Preparing the model…');
    if (this.P.portable) {
      await this.exec('post', this.P.CLI, ['--probe-backend'], { signal, env: engineEnv(this.P) });
      this.writeState({models: 'ready', post_done: true, models_manifest_sha: this.manifestSha(), cli: this.P.CLI, lib: this.P.LIB, backend: 'portable'});
      return;
    }
    // -E -s (not -I): isolated mode would drop the script's own directory, where lib/offline.py lives
    const out = await this.exec('post', this.P.PY, ['-B', '-E', '-s', this.P.POST, '--home', this.P.HOME, '--manifest', this.P.MANIFEST], { signal });
    if (!out.some(l => l.includes('POST_DONE'))) throw new Error('Model preparation did not finish.');
    this.writeState({ models: 'ready', post_done: true, models_manifest_sha: this.manifestSha() });
  }

  /** The one entry point the UI calls: installs whatever is missing, concurrently where possible. */
  async setupAll({ verify = false } = {}) {
    if (this.ctrl) throw new Error('Setup is already running.');
    this.ctrl = new AbortController();
    try {
      const st = await this.status({ probe: true });
      if (!st.preflight.ok) throw new Error(st.preflight.blockers.join(' '));
      if (this.P.packaged && st.runtime !== 'ready') throw new Error(st.reasons.join(' '));
      if (this.P.portable) {
        if (st.runtime !== 'ready') throw new Error(st.reasons.join(' ') || 'Portable engine is not installed.');
        await this.exec('runtime', this.P.CLI, ['--probe-backend'], {signal: this.ctrl.signal, env: engineEnv(this.P)});
      }
      const jobs = [];
      if (st.runtime !== 'ready') jobs.push(this.phase('runtime', (s, say) => this.installRuntime(s, say)));
      if (st.models !== 'ready' || verify) jobs.push(this.phase('models', (s, say) => this.downloadModels(s, say, { verify })));
      const results = await Promise.allSettled(jobs);
      const failed = results.find(r => r.status === 'rejected');
      if (failed) throw failed.reason;
      if (st.models !== 'ready' || verify) await this.phase('post', (s, say) => this.post(s, say));
      const fin = await this.status({ probe: false });
      this.emit({ type: 'setup', phase: 'all', status: fin.ready ? 'done' : 'error', message: fin.ready ? null : fin.reasons.join(' ') || 'Setup did not finish.' });
      return fin;
    } catch (e) {
      if (!(e instanceof Aborted) && !this.ctrl.signal.aborted) this.emit({ type: 'setup', phase: 'all', status: 'error', message: e.message || String(e) });
      else this.emit({ type: 'setup', phase: 'all', status: 'cancelled', message: 'Setup paused. Downloads resume where they stopped.' });
      throw e;
    } finally { this.ctrl = null; }
  }
}

module.exports = { Runtime, RUNTIME_BYTES, HEADROOM_BYTES };
