'use strict';
// Send each permitted request from the main process on Node's own stack (Chromium's stays locked down).
// Each request, including one approved as part of a group, stays off this computer and the local network, follows
// only a few redirects (checking each), sends no cookies, and returns readable text of limited length.
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { execFile } = require('node:child_process');
const os = require('node:os');

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
const TUNNEL = /^(utun|tun|tap|ppp|ipsec|wg|nordlynx|proton|mullvad|zt|tailscale)/i;
const VPN_NAME = /vpn|wireguard|openvpn|nordlynx|proton|mullvad|tailscale|zerotier|\btap\b|\btun\b|ppp/i;

function readOnlyRequest(request) {
  return !!request && ['GET', 'HEAD'].includes(String(request.method ?? 'GET').toUpperCase()) && request.body === undefined;
}

/** Loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges: nothing on this computer or its network. */
function localAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const text = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (mapped) return localAddress(mapped[1]);
  return text === '::' || text === '::1' || /^f[cd]/.test(text) || /^fe[89ab]/.test(text) || text.startsWith('ff');
}

/** Check a proposed request before it is shown for approval. Returns the cleaned-up request. */
function planRequest({ url, method = 'GET', body }, { allow } = {}) {
  let target;
  try { target = new URL(String(url)); } catch { throw new Error('That is not a complete web address.'); }
  if (!['https:', 'http:'].includes(target.protocol)) throw new Error('Only web addresses starting with https or http can be opened.');
  if (target.username || target.password) throw new Error('Web addresses with a name and password in them are not allowed.');
  const verb = String(method).toUpperCase();
  if (!METHODS.includes(verb)) throw new Error('That kind of web request is not supported.');
  if (body !== undefined && (typeof body !== 'string' || body.length > 8000)) throw new Error('What is sent with a web request must be text of up to 8,000 characters.');
  if (body !== undefined && ['GET', 'HEAD'].includes(verb)) throw new Error('A request that only reads a page cannot send anything with it.');
  const host = target.hostname.replace(/^\[|\]$/g, ''); // an IPv6 address arrives in brackets
  if (host !== allow && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || (net.isIP(host) && localAddress(host))))
    throw new Error('That address is on this computer or your own network, which Abliterato does not open.');
  return { url: target.toString(), method: verb, ...(body !== undefined ? { body } : {}) };
}

function readable(type, bytes) {
  const text = bytes.toString('utf8');
  if (/html/i.test(type))
    return text.replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|li|tr|h\d|section|article)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  return text.trim();
}

function once(target, { method, body, signal, allow, markSent }) {
  return new Promise((resolve, reject) => {
    // Resolve once per hop. The socket may try IPv4 and IPv6, but only from this checked list.
    dns.lookup(target.hostname.replace(/^\[|\]$/g, ''), { all: true }, (failure, found) => {
      if (failure || !found.length) return reject(new Error('That web address could not be found.'));
      if (found.some((entry) => entry.address !== allow && localAddress(entry.address)))
        return reject(new Error('That address is on this computer or your own network, which Abliterato does not open.'));
      const request = (target.protocol === 'https:' ? https : http).request(target, {
        method, signal, timeout: 20000,
        lookup: (_host, options, callback) => {
          if (options.all) return callback(null, found);
          const { address, family } = found[0];
          callback(null, address, family);
        },
        headers: { 'user-agent': 'Abliterato/2 (+https://abliterato.com)', accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5',
          ...(body !== undefined ? { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(body) } : {}) },
      }, (response) => {
        const chunks = []; let size = 0;
        response.on('data', (chunk) => { size += chunk.length; if (size <= 512 * 1024) chunks.push(chunk); else response.destroy(); });
        const done = () => resolve({ status: response.statusCode || 0, headers: response.headers, bytes: Buffer.concat(chunks), cut: size > 512 * 1024 });
        response.on('end', done); response.on('close', done);
        response.on('error', reject);
      });
      const writes = !readOnlyRequest({ method, body });
      if (writes) request.once('finish', markSent);
      request.on('timeout', () => request.destroy(new Error('The website took too long to answer.')));
      request.on('error', (e) => {
        if (writes && request.socket?.bytesWritten) markSent();
        reject(e.name === 'AbortError' ? new Error('Stopped.') : e.message.includes('too long') ? e : new Error('The website could not be reached.'));
      });
      request.end(body);
    });
  });
}

/**
 * Make the approved request. Resolves with text for the assistant: the status, where it ended up, and the content.
 * `allow` names one local address a test's stand-in site listens on; the app never passes it.
 */
async function webRequest(plan, options = {}) {
  let sent = false;
  try {
    return await followRequest(plan, options, () => { sent = true; });
  } catch (error) {
    // A failed response (even at a later redirect) cannot establish that the write failed.
    if (!sent) throw error;
    throw Object.assign(new Error(`${error.message} Abliterato cannot confirm whether it happened. Check the result before asking again.`, { cause: error }), { uncertain: true });
  }
}

async function followRequest(plan, { signal, allow, followCrossOrigin, documentOnly = false }, markSent) {
  let target = new URL(plan.url), method = plan.method, body = plan.body;
  if (documentOnly && (method !== 'GET' || body !== undefined)) throw new Error('A browser copy requires one approved GET.');
  for (let hop = 0; hop < 5; hop++) {
    const response = await once(target, { method, body, signal, allow, markSent });
    const next = response.headers.location;
    if ([301, 302, 303, 307, 308].includes(response.status) && next) {
      const to = planRequest({ url: new URL(next, target).toString() }, { allow });
      if (documentOnly) throw new Error(`This address redirects to ${to.url}. Request that address separately.`);
      const crossOrigin = new URL(to.url).origin !== target.origin;
      if ([301, 302, 303].includes(response.status)) { method = method === 'HEAD' ? 'HEAD' : 'GET'; body = undefined; }
      else if (crossOrigin) body = undefined; // do not carry what was sent to another site
      if (crossOrigin && followCrossOrigin && !(await followCrossOrigin(to.url, method)))
        return `Status ${response.status} from ${target.toString()}\n\nThe page redirected to ${to.url}. Abliterato stopped before opening that different site; ask before continuing.`;
      target = new URL(to.url);
      continue;
    }
    const type = String(response.headers['content-type'] || '');
    if (documentOnly) {
      if (response.status < 200 || response.status >= 300 || response.cut || !/^text\/html(?:\s*;|$)/i.test(type))
        throw new Error(`The address did not return a complete HTML page under 512 KB (status ${response.status}).`);
      return { url: target.href, html: response.bytes.toString('utf8') };
    }
    const text = !response.bytes.length ? '(nothing came back)'
      : /text|json|xml|javascript|html/i.test(type) || !type ? readable(type, response.bytes).slice(0, 12000)
        : `(a file of type ${type.split(';')[0]}, ${response.bytes.length} bytes, which was not read)`;
    return `Status ${response.status} from ${target.toString()}${response.cut ? ' (long page, shortened)' : ''}\n\n${text}`;
  }
  throw new Error('The website kept sending Abliterato somewhere else.');
}

/** Is this computer's internet traffic going through a VPN? Best effort: the default route, or a tunnel with an address. */
function vpnActive(platform = process.platform) {
  const byName = () => Object.entries(os.networkInterfaces()).some(([name, list]) =>
    (TUNNEL.test(name) || VPN_NAME.test(name)) && (list || []).some((entry) => !entry.internal && entry.family === 'IPv4'));
  const ask = (file, args, find) => new Promise((resolve) =>
    execFile(file, args, { timeout: 3000 }, (failure, out) => resolve(failure ? byName() : TUNNEL.test(find(String(out)) || ''))));
  if (platform === 'darwin') return ask('/sbin/route', ['-n', 'get', 'default'], (out) => /interface:\s*(\S+)/.exec(out)?.[1]);
  if (platform === 'linux') return ask('ip', ['route', 'get', '1.1.1.1'], (out) => /\bdev\s+(\S+)/.exec(out)?.[1]);
  return Promise.resolve(byName());
}

module.exports = { planRequest, readOnlyRequest, webRequest, vpnActive, localAddress, readable };
