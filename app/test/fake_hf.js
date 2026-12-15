'use strict';
// A local stand-in for huggingface.co + its CDN for the setup tests: /<repo>/resolve/<rev>/<path> on the "hub" server
// redirects to /cdn/<path> on a second server, which honours Range (206) unless told to misbehave.
const crypto = require('node:crypto');
const http = require('node:http');

function makeEntry(name, size, { lfs = size >= 4096 } = {}) {
  const bytes = crypto.randomBytes(size);
  const e = { path: name, size };
  if (lfs) e.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  else e.oid = crypto.createHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex');
  return { entry: e, bytes };
}

/** modes[path]: 'ignore-range' | 'flaky' (drops the connection halfway, once) | 'corrupt' | 'evil' (redirect off-host) | 'slow' */
async function startFakeHf({ files, modes = {}, slowMs = 0 } = {}) {
  const bytesByPath = new Map(files.map(f => [f.entry.path, f.bytes]));
  const flakyDone = new Set();
  const hits = [];
  const cdn = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.replace(/^\/cdn\//, ''));
    const data = bytesByPath.get(name);
    hits.push({ url: req.url, range: req.headers.range || null });
    if (!data) { res.writeHead(404); return res.end(); }
    const mode = modes[name];
    let body = data;
    if (mode === 'corrupt') body = Buffer.from(data.map(b => b ^ 1));
    let start = 0;
    const m = /^bytes=(\d+)-$/.exec(req.headers.range || '');
    if (m && mode !== 'ignore-range') {
      start = +m[1];
      if (start >= body.length) { res.writeHead(416); return res.end(); }
      res.writeHead(206, { 'content-type': 'application/octet-stream', 'content-length': body.length - start, 'content-range': `bytes ${start}-${body.length - 1}/${body.length}`, 'accept-ranges': 'bytes' });
    } else {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'accept-ranges': 'bytes' });
    }
    const slice = body.subarray(start);
    if (mode === 'flaky' && !flakyDone.has(name)) {
      flakyDone.add(name);
      res.write(slice.subarray(0, Math.floor(slice.length / 2)));
      return setTimeout(() => res.destroy(), 20);
    }
    if (mode === 'slow' || slowMs) {
      let i = 0; const chunk = 4096;
      const tick = () => { if (i >= slice.length) return res.end(); res.write(slice.subarray(i, i + chunk)); i += chunk; setTimeout(tick, slowMs || 30); };
      return tick();
    }
    res.end(slice);
  });
  await new Promise(r => cdn.listen(0, '127.0.0.1', r));
  const cdnPort = cdn.address().port;
  const hub = http.createServer((req, res) => {
    hits.push({ url: req.url, range: req.headers.range || null });
    const m = /^\/([^/]+\/[^/]+)\/resolve\/([^/]+)\/(.+)$/.exec(req.url);
    if (!m) { res.writeHead(404); return res.end(); }
    const name = decodeURIComponent(m[3]);
    if (modes[name] === 'evil') { res.writeHead(302, { location: 'http://evil.invalid:9/x' }); return res.end(); }
    res.writeHead(302, { location: `http://127.0.0.1:${cdnPort}/cdn/${encodeURIComponent(name)}` });
    res.end();
  });
  await new Promise(r => hub.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${hub.address().port}`;
  return { base, hits, hosts: ['127.0.0.1'], close: () => new Promise(r => hub.close(() => cdn.close(r))) };
}

function manifestFor(files, { repo = 'test/repo', dest = 'models/test', revision = 'a'.repeat(40), hosts = ['127.0.0.1'] } = {}) {
  return { schema: 1, hosts, total_bytes: files.reduce((a, f) => a + f.entry.size, 0),
    repos: [{ repo, revision, dest, include: ['*'], files: files.map(f => f.entry) }], post: [] };
}

module.exports = { makeEntry, startFakeHf, manifestFor };
