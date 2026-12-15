// ELECTRON_RUN_AS_NODE=1 electron --test test/ : the first-run queue (small chat model first, then what the person chose)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { Onboarding } = require('../src/setup/onboarding');

const CATALOG = [
  { id: 'large', name: 'Large', memoryGB: 32, repo: 'test/large', file: { size: 700 } },
  { id: 'medium', name: 'Medium', memoryGB: 12, repo: 'test/medium', file: { size: 200 } },
  { id: 'small', name: 'Small', memoryGB: 8, repo: 'test/small', file: { size: 100 } },
];

function fixture(t, { memGB = 48, install, trial = async () => 'hello', pictureBytes = 0, pictureFailures = 0 } = {}) {
  // Exercise the real preflight against the same machine as the fixture's model catalog.
  t.mock.method(os, 'totalmem', () => memGB * 2 ** 30);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-ob-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const ready = new Set(), order = [], events = [];
  let saved = {}, pictures = false;
  const runtime = {
    readState: () => saved,
    writeState: (patch) => { saved = { ...saved, ...patch }; },
    status: async () => ({ ready: pictures, preflight: { ok: true, blockers: [], warnings: [] }, present: { total: 900, bytes: pictures ? 900 : pictureBytes }, totalBytes: 900,
      needBytes: pictures ? 0 : 900 - pictureBytes, state: { models: null }, repos: [], hosts: [] }),
    setupAll: async () => {
      order.push('pictures');
      if (pictureFailures > 0) { pictureFailures--; throw new Error('temporary setup failure'); }
      pictures = true;
      return { ready: true, reasons: [] };
    },
    cancel() {},
  };
  const chat = {
    catalog: CATALOG,
    trial,
    list: () => CATALOG.map((item) => ({ id: item.id, file: path.join(home, item.id), ready: ready.has(item.id), fits: memGB >= item.memoryGB })),
    install: async (id, signal, onProgress) => {
      order.push(id);
      if (install) await install(id, signal, order);
      onProgress({ doneBytes: 1, totalBytes: 1, bytesPerSec: 1 });
      ready.add(id);
    },
  };
  const make = (extra = {}) => new Onboarding({ HOME: home }, { runtime, chat, memGB, retryMs: 5, emit: (state) => events.push(state), ...extra });
  const idle = async (ob) => { while (ob.running) await new Promise((r) => setTimeout(r, 5)); };
  return { make, idle, order, events, ready, state: () => saved };
}

test('the small chat model comes first, then the chosen extras in order', async (t) => {
  const f = fixture(t), ob = f.make();
  const before = await ob.status();
  assert.deepEqual(before.stages.map((s) => [s.key, s.id, s.wanted]), [['starter', 'small', false], ['chat', 'large', false], ['pictures', undefined, false]]);
  assert.equal(before.stages[1].times, 7);
  assert.equal(before.chatReady, false);
  await ob.start();
  await ob.choose({ chat: true, pictures: true });
  await f.idle(ob);
  assert.deepEqual(f.order, ['small', 'large', 'pictures']);
  const after = await ob.status();
  assert.ok(after.chatReady && after.asked && after.stages.every((s) => s.ready));
  assert.deepEqual(f.state().onboarding, { starter: true, chat: 'large', pictures: true, asked: true, paused: false });
});

test('the bigger model is the best one that fits this computer, or none', async (t) => {
  const pick = async (memGB) => (await fixture(t, { memGB }).make().status()).stages.map((s) => s.id || s.key);
  assert.deepEqual(await pick(64), ['small', 'large', 'pictures']);
  assert.deepEqual(await pick(16), ['small', 'medium', 'pictures']);
  assert.deepEqual(await pick(8), ['small', 'pictures']);
});

test('installed files alone do not unlock chat; a successful offline retry does', async (t) => {
  let answer = '';
  const f = fixture(t, { trial: async () => answer }), ob = f.make();
  await ob.start();
  await f.idle(ob);
  assert.ok(f.ready.has('small'));
  assert.equal(ob.snapshot().chatReady, false);
  assert.equal(ob.snapshot().error.key, 'starter');
  assert.ok(f.events.some(s => s.checkingChat && !s.chatReady));
  answer = 'Hello';
  await ob.resume();
  await f.idle(ob);
  assert.equal(ob.snapshot().chatReady, true);
});

test('a working larger option does not replace the required small chat download', async (t) => {
  let trials = 0;
  const f = fixture(t, { trial: async () => { trials++; return 'hello'; } }), ob = f.make();
  f.ready.add('large');
  assert.equal((await ob.status()).chatReady, false);
  assert.equal(trials, 0);
  await ob.start();
  await f.idle(ob);
  assert.equal(trials, 1);
  assert.equal(ob.snapshot().chatReady, true);
});

test('nothing downloads until the person starts the required small chat', async (t) => {
  const f = fixture(t), ob = f.make();
  await ob.resumeSaved();
  await ob.choose({});
  await f.idle(ob);
  assert.deepEqual(f.order, []);
  assert.equal((await f.make().status()).asked, true);
});

test('a pause survives a restart; a plain quit resumes', async (t) => {
  let release;
  const f = fixture(t, { install: (id, signal) => new Promise((resolve, reject) => { release = resolve; signal.addEventListener('abort', () => reject(new Error('cancelled'))); }) });
  let ob = f.make();
  await ob.start();
  await ob.choose({ chat: true });
  ob.pause();
  await f.idle(ob);
  assert.deepEqual(f.order, ['small']);
  ob = f.make(); // next launch
  await ob.resumeSaved();
  assert.equal(ob.running, false);
  assert.equal((await ob.status()).paused, true);
  await ob.resume();
  while (!release) await new Promise((r) => setTimeout(r, 5));
  ob.stop(); // quit mid-download
  await f.idle(ob);
  assert.equal(f.state().onboarding.paused, false);
  release = null;
  ob = f.make();
  await ob.resumeSaved();
  assert.equal(ob.running, true);
  ob.stop();
  await f.idle(ob);
});

test('a lost connection waits and carries on; a damaged setup stops with a plain message', async (t) => {
  let failures = 2;
  const f = fixture(t, { install: async (id) => {
    if (id === 'small' && failures-- > 0) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    if (id === 'large') throw Object.assign(new Error('write failed'), { code: 'ENOSPC' });
  } });
  const ob = f.make();
  await ob.start();
  await ob.choose({ chat: true, pictures: true });
  await f.idle(ob);
  assert.deepEqual(f.order, ['small', 'small', 'small', 'large']);
  assert.ok(f.events.some((state) => state.waiting));
  const state = await ob.status();
  assert.equal(state.error.key, 'chat');
  assert.match(state.error.message, /ran out of free space/);
  assert.equal(state.chatReady, true);
});

test('unticking a download that is running stops it and moves on', async (t) => {
  let started;
  const f = fixture(t, { install: (id, signal) => id === 'large'
    ? new Promise((resolve, reject) => { started = true; signal.addEventListener('abort', () => reject(new Error('cancelled'))); })
    : Promise.resolve() });
  const ob = f.make();
  await ob.start();
  await ob.choose({ chat: true, pictures: true });
  while (!started) await new Promise((r) => setTimeout(r, 5));
  await ob.choose({ pictures: true });
  await f.idle(ob);
  assert.deepEqual(f.order, ['small', 'large', 'pictures']);
  const state = await ob.status();
  assert.deepEqual(state.stages.map((s) => [s.key, s.ready, s.wanted]), [['starter', true, true], ['chat', false, false], ['pictures', true, true]]);
});

test('a failed setup with all picture files downloaded can be reselected and retried', async (t) => {
  const f = fixture(t, { pictureBytes: 900, pictureFailures: 1 }), ob = f.make();
  await ob.choose({ pictures: true });
  await f.idle(ob);

  const before = await ob.status();
  const pictures = before.stages.find((stage) => stage.key === 'pictures');
  assert.deepEqual([pictures.doneBytes, pictures.bytes, pictures.ready, pictures.available], [900, 900, false, true]);
  assert.equal(before.error.key, 'pictures');

  await ob.choose({ pictures: true });
  await f.idle(ob);

  assert.deepEqual(f.order, ['pictures', 'pictures']);
  assert.equal((await ob.status()).stages.find((stage) => stage.key === 'pictures').ready, true);
  assert.equal(ob.snapshot().error, null);
});

test('with the VPN option on, nothing downloads until a VPN is connected', async (t) => {
  let vpn = false;
  const f = fixture(t), ob = f.make({ mayGoOnline: async () => vpn });
  await ob.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(f.order, []);
  assert.equal((await ob.status()).needsVpn, true);
  vpn = true;
  ob.wake();
  await f.idle(ob);
  assert.deepEqual(f.order, ['small']);
  assert.equal((await ob.status()).needsVpn, false);
});
