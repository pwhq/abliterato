'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDev } = require('../src/dev');

test('source changes wait for an idle workspace and restart once, even if a new turn starts during debounce', (t) => {
  const events = new Map(), updates = [];
  t.mock.method(fs, 'watch', (dir, options, notify) => events.set(dir, notify));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const contents = { isDestroyed: () => false, reloadIgnoringCache: () => updates.push('reload') };
  let busy = true;
  const dev = createDev({ src: 'src', assets: 'assets', windows: () => [{ webContents: contents }],
    busy: () => busy, restart: () => updates.push('restart') });
  const change = (file) => events.get('src')('change', file);
  change(path.join('renderer', 'app.js'));
  t.mock.timers.tick(200);
  change(path.join('workspace', 'web.js'));
  t.mock.timers.tick(200);
  assert.deepEqual(updates, []);
  busy = false;
  dev.workspaceChanged();
  busy = true;
  t.mock.timers.tick(200);
  assert.deepEqual(updates, []);
  busy = false;
  dev.workspaceChanged();
  dev.workspaceChanged();
  t.mock.timers.tick(200);
  assert.deepEqual(updates, ['restart']);
});
