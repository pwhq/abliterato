'use strict';
// Abliterato: a thin, offline desktop UI over the abimg CLI / unix-socket daemon.
// Privacy model: no network at runtime. Every http(s)/ws request is cancelled, DNS is mapped to nothing,
// Chromium background services are off, and the renderer is sandboxed behind a preload bridge.
// The one exception is the first-run Setup, which downloads the model files over Node's own https stack from an
// allowlist of Hugging Face hosts (src/setup/download.js); the engine itself (lib/offline.py) stays fully offline.
const { app, BrowserWindow, protocol, session, shell, nativeImage, dialog, nativeTheme, Tray, Menu, Notification, powerSaveBlocker } = require('electron');
const { handle } = require('./ipc');
const { codeVersion } = require('./setup/code-version');
const path = require('node:path');
const fs = require('node:fs');
const { openSource: openGallerySource } = require('./workspace/gallery');
const fsp = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { trayLocation } = require('./platform');
const { resolvePaths, engineEnv } = require('./setup/paths');
const { Runtime } = require('./setup/runtime');
const { Onboarding } = require('./setup/onboarding');
const { readUsage } = require('./usage');
const { createNotifications, openNotificationSettings, sampleNames } = require('./notifications');
const { parseImageStep, imageLogLines } = require('./image-progress');
const { registerWorkspace } = require('./workspace/desktop');
const { catalog, installedModels, installChat, complete } = require('./workspace/models');
const { InferenceWorker } = require('./workspace/inference');

// ---- Chromium: no background networking of any kind
for (const sw of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability',
  'disable-breakpad', 'disable-sync', 'no-pings', 'disable-quic', 'no-default-browser-check', 'disable-client-side-phishing-detection']) {
  app.commandLine.appendSwitch(sw);
}
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND'); // no DNS lookups at all
app.commandLine.appendSwitch('disable-features',
  'AutofillServerCommunication,OptimizationHints,Translate,MediaRouter,DialMediaRouteProvider,' +
  'CertificateTransparencyComponentUpdater,NetworkTimeServiceQuerying,SafeBrowsing,SpareRendererForSitePerProcess' +
  (process.env.ABIMG_DEMO ? ',MacWebContentsOcclusion' : ''));
if (process.env.ABIMG_DEMO) { // dev screenshots: keep painting even when the window is occluded or on another Space
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}
app.setName('Abliterato');
if (process.platform === 'win32' && app.isPackaged) {
  app.setAppUserModelId('com.abliterato.desktop');
  app.setToastActivatorCLSID('B1D7D5B7-2105-46CD-A3B4-2A8478BDC862');
}
if (process.platform === 'linux') app.setDesktopName('abliterato.desktop');
app.setAboutPanelOptions({ applicationName: 'Abliterato', applicationVersion: app.getVersion(), credits: 'Local and Unrestricted Personal Agents', copyright: `© ${new Date().getFullYear()} Paraworks LLC · support@paraworks.co`, website: 'https://paraworks.co' });

// ---- paths: CODE_ROOT (engine code) vs HOME (runtime data, ABIMG_HOME); see src/setup/paths.js
const P = resolvePaths({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appDataDir: app.getPath('appData') });
const ROOT = P.CODE_ROOT, HOME = P.HOME;
// Chromium's profile (localStorage, GPU cache) lives next to the runtime data, never in the bare Application Support dir
const DATA = P.DATA;
app.setPath('userData', DATA); app.setPath('sessionData', DATA); app.setPath('crashDumps', path.join(DATA, 'no-crash-reports'));
if (!app.requestSingleInstanceLock()) { app.exit(0); return; }
const OUT = P.OUT;
const SOCK = P.SOCK;
const CLI = P.CLI;
let setupReady = false; // flipped once the runtime + models are installed; nothing spawns the engine before that
const UI_DIR = path.join(__dirname, 'renderer');
const ASSETS = path.join(__dirname, '..', 'assets'); // bundled fonts (OFL), served as app://ui/assets/...
const dev = !app.isPackaged && process.env.ABIMG_DEV // live editing, see src/dev.js
  ? require('./dev').createDev({ src: __dirname, assets: ASSETS, boundsFile: path.join(DATA, 'dev-window.json'),
    windows: () => BrowserWindow.getAllWindows(), busy: () => !!job || !!workspace?.hasWork() || !!workspace?.space.active,
    restart: () => { app.once('will-quit', () => app.exit(75)); app.quit(); } }) : null;
const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', ...(P.portable ? [] : ['.heic','.heif'])]);
const SIZES = new Set(['1024x1024', '768x768', '1152x864', '864x1152', '1344x768', '768x1344']);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' img: blob: data:; " +
  "font-src 'self'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true } },
  { scheme: 'img', privileges: { standard: true, secure: true } },
]);

// ---- files the renderer may display: outputs/ plus whatever the user dropped or picked
const allowed = new Set();
const within = (p, dir) => { const r = path.relative(dir, p); return r && !r.startsWith('..') && !path.isAbsolute(r); };
function canRead(p) {
  const attachments = path.join(HOME, 'workspace-data', 'attachments');
  if (within(p, attachments) && IMG_EXT.has(path.extname(p).toLowerCase())) {
    try { return fs.realpathSync(p) === path.join(fs.realpathSync(attachments), path.relative(attachments,p)); } catch { return false; }
  }
  if (OUT && within(p, OUT)) return true;
  if (allowed.has(p)) return true;
  for (const a of allowed) if (within(p, a)) return true;
  return false;
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.bmp': 'image/bmp', '.woff2': 'font/woff2' };
const thumbs = new Map();

function forgetFiles(file) {
  for (const key of thumbs.keys()) if (key.startsWith(file + '|') || key.startsWith(file + path.sep)) thumbs.delete(key);
  for (const entry of allowed) if (entry === file || within(entry, file)) allowed.delete(entry);
}

async function serveUi(req) {
  const u = new URL(req.url);
  const rel = decodeURIComponent(u.pathname);
  const base = rel.startsWith('/assets/') ? ASSETS : UI_DIR;
  const p = path.normalize(path.join(base, rel.replace(/^\/assets\//, '/')));
  if (!within(p, base)) return new Response('', { status: 403 });
  try {
    const body = await fsp.readFile(p);
    return new Response(body, { headers: { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'content-security-policy': CSP } });
  } catch { return new Response('', { status: 404 }); }
}

async function serveImg(req) {
  const u = new URL(req.url);
  const gallery = u.hostname === 'gallery';
  const w = Math.min(2048, parseInt(u.searchParams.get('w') || '0', 10) || 0);
  try {
    const source = gallery && workspace.galleryImage(u.searchParams.get('chat'), u.searchParams.get('item'));
    const p = gallery ? source.file : path.resolve(u.searchParams.get('p') || '');
    if (!gallery && !canRead(p)) return new Response('', { status: 403 });
    const st = gallery ? source.stat : await fsp.stat(p);
    const ext = path.extname(p).toLowerCase();
    if (w || ext === '.heic' || ext === '.heif' || ext === '.tif' || ext === '.tiff' || (!gallery && ext === '.bmp')) {
      const key = `${p}|${st.ino}|${st.ctimeMs}|${w}`;
      let buf = thumbs.get(key);
      if (!buf) {
        const size = w || 2048;
        let ni;
        if (process.platform === 'linux') {
          const image = nativeImage.createFromPath(p), original = image.getSize();
          if (image.isEmpty()) return new Response('', { status: 415 });
          ni = image.resize(original.width >= original.height ? { width: size } : { height: size });
        } else ni = await nativeImage.createThumbnailFromPath(p, { width: size, height: size });
        if (gallery) {
          const latest = workspace.galleryImage(u.searchParams.get('chat'), u.searchParams.get('item'));
          if (latest.file !== p || latest.stat.ino !== st.ino || latest.stat.ctimeMs !== st.ctimeMs) return new Response('', { status: 404 });
        }
        buf = ni.toJPEG(88);
        if (thumbs.size > 600) thumbs.clear();
        thumbs.set(key, buf);
      }
      return new Response(buf, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' } });
    }
    if (gallery) {
      const fd = await openGallerySource(source);
      try { return new Response(await fd.readFile(), { headers: { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' } }); }
      finally { await fd.close(); }
    }
    return new Response(await fsp.readFile(p), { headers: { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' } });
  } catch { return new Response('', { status: 404 }); }
}

// ---- PNG header size without decoding
function pngSize(p) {
  try {
    const fd = fs.openSync(p, 'r'); const b = Buffer.alloc(24); fs.readSync(fd, b, 0, 24, 0); fs.closeSync(fd);
    if (b.toString('ascii', 12, 16) === 'IHDR') return [b.readUInt32BE(16), b.readUInt32BE(20)];
  } catch {}
  return null;
}

// ---- daemon (unix socket only; never TCP)
function talk(msg, timeoutMs = 1500) {
  return new Promise((resolve) => {
    if (!SOCK || !fs.existsSync(SOCK)) return resolve(null);
    const s = net.createConnection({ path: SOCK });
    let buf = ''; const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(null));
    s.on('error', () => done(null));
    s.on('connect', () => s.write(JSON.stringify(msg) + '\n'));
    s.on('data', (c) => { buf += c; const i = buf.indexOf('\n'); if (i >= 0) { try { done(JSON.parse(buf.slice(0, i))); } catch { done(null); } } });
  });
}
// ---- persistent log: <userdata>/Abliterato.log (every run's command, output tail and exit; daemon restarts; setup)
const LOGF = path.join(DATA, 'Abliterato.log');
function alog(...a) {
  const line = `${new Date().toISOString()} ${a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')}\n`;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    try { if (fs.statSync(LOGF).size > 2 * 2 ** 20) fs.renameSync(LOGF, LOGF + '.1'); } catch {}
    fs.appendFileSync(LOGF, line);
  } catch {}
}
process.on('uncaughtException', (e) => alog('uncaught', String(e && e.stack || e)));
process.on('unhandledRejection', (e) => alog('unhandled rejection', String(e && e.stack || e)));

let restarting = null;
async function restartStaleDaemon(d) {
  if (restarting || job || !setupReady) return restarting;
  alog('daemon', d.pid, 'runs code', d.version || 'unversioned', '!= current', codeVersion(P.LIB), '-> restarting');
  restarting = cliRun(['serve']).then(r => { alog('daemon restart:', r.code, r.out); restarting = null; return r; });
  return restarting;
}

let lastDaemon = { running: false };
async function daemonStatus() { const d = await probeDaemon(); if (d.running || !job) lastDaemon = d; return d; }
async function probeDaemon() {
  if (P.portable) return { running: false, onDemand: true };
  const r = await talk({ cmd: 'status' });
  if (r && r.msg) {
    const m = /pid (\d+), loaded=(.*)$/.exec(r.msg);
    const cur = codeVersion(P.LIB);
    const d = { running: true, busy: false, pid: m ? +m[1] : null, loaded: m ? m[2] !== 'None' : false, version: r.version || null,
      stale: !!cur && r.version !== cur };
    if (d.stale && !job) { await restartStaleDaemon(d); const r2 = await talk({ cmd: 'status' });
      if (r2 && r2.msg) return { running: true, busy: false, pid: r2.pid || null, loaded: false, version: r2.version || null, stale: r2.version !== cur, restarted: true }; }
    return d;
  }
  // the daemon serves one client at a time: while our job is running on it, status can't get through
  if (job && lastDaemon.running) return { ...lastDaemon, busy: true };
  // a busy daemon handles one request at a time; the socket exists and accepts but answers late
  if (SOCK && fs.existsSync(SOCK)) {
    const alive = await new Promise(res => { const s = net.createConnection({ path: SOCK }); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
    if (alive) return { running: true, busy: true };
  }
  return { running: false };
}
function cliRun(args) {
  return new Promise((resolve) => {
    const p = spawn(CLI, args, { cwd: HOME, env: cliEnv() });
    let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('error', error => resolve({code: 1, out: error.message}));
    p.on('close', code => resolve({ code, out: out.trim() }));
  });
}
function cliEnv() { return engineEnv(P, { ABIMG_ALLOW_NETWORK: '0' }); }

// ---- runs
function newRunDir() {
  fs.mkdirSync(OUT, { recursive: true });
  const t = new Date(); const z = n => String(n).padStart(2, '0');
  const ts = `${t.getFullYear()}${z(t.getMonth() + 1)}${z(t.getDate())}-${z(t.getHours())}${z(t.getMinutes())}${z(t.getSeconds())}`;
  for (let k = 1; k < 1000; k++) {
    const d = path.join(OUT, k === 1 ? ts : `${ts}-${k}`);
    try { fs.mkdirSync(d); return d; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('could not create a run folder');
}
function listImages(dir, recursive) {
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isFile() && IMG_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
      else if (recursive && e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

let job = null;
const inference = new InferenceWorker();
let workspace = null, tray = null, quitting = false;
function send(ev) {
  dev?.workspaceChanged();
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send('abimg:event', ev);
  if (job?.owner && ev.type === 'step') workspace?.imageProgress(job.owner, ev.k, ev.n);
}

function buildJob(o) {
  if (!setupReady) throw new Error('Picture making is not set up yet. Open Settings, then Open Downloads.');
  const prompt = String(o.prompt || '').trim();
  if (!prompt) throw new Error(o.mode === 'edit' ? 'Write a prompt describing what should change.' : 'Write a prompt describing the picture you want.');
  if (prompt.length > 4000) throw new Error('Keep your prompt to 4,000 characters or fewer.');
  const n = Math.max(1, Math.min(16, parseInt(o.count, 10) || 1));
  const args = [];
  let expected = [];
  if (o.mode === 'edit') {
    const inputs = (o.inputs || []).map(p => path.resolve(p));
    if (!inputs.length) throw new Error('Drop images or a folder to edit.');
    for (const p of inputs) if (!allowed.has(p)) throw new Error('Unknown input: ' + p);
    const dirs = inputs.filter(p => fs.statSync(p).isDirectory());
    const files = inputs.filter(p => !dirs.includes(p));
    const each = o.combine !== 'references' && files.length > 1;
    let sources = dirs.flatMap(d => listImages(d, !!o.recursive));
    if (each || (dirs.length === 0 && files.length === 1)) sources = sources.concat(each ? files : files.slice(0, 1));
    else if (dirs.length === 0) sources = files.slice(0, 1); // multi-reference: one output from the first image
    if (!sources.length) throw new Error('No images found' + (o.recursive ? '.' : ' (turn on Include subfolders?).'));
    args.push('edit', ...inputs);
    if (each) args.push('--each');
    if (o.recursive) args.push('-r');
    args.push('--res', o.res === 768 ? '768' : '1024');
    const seen = {};
    for (const s of [...new Set(sources)]) {
      const b = path.parse(s).name; const k = (seen[b] = (seen[b] || 0) + 1);
      const stem = k === 1 ? `${b}_edit` : `${b}-${k}_edit`;
      for (let i = 0; i < n; i++) expected.push({ source: s, stem, idx: i });
    }
  } else {
    const size = SIZES.has(o.size) ? o.size : '1024x1024';
    const [w, h] = size.split('x').map(Number);
    args.push('--size', size);
    for (let i = 0; i < n; i++) expected.push({ w, h, idx: i });
  }
  if (o.quality === 'hq') args.push('--hq');
  if (n > 1) args.push('-n', String(n));
  if (o.seed !== '' && o.seed != null) {
    const s = parseInt(o.seed, 10);
    if (!Number.isFinite(s) || s < 0) throw new Error('Seed must be a whole number.');
    args.push('-S', String(s));
  }
  if (o.uncensored) args.push('-u');
  return { args, prompt, expected };
}

async function startJob(o, options = {}) {
  if (restarting) await restarting;
  options.signal?.throwIfAborted();
  if (job) throw new Error('A run is already in progress.');
  if (!options.owner && workspace?.space.active) throw new Error('Wait for the active chat task or stop it before starting another image.');
  const { args, prompt, expected } = buildJob(o);
  if (options.modelPath) args.push('--model', options.modelPath);
  if (options.owner) args.push('--no-daemon'); // Stop must cancel the actual inference, not just a daemon client.
  const runDir = newRunDir();
  // Record ownership before the worker can create any outputs, even if it stops before returning file paths.
  if (options.chatId) {
    try { workspace.space.artifacts.rememberPrivate(options.chatId, 'run', runDir); }
    catch (error) { fs.rmdirSync(runDir); throw error; }
  }
  allowed.add(runDir);
  const full = [...args, '-o', runDir + '/', '--', prompt];
  alog('run start', { cmd: [CLI, ...full], cwd: HOME, runDir });
  const lines = [];
  const steps = o.quality === 'hq' ? 40 : 4;
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const current = job = { stop: () => controller.abort(), signal, runDir, owner: options.owner, total: expected.length, done: 0, started: Date.now(), seen: new Set(), pass: 1, steps };
  send({ type: 'start', runDir, expected, total: expected.length, prompt, mode: o.mode, steps, args: full.slice(0, -1) });
  const onLine = (raw) => {
    const line = raw.trim();
    if (!line || current !== job) return;
    if (!/it\/s\]|s\/it\]/.test(line)) { lines.push(line); if (lines.length > 80) lines.shift(); }
    parseLine(line);
  };
  const finished = (async () => {
    let code = 1;
    try {
      if (!P.portable && options.owner) {
        const reply = await inference.run({ key: 'pictures', executable: CLI, args: ['--image-worker'], env: cliEnv(), cwd: HOME },
          { argv: full }, { signal, onStderr: imageLogLines(onLine), onEvent: e => { if (e.log) onLine(e.log); },
            timeout: 0, stallMs: 0 }); // Slow image steps can be silent; Stop still kills this worker.
        code = reply.code;
      } else {
        code = await inference.runOnce(() => runImageCli(full, signal, onLine), signal);
      }
    } catch (e) { lines.push(e.message); }
    try { await scanRunDir(); } catch (e) { lines.push(e.message); }
    const cancelled = signal.aborted, elapsed = Date.now() - current.started;
    alog('run end', { runDir, code, cancelled, images: current.seen.size, elapsed_s: Math.round(elapsed / 1000) }, '\n  ' + lines.join('\n  '));
    job = null;
    send({ type: 'exit', code, runDir, cancelled, elapsed });
    return { code, cancelled, files: [...current.seen].sort().map(name => ({ id: crypto.randomUUID(), kind: 'image', name, description: prompt, path: path.join(runDir, name) })), error: lines.at(-1) };
  })();
  return { runDir, finished };
}

function runImageCli(args, signal, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(CLI, args, { cwd: HOME, env: cliEnv(), signal, killSignal: 'SIGKILL' });
    let failure;
    for (const stream of [child.stdout, child.stderr]) {
      const read = imageLogLines(onLine);
      stream.setEncoding('utf8');
      stream.on('data', read);
      stream.on('end', () => read('\n'));
    }
    child.on('error', e => { failure = e; });
    child.on('close', code => failure ? reject(failure) : resolve(code));
  });
}

async function scanRunDir() {
  const current = job;
  if (!current) return;
  let files = [];
  try { files = (await fsp.readdir(current.runDir)).filter(f => f.endsWith('.png')); } catch {}
  for (const f of files.sort()) {
    if (current.seen.has(f)) continue;
    const p = path.join(current.runDir, f);
    const a = pngSize(p); await new Promise(r => setTimeout(r, 150));
    const stat = await fsp.stat(p).catch(() => null);
    if (job !== current || current.signal.aborted || current.seen.has(f) || !a || !stat?.size) continue;
    current.seen.add(f);
    send({ type: 'image', path: p, name: f, w: a[0], h: a[1] });
  }
}

function parseLine(line) {
  let m;
  send({ type: 'log', line });
  if (/^loaded model in/.test(line)) return send({ type: 'phase', phase: 'generating' });
  if ((m = /^batch: (\d+) edit\(s\), (?:(\d+) pass\(es\) of up to (\d+)|one at a time)/.exec(line))) {
    job.pass = m[3] ? +m[3] : 1; return send({ type: 'plan', total: +m[1], batch: job.pass });
  }
  const step = parseImageStep(line);
  if (step) return send({ type: 'step', k: step.done, n: step.total });
  if ((m = /^\[(\d+)\/(\d+)\]\s*(.*)$/.exec(line))) {
    job.done = +m[1];
    const eta = /ETA ((?:\d+m)?\d+s)/.exec(m[3]);
    const failed = /FAILED/.test(m[3]);
    send({ type: 'progress', done: +m[1], total: +m[2], eta: eta ? eta[1] : null, failed, text: m[3] });
    scanRunDir();
    return;
  }
  if ((m = /^skipping (.+?): unreadable/.exec(line))) { send({ type: 'error', line }); return send({ type: 'skip', name: m[1] }); }
  if (/FAILED/.test(line) && !/^\[\d+\/\d+\]/.test(line) && !/^FAILED\s/.test(line.trim())) send({ type: 'error', line });
  if (/^(error|usage):/i.test(line) || /^Traceback/.test(line)) send({ type: 'error', line });
}

// ---- IPC (the only surface the renderer has)
// ---- where the files live: the person may keep Abliterato's folder anywhere; the choice takes effect on restart
function restart() {
  if (process.env.ABIMG_DEV) return app.exit(75); // the dev watcher starts it again
  app.relaunch(); app.quit();
}
async function chooseStorage(win) {
  const pick = await dialog.showOpenDialog(win, { title: 'Choose where Abliterato keeps its files', buttonLabel: 'Choose', properties: ['openDirectory', 'createDirectory'] });
  if (pick.canceled) return { ok: false };
  // Keep everything in one folder of its own, unless the chosen one already is Abliterato's.
  const chosen = pick.filePaths[0];
  const target = path.basename(chosen) === 'Abliterato' || fs.existsSync(path.join(chosen, 'runtime.json')) ? chosen : path.join(chosen, 'Abliterato');
  if (path.resolve(target) === HOME) return { ok: false, error: 'Abliterato already keeps its files there.' };
  if (within(target, path.dirname(path.dirname(__dirname))) || target.includes('.app/')) return { ok: false, error: 'Choose a folder outside the Abliterato app itself.' };
  try {
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, ''); fs.rmSync(probe);
  } catch { return { ok: false, error: 'Abliterato cannot save files in that folder. Choose another.' }; }
  const used = fs.existsSync(path.join(HOME, 'models')) || fs.existsSync(path.join(HOME, 'workspace-data', 'workspace.sqlite'));
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', message: 'Keep Abliterato’s files in this folder?', buttons: ['Cancel', 'Use This Folder'], defaultId: 1, cancelId: 0,
    detail: `${target}\n\nAbliterato will restart.${used ? ' Your chats and downloads so far stay in the old folder and are not moved, so this starts fresh.' : ''}` });
  if (response !== 1) return { ok: false };
  fs.mkdirSync(path.dirname(P.LOCATION), { recursive: true });
  fs.writeFileSync(P.LOCATION, JSON.stringify(path.resolve(target) === P.DEFAULT_HOME ? {} : { home: target }));
  alog('storage moved', { from: HOME, to: target });
  setTimeout(restart, 200);
  return { ok: true };
}
// ---- appearance: follow the system, or hold light or dark. nativeTheme drives the window chrome and the page's light-dark() tokens together.
const THEMES = ['system', 'light', 'dark'], THEME_FILE = path.join(DATA, 'appearance.json');
function savedTheme() { try { const t = JSON.parse(fs.readFileSync(THEME_FILE, 'utf8')).theme; return THEMES.includes(t) ? t : 'system'; } catch { return 'system'; } }
function setTheme(theme) {
  if (!THEMES.includes(theme)) throw new Error('Unknown appearance.');
  nativeTheme.themeSource = theme;
  fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(THEME_FILE, JSON.stringify({ theme }));
  return theme;
}
let runtime = null, onboarding = null, awake = null;
function setupFinished(st) { setupReady = st.ready; if (setupReady) daemonStatus().catch(() => {}); }
function keepAwake(on) { // a long download should not stop because the computer dozed off
  if (on && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && awake != null) { powerSaveBlocker.stop(awake); awake = null; }
}
const notifications = createNotifications({ directory: DATA, Notification, platform: process.platform,
  linuxHelper: app.isPackaged ? path.join(P.WORKERS, 'notify-linux.py') : path.join(__dirname, '../native/notify-linux.py'),
  soundDirectory: app.isPackaged ? process.resourcesPath : path.join(ASSETS, 'notification-sounds'),
  packaged: app.isPackaged, headless: !!process.env.ABIMG_HEADLESS, focused: () => !!BrowserWindow.getFocusedWindow(),
  play: sound => send({ type: 'notification', sound }),
  open: target => { showWorkspace(); send({ type: 'notification-open', ...target }); },
  failed: (kind, reason) => { alog('notification failed', reason); if (kind === 'test') send({ type: 'notification-test-failed' }); },
});
function registerIpc() {
  const reply = async (work) => { try { return { ok: true, state: await work() }; } catch (e) { return { ok: false, error: e.message, state: onboarding.snapshot() }; } };
  handle('usage', () => readUsage(HOME));
  handle('network:get', () => workspace.network());
  handle('network:vpn-only', (_e, on) => {
    if (typeof on !== 'boolean') throw new Error('Choose whether to require a VPN.');
    workspace.setVpnOnly(on);
    if (!on) onboarding.wake?.();
    return workspace.network();
  });
  handle('storage:get', () => ({ home: HOME, standard: HOME === P.DEFAULT_HOME, missing: P.LOCATION_MISSING }));
  handle('storage:choose', (e) => chooseStorage(BrowserWindow.fromWebContents(e.sender)));
  handle('theme:get', () => nativeTheme.themeSource);
  handle('theme:set', (_e, theme) => setTheme(theme));
  const notificationAction = (name, action) => handle('notifications:' + name, (_event, ...args) => action(...args));
  notificationAction('get', notifications.initialize);
  notificationAction('save', notifications.save);
  notificationAction('event-sound', notifications.setEventSound);
  notificationAction('test', () => notifications.notify('test'));
  notificationAction('settings', () => !process.env.ABIMG_HEADLESS && openNotificationSettings(process.platform, url => shell.openExternal(url)));
  notificationAction('sample', name => {
    if (!sampleNames.has(name)) throw new Error('Unknown notification sound.');
    return fsp.readFile(path.join(ASSETS, 'notification-sounds', `${name}.wav`));
  });
  handle('onboarding:status', () => onboarding.status());
  handle('onboarding:start', () => reply(() => onboarding.start()));
  handle('onboarding:choose', (_e, o) => reply(() => onboarding.choose({ chat: o?.chat === true, pictures: o?.pictures === true })));
  handle('onboarding:pause', () => onboarding.pause());
  handle('onboarding:resume', () => onboarding.resume());
  handle('info', () => ({ root: ROOT, home: HOME, outputs: OUT, packaged: app.isPackaged, setupReady, portable: P.portable, platform: process.platform, memGB: Math.round(os.totalmem() / 2 ** 30),
    trayLocation, version: app.getVersion() }));
  handle('setup:status', () => runtime.status());
  handle('setup:run', async (_e, o) => {
    try { const st = await runtime.setupAll({ verify: !!o?.verify }); setupFinished(st); return { ok: true, status: st }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  handle('setup:cancel', () => { runtime.cancel(); return true; });
  handle('setup:openHome', () => { fs.mkdirSync(HOME, { recursive: true }); return shell.openPath(HOME); });
  // A picture shown in a chat can be revealed in the file manager; nothing else on disk can.
  handle('file:reveal', (_e, p) => { p = path.resolve(String(p)); if (!canRead(p)) throw new Error('not allowed'); shell.showItemInFolder(p); return true; });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1320, height: 860, ...dev?.bounds(), minWidth: 390, minHeight: 520, show: false, paintWhenInitiallyHidden: true,
    title: 'Abliterato', autoHideMenuBar: true,
    ...(process.platform === 'darwin' ? {} : { icon: path.join(ASSETS, 'icon.png') }),
    ...(process.platform === 'darwin' ? {titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 }, vibrancy: 'under-window', visualEffectState: 'active', backgroundColor: '#00000000'} : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      spellcheck: false, backgroundThrottling: !process.env.ABIMG_DEMO, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
      navigateOnDragDrop: false, safeDialogs: true, devTools: !app.isPackaged,
    },
  });
  if (process.env.ABIMG_HEADLESS) win.webContents.setAudioMuted(true);
  else win.once('ready-to-show', () => dev?.restarted ? win.showInactive() : win.show());
  dev?.track(win);
  let decidingClose = false;
  win.on('close', async e => {
    if (quitting) return;
    if (tray) { e.preventDefault(); win.hide(); return; }
    if (process.env.ABIMG_HEADLESS || !(workspace?.hasWork() || job || runtime?.ctrl || onboarding?.running)) return;
    e.preventDefault();
    if (decidingClose) return;
    decidingClose = true;
    try {
      const { response } = await dialog.showMessageBox(win, { message: 'Keep working after you close the window?', detail: `Open Abliterato from the ${trayLocation} to check on your work.`,
        buttons: ['Keep Working', 'Stop and Exit', 'Cancel'], defaultId: 0, cancelId: 2 });
      if (response === 0) { workspace.setBackground(true); win.hide(); }
      if (response === 1) { workspace.space.stopAll(); app.quit(); }
    } finally { decidingClose = false; }
  });
  win.loadURL('app://ui/index.html');
  if (process.env.ABIMG_DEMO && (!app.isPackaged || process.env.ABIMG_HEADLESS)) { // dev-only screenshot driver: runs shots/cmd.js in the page, writes the window id
    const dir = process.env.ABIMG_SHOTS ? path.resolve(process.env.ABIMG_SHOTS) : path.join(__dirname, '..', 'shots'); fs.mkdirSync(dir, { recursive: true });
    win.webContents.once('did-finish-load', () => fs.writeFileSync(path.join(dir, 'winid'), win.getMediaSourceId().split(':')[1]));
    let last = '';
    setInterval(async () => {
      let code = ''; try { code = fs.readFileSync(path.join(dir, 'cmd.js'), 'utf8'); } catch { return; }
      if (code === last) return; last = code;
      if (code.startsWith('//capture')) { const name = code.split(/\s+/)[1] || 'cap'; const im = await win.webContents.capturePage(); fs.writeFileSync(path.join(dir, name + '.png'), im.toPNG()); fs.writeFileSync(path.join(dir, 'out.txt'), 'captured ' + name); return; }
      try { fs.writeFileSync(path.join(dir, 'out.txt'), String(await win.webContents.executeJavaScript(code))); } catch (e) { fs.writeFileSync(path.join(dir, 'out.txt'), 'ERR ' + e.message); }
    }, 300);
  }
  return win;
}

function showWorkspace() {
  if (!app.isReady() || quitting) return;
  const win = BrowserWindow.getAllWindows()[0] || createWindow();
  if (!process.env.ABIMG_HEADLESS) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
}
function backgroundChanged(enabled) {
  if (!enabled) { tray?.destroy(); tray = null; return; }
  if (tray) return;
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, 'mark@2x.png')).resize({width: 18, height: 18}));
  tray.setToolTip('Abliterato · working in the background');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Abliterato', click: showWorkspace },
    { label: 'Stop All Tasks', click: () => { workspace.space.stopAll(); if (job && !job.owner) job.stop(); } },
    { type: 'separator' }, { label: process.platform === 'darwin' ? 'Quit Abliterato' : 'Exit Abliterato', click: () => { workspace.space.stopAll(); app.quit(); } },
  ]));
  tray.on('click', showWorkspace);
}

async function workspaceImage(thread, task, prompt, refs, signal) {
  const model = installedModels(P, workspace.space.data.imports).image.find(m => m.id === task.imageModel);
  if (!model) throw new Error('Choose a picture style in Settings.');
  for (const ref of refs) {
    if (!canRead(ref.path) || !fs.existsSync(ref.path)) throw new Error('The source picture is no longer available. Attach it again.');
    allowed.add(ref.path);
  }
  const res = task.quality === 'draft' ? 768 : 1024;
  const run = await startJob({ prompt, mode: refs.length ? 'edit' : 'generate', inputs: refs.map(f => f.path), size: `${res}x${res}`, res,
    combine: 'references', quality: task.quality, count: 1, uncensored: !!model.uncensored }, { owner: task.id, chatId: thread.parentId || thread.id, modelPath: model.file, signal });
  const result = await run.finished;
  if (result.cancelled) throw new Error('Image stopped.');
  if (result.code !== 0 || !result.files.length) throw new Error(result.error || 'Abliterato could not make that picture. Try again.');
  return result.files;
}

app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (ev, url) => { if (!url.startsWith('app://ui/')) ev.preventDefault(); });
  wc.on('will-redirect', (ev, url) => { if (!url.startsWith('app://ui/')) ev.preventDefault(); });
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
});

app.whenReady().then(() => {
  if (process.env.ABIMG_HEADLESS && app.dock) app.dock.hide(); // tests/screenshots: no window, no dock icon
  else if (!app.isPackaged && app.dock) { try { app.dock.setIcon(path.join(__dirname, '..', 'build', 'icon_1024.png')); } catch {} }
  nativeTheme.themeSource = savedTheme();
  const ses = session.defaultSession;
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, perm) => perm === 'clipboard-sanitized-write');
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
    const ok = d.url.startsWith('app://') || d.url.startsWith('img://') || d.url.startsWith('blob:') ||
      d.url.startsWith('data:') || d.url.startsWith('devtools://') || d.url.startsWith('chrome-extension://');
    if (!ok) console.warn('[abimg] blocked request', d.url);
    cb({ cancel: !ok });
  });
  ses.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': [CSP] } }));
  protocol.handle('app', serveUi);
  protocol.handle('img', serveImg);
  fs.mkdirSync(HOME, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
  runtime = new Runtime(P, { emit: (ev) => { send(ev); onboarding?.onSetupEvent(ev); }, log: alog, appVersion: app.getVersion() });
  alog('app start', { version: app.getVersion(), packaged: app.isPackaged, codeRoot: ROOT, home: HOME, code: codeVersion(P.LIB), pid: process.pid });
  try {
    workspace = registerWorkspace(P, { send, notify: notifications.notify, image: workspaceImage, trashItem: p => shell.trashItem(p), forgetFiles, log: alog, backgroundChanged,
      complete: (...args) => {
        if (job) throw new Error('An image is already in progress. Try again when it finishes.');
        return complete(P, inference, ...args);
      },
      external: { progress: () => { const a = onboarding?.active; return a && a.key !== 'pictures' ? { id: onboarding.stages().list.find(s => s.key === a.key).id, done: a.doneBytes, total: a.totalBytes } : undefined; },
        pause: () => onboarding?.pause() },
      // A message was sent before any chat AI was on this computer: fetch the small one and show the progress.
      needChat: () => { send({ type: 'need-chat' }); onboarding.start().catch((e) => alog('chat download', e.message)); } });
    onboarding = new Onboarding(P, { runtime, log: alog, keepAwake, notify: (_stage, failed) => notifications.notify(failed ? 'download-error' : 'download', { downloads: 'setup' }), picturesReady: setupFinished, busy: () => workspace.downloading(), mayGoOnline: () => workspace.mayGoOnline(),
      changed: () => { send({ type: 'workspace-changed' }); workspace.space.drain(); }, emit: (state) => send({ type: 'onboarding', state }),
      chat: { catalog, list: () => installedModels(P, workspace.space.data.imports).chat, install: (...args) => installChat(P, ...args),
        trial: (model, signal) => complete(P, inference, model, [{ role: 'user', content: 'Reply with just the word hello.' }], signal) } });
  } catch (e) {
    alog('workspace startup', e.message);
    if (!process.env.ABIMG_HEADLESS) dialog.showErrorBox('Could not open the workspace', e.message);
    app.quit(); return;
  }
  registerIpc();
  runtime.status({ probe: true }).then((st) => {
    setupReady = st.ready; alog('setup status', { ready: st.ready, runtime: st.runtime, models: st.models, reasons: st.reasons });
    if (setupReady) {
      const state = runtime.readState();
      if (state.cli !== CLI || state.lib !== P.LIB) runtime.writeState({cli: CLI, lib: P.LIB});
      daemonStatus().catch(() => {});
    } // restarts a daemon still running old code
    onboarding.resumeSaved().then(() => { workspace.space.drain(); workspace.space.resumePending(); }).catch((e) => alog('onboarding resume error', String(e)));
    send({ type: 'setup', phase: 'status', status: 'ready', ready: st.ready });
  }).catch((e) => alog('setup status error', String(e)));
  createWindow();
  nativeTheme.on('updated', () => send({ type: 'theme' }));
});
app.on('activate', showWorkspace);
app.on('second-instance', showWorkspace);
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  notifications.close();
  quitting = true; onboarding?.stop(); workspace?.close(); tray?.destroy(); tray = null;
  job?.stop(); inference.close();
  if (runtime) runtime.cancel(); // downloads keep their .part files and resume next launch
});
