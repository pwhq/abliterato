'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { Computer } = require('../src/workspace/computer');

test('approved HTML is inert in Chromium and a public link needs a fresh approved document',
  { skip: !process.env.ABLITERATO_TEST_COMPUTER && 'Requires the optional Docker image' }, async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'abl-computer-test-'));
    const computer = new Computer(home, randomUUID());
    try {
      await computer.ready();
      const signal = new AbortController().signal;
      const prepare = (name, args) => computer.prepare({ name, arguments: args }, signal);
      const copy = await prepare('computer_navigate', { url: 'https://fixture.example/doc#intro' });
      await computer.apply(copy.review, signal, async ({ url }) => ({ url, html: '<h1>Article</h1><a href="/next">Next</a><script>document.body.textContent="Script ran"</script>' }));
      const inspected = await prepare('computer_snapshot', {});
      assert.match(inspected.text, /Article/);
      assert.doesNotMatch(inspected.text, /Script ran/);
      const click = await prepare('computer_click', { snapshot: computer.view.snapshot, ref: 'e1' });
      assert.equal(click.review.request.url, 'https://fixture.example/next');
      await computer.apply(click.review, signal, async ({ url }) => ({ url, html: '<p>Second page</p>' }));
      assert.match((await prepare('computer_snapshot', {})).text, /Second page/);
      await assert.rejects(computer.apply(click.review, signal, () => assert.fail('Stale link fetched')), /changed/);
    } finally { await computer.close(); await fs.rm(home, { recursive: true, force: true }); }
  });
