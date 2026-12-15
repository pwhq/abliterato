'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { createInterface } = require('node:readline');
const fs = require('node:fs/promises');
const { Client } = require('@modelcontextprotocol/client');
const { StdioClientTransport } = require('@modelcontextprotocol/client/stdio');

// Hold the MLX daemon's status reply until DELETE returns. A cancelled job must never start abimg.
async function cancelDuringProbe(url, socketPath, signal) {
  const daemon = createServer();
  let probe;
  try {
    daemon.listen(socketPath);
    await once(daemon, 'listening', { signal });
    const [[connection], response] = await Promise.all([
      once(daemon, 'connection', { signal }),
      fetch(url + '/v1/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'Cancel this fixture job' }),
        signal
      })
    ]);
    probe = connection;
    daemon.close();
    assert.equal(response.status, 202);
    const { id } = await response.json();
    const [request] = await once(probe, 'data', { signal });
    assert.equal(JSON.parse(request.toString()).cmd, 'status');
    const jobUrl = `${url}/v1/jobs/${id}`;
    assert.equal((await fetch(jobUrl, { method: 'DELETE', signal })).status, 200);
    probe.end('{"msg":"idle"}\n');
    const job = await (await fetch(jobUrl + '?wait=10', { signal })).json();
    assert.deepEqual([job.state, job.exit, job.images], ['cancelled', null, []]);
    assert.deepEqual(await fs.readdir(job.run_dir), []);
  } finally {
    probe?.destroy();
    if (daemon.listening) daemon.close();
  }
}

async function checkServer(executable, fixture, { version, runId, imageName, png, backend }) {
  const env = { ...fixture.env, ABLITERATO_BIND: '127.0.0.1', ABLITERATO_PORT: '0' };
  const child = spawn(executable, [], {
    env,
    cwd: fixture.home,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true
  });
  const exit = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const timeout = AbortSignal.timeout(20000);
  const started = new Promise((resolve, reject) => {
    lines.on('line', (line) => {
      const match = line.match(/^\s*(http:\/\/127\.0\.0\.1:\d+)\s/);
      if (match) resolve(match[1]);
    });
    timeout.addEventListener('abort', () => reject(new Error('Bundled HTTP server did not become ready')), {
      once: true
    });
  });
  try {
    const url = await Promise.race([
      started,
      exit.then(([code]) => {
        throw new Error(`Bundled server exited (${code})`);
      })
    ]);
    const get = (route) => fetch(url + route, { signal: timeout });
    const health = await (await get('/v1/health')).json();
    assert.equal(health.version, version);
    assert.equal(health.home, fixture.home);
    const api = await (await get('/openapi.json')).json();
    assert.equal(api.servers[0].url, url);
    assert.equal(api.paths['/v1/edit'].post['x-mcp-tool'], 'edit_image');
    const run = await (await get('/v1/runs/' + runId)).json();
    assert.equal(run.images[0].name, imageName);
    const image = await get(run.images[0].url);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), await fs.readFile(png));
    const mark = await get('/mark.png');
    assert.equal(mark.status, 200);
    assert.equal(
      Buffer.from(await mark.arrayBuffer())
        .subarray(1, 4)
        .toString(),
      'PNG'
    );
    if (backend === 'mlx') await cancelDuringProbe(url, fixture.env.ABIMG_SOCK, timeout);
  } finally {
    child.kill();
    lines.close();
    await exit;
  }

  const client = new Client({ name: 'package-qualification', version: '1' });
  const transport = new StdioClientTransport({
    command: executable,
    args: ['--stdio'],
    env,
    cwd: fixture.home,
    stderr: 'pipe'
  });
  try {
    await client.connect(transport, { timeout: 15000 });
    const tool = await client.callTool({ name: 'get_run', arguments: { run_id: runId } });
    assert.ok(!tool.isError);
    assert.equal(tool.structuredContent.id, runId);
    const result = await client.readResource({ uri: tool.structuredContent.images[0].resource });
    assert.deepEqual(Buffer.from(result.contents[0].blob, 'base64'), await fs.readFile(png));
  } finally {
    await client.close();
  }
}

module.exports = { checkServer };
