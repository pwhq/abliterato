// ELECTRON_RUN_AS_NODE=1 electron --test test/ : the assistant's approved web requests, against a local stand-in site
const test = require('node:test');
const assert = require('node:assert');
const dns = require('node:dns');
const http = require('node:http');
const net = require('node:net');
const { planRequest, webRequest, vpnActive, localAddress, readable } = require('../src/workspace/web');
const { toolCall, runTool, applyReview } = require('../src/workspace/tools');

test('a request is checked before it is shown: complete address, nothing on this computer or network', () => {
  assert.deepEqual(planRequest({ url: 'https://example.com/a?b=1' }), { url: 'https://example.com/a?b=1', method: 'GET' });
  assert.deepEqual(planRequest({ url: 'https://example.com', method: 'post', body: 'hi' }), { url: 'https://example.com/', method: 'POST', body: 'hi' });
  for (const url of ['http://localhost:4848/v1/health', 'http://127.0.0.1/', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://[::1]/', 'http://printer.local/', 'http://169.254.169.254/latest'])
    assert.throws(() => planRequest({ url }), /this computer or your own network/, url);
  assert.throws(() => planRequest({ url: 'example.com' }), /not a complete web address/);
  assert.throws(() => planRequest({ url: 'file:///etc/passwd' }), /https or http/);
  assert.throws(() => planRequest({ url: 'https://me:secret@example.com' }), /name and password/);
  assert.throws(() => planRequest({ url: 'https://example.com', method: 'TRACE' }), /not supported/);
  assert.throws(() => planRequest({ url: 'https://example.com', body: 'x' }), /cannot send anything/);
  assert.throws(() => planRequest({ url: 'https://example.com', method: 'POST', body: 'x'.repeat(8001) }), /8,000/);
  assert.ok(localAddress('100.64.0.1') && localAddress('::ffff:10.0.0.1') && localAddress('fd00::1') && !localAddress('93.184.216.34'));
});

test('a page comes back as readable text; redirects are followed and checked; local addresses are refused', async (t) => {
  const seen = [];
  const site = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push([req.method, req.url, body, req.headers.cookie]);
      if (req.url === '/disconnect') return req.socket.destroy();
      if (req.url === '/moved') { res.writeHead(302, { location: '/page' }); return res.end(); }
      if (req.url === '/away') { res.writeHead(302, { location: 'http://192.168.0.1/' }); return res.end(); }
      if (req.url === '/big') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('x'.repeat(700 * 1024)); }
      if (req.url === '/photo') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.alloc(64)); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>T</title><script>alert(1)</script></head><body><h1>Tide times</h1><p>High at 9 &amp; 21.</p></body></html>');
    });
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const base = `http://127.0.0.1:${site.address().port}`;
  const get = (path, extra = {}) => webRequest({ url: base + path, method: 'GET', ...extra }, { allow: '127.0.0.1' });
  assert.equal(await get('/page'), `Status 200 from ${base}/page\n\nTide times\nHigh at 9 & 21.`);
  assert.match(await get('/moved'), new RegExp(`^Status 200 from ${base}/page`));
  await assert.rejects(get('/away'), /this computer or your own network/);
  assert.match(await get('/big'), /long page, shortened/);
  assert.match(await get('/photo'), /a file of type image\/png, 64 bytes, which was not read/);
  assert.match(await webRequest({ url: base + '/form', method: 'POST', body: 'name=Ada' }, { allow: '127.0.0.1' }), /^Status 200/);
  assert.deepEqual(seen.at(-1), ['POST', '/form', 'name=Ada', undefined]);
  await assert.rejects(get('/disconnect', { method: 'POST', body: 'name=Ada' }), { uncertain: true });
  await assert.rejects(get('/away', { method: 'POST', body: 'name=Ada' }), { uncertain: true });
  const document = pathname => webRequest({ url: base + pathname, method: 'GET' }, { allow: '127.0.0.1', documentOnly: true });
  const before = seen.length;
  await assert.rejects(document('/moved'), /Request that address separately/);
  assert.deepEqual(seen.slice(before), [['GET', '/moved', '', undefined]]);
  const page = await document('/page');
  assert.equal(page.url, base + '/page');
  assert.match(page.html, /<h1>Tide times<\/h1>/);
  await assert.rejects(document('/photo'), /complete HTML page/);
  await assert.rejects(webRequest({ url: base + '/page', method: 'GET' }), /this computer or your own network/);
  assert.equal(readable('text/html', Buffer.from('<p>a</p><style>p{}</style><div>b</div>')), 'a\nb');
  assert.equal(typeof (await vpnActive()), 'boolean');
});

test('hostname requests use only the checked DNS answers in either socket lookup mode', async (t) => {
  const hosts = [];
  const site = http.createServer((req, res) => {
    hosts.push(req.headers.host);
    res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
    res.end('Hello');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const url = new URL(`http://site.test:${site.address().port}/`);
  const plan = planRequest({ url: url.href });
  const answers = [{ address: '127.0.0.1', family: 4 }];
  const lookup = t.mock.method(dns, 'lookup', (host, options, callback) => {
    assert.equal(host, url.hostname);
    assert.equal(options.all, true);
    process.nextTick(callback, null, answers);
  });
  const original = net.getDefaultAutoSelectFamily();
  t.after(() => net.setDefaultAutoSelectFamily(original));
  for (const auto of [true, false]) {
    net.setDefaultAutoSelectFamily(auto);
    assert.equal(await webRequest(plan, { allow: '127.0.0.1' }), `Status 200 from ${url.href}\n\nHello`);
  }
  answers.push({ address: '::1', family: 6 });
  await assert.rejects(webRequest(plan, { allow: '127.0.0.1' }), /this computer or your own network/);
  assert.equal(lookup.mock.callCount(), 3);
  assert.deepEqual(hosts, [url.host, url.host]);
});

test('going online is proposed for review, including from a scheduled task', async () => {
  const thread = { messages: [], routine: null };
  const proposal = await runTool({ name: 'web_request', arguments: { url: 'https://example.com/tides' } }, thread, {}, {});
  assert.deepEqual(proposal.review.request, { url: 'https://example.com/tides', method: 'GET' });
  assert.equal(proposal.review.label, 'Go online: read https://example.com/tides');
  const sent = await runTool({ name: 'web_request', arguments: { url: 'https://example.com/api', method: 'POST', body: 'q=1' } }, thread, {}, {});
  assert.deepEqual([sent.review.label, sent.review.text], ['Go online: POST https://example.com/api', 'q=1']);
  let made = null;
  assert.equal(await applyReview(proposal.review, thread, { web: async (request) => { made = request; return 'Status 200'; } }), 'Status 200');
  assert.deepEqual(made, proposal.review.request);
  const scheduled = await runTool({ name: 'web_request', arguments: { url: 'https://example.com' } }, thread, { scheduled: true }, {});
  assert.deepEqual(scheduled.review.request, { url: 'https://example.com/', method: 'GET' });
  await assert.rejects(applyReview(scheduled.review, { ...thread, task: { scheduled: true } }, {}), /Routines cannot go online/);
  await assert.rejects(runTool({ name: 'web_request', arguments: { url: 'http://localhost/' } }, thread, {}, {}), /this computer or your own network/);
});

test('only complete independent web calls can share a review, and every member is validated', async () => {
  const block = (name, args) => `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;
  const url = 'https://example.com/', read = block('web_request', { url });
  const body = 'literal "</tool_call><tool_call>" in a string';
  const post = block('web_request', { url, method: 'POST', body });
  const { call } = toolCall(`${read}\n${post}`);
  const { review } = await runTool(call, {}, {}, {});
  assert.deepEqual(review.requests, [{ url, method: 'GET' }, { url, method: 'POST', body }]);
  await assert.rejects(runTool(call, { chatMode: 'plan' }, {}, {}), /GET or HEAD/);
  const local = toolCall(read + block('web_request', { url: 'http://localhost/' }));
  await assert.rejects(runTool(local.call, {}, {}, {}), /this computer or your own network/);
  for (const tail of [block('read_file', { path: '.' }), post.slice(0, -1), 'trailing text', '<tool_call>{}</tool_call>'])
    assert.throws(() => toolCall(read + tail));
});
