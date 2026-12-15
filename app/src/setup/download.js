'use strict';
// Manifest-driven model downloader for the first-run Setup. Runs in the Electron MAIN process on Node's own https
// stack (Chromium's network service is locked down and stays that way). Every connection, including each redirect,
// must land on an allowed host; anything else aborts. Files are written as <name>.part with Range resume, hashed
// while streaming (sha256 for LFS files, git blob sha1 for small files) and only renamed into place once verified.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

class BlockedHost extends Error { constructor(host) { super(`refused to connect to ${host}: not an allowed host`); this.name = 'BlockedHost'; this.host = host; } }
class HttpError extends Error { constructor(status, url) { super(`HTTP ${status} for ${url}`); this.name = 'HttpError'; this.status = status; } }
class IntegrityError extends Error { constructor(file, why) { super(`${file}: ${why}`); this.name = 'IntegrityError'; this.file = file; } }
class Aborted extends Error { constructor() { super('cancelled'); this.name = 'Aborted'; } }

const DEFAULT_HOSTS = ['huggingface.co', '*.hf.co'];
const DEFAULT_BASE = 'https://huggingface.co';

function hostAllowed(hostname, patterns) {
  hostname = hostname.toLowerCase();
  return patterns.some(p => p.startsWith('*.') ? hostname.endsWith(p.slice(1).toLowerCase()) || hostname === p.slice(2).toLowerCase() : hostname === p.toLowerCase());
}

/** GET with manual redirects; each hop is checked against the allowlist. Resolves with the final IncomingMessage. */
function request(url, { headers = {}, hosts = DEFAULT_HOSTS, signal, hops = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    if (!hostAllowed(u.hostname, hosts)) return reject(new BlockedHost(u.hostname));
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return reject(new BlockedHost(`${u.protocol}//${u.hostname}`));
    if (signal?.aborted) return reject(new Aborted());
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', headers: { 'user-agent': 'Abliterato-setup/1 (+https://abliterato.com)', ...headers }, signal }, (res) => {
      const st = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(st) && res.headers.location) {
        res.resume();
        if (hops >= 6) return reject(new HttpError(st, url));
        const next = new URL(res.headers.location, u).toString();
        return request(next, { headers, hosts, signal, hops: hops + 1 }).then(resolve, reject);
      }
      resolve(res);
    });
    req.on('error', (e) => reject(e.name === 'AbortError' ? new Aborted() : e));
    req.end();
  });
}

function hasher(entry) {
  if (entry.sha256) return { h: crypto.createHash('sha256'), expect: entry.sha256 };
  const h = crypto.createHash('sha1'); h.update(`blob ${entry.size}\0`); // git blob object id for small non-LFS files
  return { h, expect: entry.oid };
}

async function hashFile(p, entry) {
  const { h, expect } = hasher(entry);
  await new Promise((res, rej) => { const s = fs.createReadStream(p); s.on('data', c => h.update(c)); s.on('end', res); s.on('error', rej); });
  return h.digest('hex') === expect;
}

// models_post.py adds two compatibility fields to one config after download. Verify its original bytes
// and the exact permitted transformation instead of treating an installed model as a partial download.
async function isPreparedConfig(item, manifest) {
  const op = manifest.post?.find(op => op.op === 'patch_text_encoder_config' && op.file === item.rel);
  if (!op) return false;
  const backup = item.dest + (op.backup || '.orig');
  try {
    if (!(await hashFile(backup, item.entry))) return false;
    const original = JSON.parse(await fsp.readFile(backup, 'utf8'));
    const t = original.text_config, rope = t.rope_parameters;
    t.rope_theta ??= rope.rope_theta;
    t.rope_scaling ??= { mrope_section: rope.mrope_section, mrope_interleaved: rope.mrope_interleaved ?? true, rope_type: rope.rope_type ?? 'default' };
    return isDeepStrictEqual(original, JSON.parse(await fsp.readFile(item.dest, 'utf8')));
  } catch { return false; }
}

const sleep = (ms, signal) => new Promise((res, rej) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Aborted()); }, { once: true }); });

/** Download one manifest entry to dest, resuming <dest>.part if present. Resolves with the bytes transferred now. */
async function fetchFile(entry, url, dest, { hosts, signal, onBytes = () => {} } = {}) {
  const part = dest + '.part';
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  let have = 0;
  try { have = (await fsp.stat(part)).size; } catch {}
  if (have > entry.size) { await fsp.rm(part, { force: true }); have = 0; }
  let { h } = hasher(entry); const { expect } = hasher(entry);
  if (have) { // re-hash the prefix we already have
    await new Promise((res, rej) => { const s = fs.createReadStream(part, { end: have - 1 }); s.on('data', c => h.update(c)); s.on('end', res); s.on('error', rej); });
    onBytes(0, have);
  }
  let res = null, transferred = 0;
  if (have < entry.size) {
    res = await request(url, { headers: have ? { range: `bytes=${have}-` } : {}, hosts, signal });
    const st = res.statusCode || 0;
    if (have && st === 200) { res.resume(); await new Promise(r => res.on('end', r)); // server ignored Range: start over
      await fsp.rm(part, { force: true }); ({ h } = hasher(entry)); onBytes(-have, 0); have = 0;
      res = await request(url, { hosts, signal });
    }
    if (![200, 206].includes(res.statusCode || 0)) { res.resume(); throw new HttpError(res.statusCode || 0, url); }
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    try {
      for await (const chunk of res) {
        if (signal?.aborted) throw new Aborted();
        h.update(chunk); have += chunk.length; transferred += chunk.length;
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
        onBytes(chunk.length, have);
      }
    } catch (e) {
      if (signal?.aborted) throw new Aborted(); // Node reports an aborted response as a plain 'aborted' error
      throw e;
    } finally {
      await new Promise(r => out.end(r));
    }
  }
  if (have !== entry.size) { await fsp.rm(part, { force: true }); throw new IntegrityError(entry.path, `size ${have} != ${entry.size}`); }
  if (h.digest('hex') !== expect) { await fsp.rm(part, { force: true }); throw new IntegrityError(entry.path, 'checksum mismatch'); }
  await fsp.rename(part, dest);
  return transferred;
}

/** Flatten the manifest into [{ entry, repo, rel, dest, url }]. */
function plan(manifest, home, { includeOptional = false, baseUrl = DEFAULT_BASE } = {}) {
  const items = [];
  for (const r of manifest.repos) {
    if (r.optional && !includeOptional) continue;
    for (const e of r.files) {
      const rel = path.posix.join(r.dest, e.path);
      items.push({ entry: e, repo: r.repo, rel, dest: path.join(home, rel),
        url: `${baseUrl.replace(/\/$/, '')}/${r.repo}/resolve/${r.revision}/${e.path.split('/').map(encodeURIComponent).join('/')}` });
    }
  }
  return items;
}

async function readVerified(file) { try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return {}; } }
// Writers run concurrently, so writes are serialised per file and use a unique temp name; a bookkeeping failure never
// counts as a download failure.
const verifiedQueue = new Map();
function writeVerified(file, data) {
  const prev = verifiedQueue.get(file) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data)); await fsp.rename(tmp, file);
  });
  verifiedQueue.set(file, next);
  return next.catch(() => {});
}

/**
 * Download everything the manifest lists into home. Already-complete files (size + hash, cached by size|mtime in
 * home/models/.verified.json) are skipped; partial files resume. onProgress gets { totalBytes, doneBytes, files, filesDone,
 * current: [rel...], bytesPerSec, etaSec }.
 */
async function downloadManifest(manifest, home, opts = {}) {
  const { hosts = manifest.hosts || DEFAULT_HOSTS, baseUrl = DEFAULT_BASE, concurrency = 2, signal, onProgress = () => {}, onLog = () => {},
    retries = 8, verifiedFile = path.join(home, 'models', '.verified.json'), forceVerify = false, includeOptional = false } = opts;
  const items = plan(manifest, home, { includeOptional, baseUrl });
  const totalBytes = items.reduce((a, i) => a + i.entry.size, 0);
  const verified = forceVerify ? {} : await readVerified(verifiedFile);
  let doneBytes = 0, filesDone = 0;
  const todo = [];
  for (const it of items) { // first pass: what is already there?
    if (await isPreparedConfig(it, manifest)) { doneBytes += it.entry.size; filesDone++; continue; }
    let st = null; try { st = await fsp.stat(it.dest); } catch {}
    if (st && st.size === it.entry.size) {
      const key = `${st.size}|${Math.round(st.mtimeMs)}`;
      if (verified[it.rel] === key || await hashFile(it.dest, it.entry)) { verified[it.rel] = key; doneBytes += st.size; filesDone++; continue; }
      onLog(`${it.rel}: checksum mismatch, downloading again`); await fsp.rm(it.dest, { force: true });
    }
    try { doneBytes += Math.min(it.entry.size, (await fsp.stat(it.dest + '.part')).size); } catch {}
    todo.push(it);
  }
  await writeVerified(verifiedFile, verified);
  const current = new Set();
  const t0 = Date.now(); const startBytes = doneBytes; let lastEmit = 0;
  const emit = (force) => {
    const now = Date.now(); if (!force && now - lastEmit < 250) return; lastEmit = now;
    const el = (now - t0) / 1000; const bps = el > 1 ? (doneBytes - startBytes) / el : 0;
    onProgress({ totalBytes, doneBytes, files: items.length, filesDone, current: [...current], bytesPerSec: bps, etaSec: bps > 0 ? (totalBytes - doneBytes) / bps : null });
  };
  emit(true);
  if (!todo.length) return { totalBytes, doneBytes, files: items.length, skipped: items.length };
  let idx = 0; let failed = null;
  const worker = async () => {
    while (idx < todo.length && !failed) {
      const it = todo[idx++]; current.add(it.rel);
      let attempt = 0;
      for (;;) {
        try {
          onLog(`${it.rel}: ${attempt ? `retry ${attempt}` : 'downloading'}`);
          await fetchFile(it.entry, it.url, it.dest, { hosts, signal, onBytes: (delta) => { doneBytes += delta; emit(false); } });
          const st = await fsp.stat(it.dest); verified[it.rel] = `${st.size}|${Math.round(st.mtimeMs)}`; await writeVerified(verifiedFile, verified);
          filesDone++; break;
        } catch (e) {
          if (signal?.aborted) throw new Aborted();
          if (e instanceof Aborted || e instanceof BlockedHost) throw e;
          const retryable = e instanceof IntegrityError ? attempt < 2 : (e instanceof HttpError ? (e.status >= 500 || e.status === 429 || e.status === 416) : true);
          if (!retryable || attempt >= retries) throw e;
          attempt++; onLog(`${it.rel}: ${e.message}; retrying in ${Math.min(60, 2 ** attempt)} s`);
          await sleep(Math.min(60, 2 ** attempt) * 1000, signal);
        }
      }
      current.delete(it.rel); emit(true);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, worker));
  } catch (e) { failed = e; throw e; }
  emit(true);
  return { totalBytes, doneBytes, files: items.length, skipped: items.length - todo.length };
}

/** Bytes present on disk for the manifest (complete + partial), without hashing. */
async function presentBytes(manifest, home, { includeOptional = false } = {}) {
  let bytes = 0, total = 0, complete = 0;
  for (const it of plan(manifest, home, { includeOptional })) {
    total += it.entry.size;
    if (await isPreparedConfig(it, manifest)) { bytes += it.entry.size; complete++; continue; }
    try { const st = await fsp.stat(it.dest); if (st.size === it.entry.size) { bytes += st.size; complete++; continue; } } catch {}
    try { bytes += Math.min(it.entry.size, (await fsp.stat(it.dest + '.part')).size); } catch {}
  }
  return { bytes, total, complete, files: plan(manifest, home, { includeOptional }).length };
}

module.exports = { downloadManifest, fetchFile, request, plan, presentBytes, hostAllowed, BlockedHost, HttpError, IntegrityError, Aborted, DEFAULT_HOSTS, DEFAULT_BASE };
