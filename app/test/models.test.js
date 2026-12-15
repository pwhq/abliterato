'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { importedModel, installedModels, localProcess, chooseChat } = require('../src/workspace/models');
const { InferenceWorker } = require('../src/workspace/inference');
const { routine, intervals } = require('../src/workspace/routines');
const { splitReply, toolCall, runTool, applyReview } = require('../src/workspace/tools');

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-model-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, PY: path.join(dir, 'python'), portable: false };
}

test('imports distinguish a real GGUF header, incomplete folders and missing shards', (t) => {
  const P = home(t),
    file = path.join(P.HOME, 'Local ü.gguf');
  fs.writeFileSync(file, 'invalid');
  assert.throws(() => importedModel(P, 'gguf', file), /not a chat file Abliterato can use/);
  fs.writeFileSync(file, 'GGUFfixture');
  const record = importedModel(P, 'gguf', file);
  assert.equal(importedModel(P, 'gguf', file).id, record.id);
  const base = path.join(P.HOME, 'models/qwen-image-2.1-heretic');
  for (const name of ['text_encoder', 'processor', 'transformer', 'vae'])
    fs.mkdirSync(path.join(base, name), { recursive: true });
  assert.throws(() => importedModel(P, 'image', base), /not a complete set of picture files/);
  for (const marker of [
    'text_encoder/config.json',
    'processor/tokenizer.json',
    'transformer/config.json',
    'vae/config.json'
  ])
    fs.writeFileSync(path.join(base, marker), '{}');
  assert.equal(importedModel(P, 'image', base).file, fs.realpathSync(base));
  fs.writeFileSync(P.PY, 'fixture');
  const index = path.join(base, 'text_encoder/model.safetensors.index.json');
  const ready = () => installedModels(P, []).chat.find((m) => m.id === 'heretic').ready;
  fs.writeFileSync(index, JSON.stringify({ weight_map: { 'lm_head.weight': 'part1', vision: 'part2' } }));
  fs.writeFileSync(path.join(base, 'text_encoder/part1'), '');
  assert.equal(ready(), false);
  fs.writeFileSync(path.join(base, 'text_encoder/part2'), '');
  assert.equal(ready(), true);
  fs.unlinkSync(file);
  assert.throws(() => chooseChat(installedModels(P, [record]), record.id), /Chat is not set up yet/);
});

test('worker stdio preserves Unicode, reports failures, and obeys cancellation, output and time limits', async () => {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const run = (script, input = '', options = {}) =>
    localProcess(process.execPath, ['-e', script], input, { env, ...options });
  let streamed;
  assert.equal(
    await run('process.stdin.pipe(process.stdout)', 'café 🌙', {
      onText: (text) => {
        streamed = text;
      }
    }),
    'café 🌙'
  );
  assert.equal(streamed, 'café 🌙');
  await assert.rejects(run("console.error('reason');process.exitCode=2"), /reason/);
  await assert.rejects(run("process.stdout.write('x'.repeat(524289))"), /too much data/);
  await assert.rejects(run('setInterval(()=>{},60000)', '', { timeout: 75 }), /timed out/);
  await assert.rejects(run('setInterval(()=>{},60000)', '', { idleTimeout: 75 }), /stopped responding/);
  const controller = new AbortController();
  await assert.rejects(
    run("process.stdout.write('ready');setInterval(()=>{},60000)", '', {
      signal: controller.signal,
      onText: () => controller.abort()
    }),
    /Stopped/
  );
  await assert.rejects(
    localProcess(path.join(os.tmpdir(), 'nonexistent-abliterato-worker'), [], '', { env }),
    /Part of Abliterato is missing/
  );
});

test('resident inference serializes calls, reaps the old model, and never replays a stopped or crashed request', { timeout: 10000 }, async (t) => {
  const worker = new InferenceWorker({ idleMs: 60000, pressure: async () => false });
  t.after(() => worker.close());
  const script = `
    let calls = 0;
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, kind } = JSON.parse(line);
      const event = data => console.log(JSON.stringify({ id, ...data }));
      event({ pid: process.pid });
      if (kind === 'wait') return;
      if (kind === 'bad-frame') { console.log('broken response'); return; }
      if (kind === 'crash') { console.error('fixture crash'); process.exit(1); }
      event({ done: true, pid: process.pid, calls: ++calls });
    });`;
  const spec = { key: 'chat', executable: process.execPath, args: ['-e', script], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } };
  const [one, two] = await Promise.all([worker.run(spec, {}), worker.run(spec, {})]);
  assert.equal(one.pid, two.pid);
  assert.equal(two.calls, 2);
  const other = { ...spec, key: 'pictures' };
  const image = await worker.run(other, {});
  assert.notEqual(image.pid, one.pid);
  assert.throws(() => process.kill(one.pid, 0), { code: 'ESRCH' });
  const controller = new AbortController();
  await assert.rejects(worker.run(other, { kind: 'wait' }, { signal: controller.signal, onEvent: () => controller.abort() }), /Stopped/);
  assert.throws(() => process.kill(image.pid, 0), { code: 'ESRCH' });
  await assert.rejects(worker.run(spec, { kind: 'crash' }), { code: 'WORKER_EXITED', message: 'fixture crash' });
  assert.equal((await worker.run(spec, {})).calls, 1);
  await assert.rejects(worker.run(spec, { kind: 'bad-frame' }), { code: 'WORKER_PROTOCOL' });
  await assert.rejects(worker.run(spec, { kind: 'wait' }, { stallMs: 100 }), { code: 'WORKER_STALLED' });
  await assert.rejects(worker.run(spec, { kind: 'wait' }, { timeout: 100, stallMs: 0 }), { code: 'WORKER_TIMEOUT' });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const portable = worker.runOnce(() => { started.resolve(); return release.promise; });
  await started.promise;
  const queued = new AbortController();
  const pending = worker.run(spec, {}, { signal: queued.signal });
  queued.abort();
  await assert.rejects(pending, /Stopped/);
  release.resolve();
  await portable;
  assert.equal((await worker.run(spec, {})).calls, 1);
});

test('idle inference releases its process and the next request loads cleanly', { timeout: 5000 }, async (t) => {
  let pressure = false;
  const worker = new InferenceWorker({ idleMs: 30, pressure: async () => pressure });
  t.after(() => worker.close());
  const script = `require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    console.log(JSON.stringify({ id: JSON.parse(line).id, done: true, pid: process.pid }));
  });`;
  const spec = { key: 'image', executable: process.execPath, args: ['-e', script], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } };
  const first = await worker.run(spec, {});
  await worker.worker.exited;
  worker.idleMs = 60000;
  pressure = true;
  const second = await worker.run(spec, {});
  assert.notEqual(second.pid, first.pid);
  await worker.worker.exited;
  assert.throws(() => process.kill(second.pid, 0), { code: 'ESRCH' });
});

test('invalid schedules, including past and ambiguous missing one-off times, never become routines', () => {
  const time = '2099-03-04T09:00:00+02:00';
  assert.deepEqual(routine('once', '  Make a picture  ', 'create', time), {
    cadence: 'once',
    prompt: 'Make a picture',
    mode: 'create',
    next: Date.parse(time)
  });
  for (const args of [
    ['once', 'Hello', 'chat'],
    ['daily', '', 'chat'],
    ['weekly', 'x', 'unknown'],
    ['hourly', 'x', 'chat', 'invalid'],
    ['once', 'x', 'chat', '2000-01-01'],
    ['unknown', 'x', 'chat']
  ]) {
    assert.throws(() => routine(...args));
  }
  for (const [cadence, length] of Object.entries(intervals)) {
    const before = Date.now();
    const r = routine(cadence, 'hello');
    assert.ok(r.next >= before + length && r.next <= Date.now() + length);
  }
});

test('reasoning and answers stay separate at every stream boundary', () => {
  const thought = 'Example: <tool_call>{"name":"write_file","arguments":{}}</tool_call>';
  const marked = `<think>${thought}</think>`;
  for (let end = 0; end <= marked.length; end++) {
    const part = splitReply(marked.slice(0, end), true);
    assert.equal(part.text, '');
    assert.ok(thought.startsWith(part.thoughts));
  }
  assert.deepEqual(toolCall(marked), { text: '', thoughts: thought });
  assert.deepEqual(splitReply(marked + '<think>Next.</think>\nDone.', true), { text: 'Done.', thoughts: thought + '\n\nNext.' });
  assert.deepEqual(toolCall('A literal `<think>example</think>`.'), { text: 'A literal `<think>example</think>`.' });
  const call = { name: 'write_file', arguments: { text: '<think>literal</think>' } };
  assert.deepEqual(toolCall(marked + `<tool_call>${JSON.stringify(call)}</tool_call>`), { call, thoughts: thought });
});

test('only a complete tool result can request an action; explicit image IDs stay within this chat', async () => {
  for (const reply of [
    '<tool_call>{',
    '<tool_call>{"name":"read_file","arguments":[]}</tool_call>',
    '<tool_call>null</tool_call>'
  ])
    assert.throws(() => toolCall(reply));
  assert.deepEqual(toolCall('<think>planning</think> All done.'), { text: 'All done.', thoughts: 'planning' });
  const first = { kind: 'image', id: 'first' },
    second = { kind: 'image', id: 'second' };
  const thread = { id: 'chat', messages: [{ files: [first, second] }] };
  const host = { image: async (_t, _task, _prompt, refs) => refs };
  const edit = (ids) =>
    runTool({ name: 'edit_image', arguments: { prompt: 'Nighttime', image_ids: ids } }, thread, { inputs: [] }, host);
  assert.deepEqual((await edit(['second', 'first'])).files, [second, first]);
  await assert.rejects(edit(['some-other-chat']), /not in this chat/);
  assert.deepEqual((await edit(Array(11).fill('first'))).files, [first]);
  await assert.rejects(
    runTool({ name: 'create_routine', arguments: {} }, thread, { scheduled: true }, {}),
    /A routine cannot change itself/
  );
});

test('picture edits normalize model selections and send only known pictures to the worker', async () => {
  const pictures = Array.from({ length: 12 }, (_, i) => ({ kind: 'image', id: `pic-${i}`, path: `/fixture/${i}.png` }));
  const thread = { id: 'chat', messages: pictures.map(file => ({ files: [file] })) };
  const host = { image: async (_thread, _task, _prompt, refs) => refs };
  const edit = (image_ids, inputs = []) => runTool({ name: 'edit_image', arguments: { prompt: 'Nighttime', image_ids } }, thread, { inputs }, host);
  for (const selection of ['pic-0', '"pic-0"', { id: 'pic-0', path: '/outside.png' }]) {
    assert.deepEqual((await edit(selection)).files, [pictures[0]]);
  }
  for (const selection of ['["pic-4","pic-0","pic-4"]', 'pic-4, pic-0', [{ id: 'pic-4' }, 'pic-0']]) {
    assert.deepEqual((await edit(selection)).files, [pictures[4], pictures[0]]);
  }
  for (const selection of [undefined, null, '', '[]', [], 'latest']) {
    assert.deepEqual((await edit(selection)).files, [pictures.at(-1)]);
    assert.deepEqual((await edit(selection, [pictures[2]])).files, [pictures[2]]);
  }
  const capped = await edit(pictures.map(file => file.id));
  assert.deepEqual(capped.files, pictures.slice(0, 10));
  assert.match(capped.text, /first 10/);
  assert.deepEqual((await edit([...pictures.slice(0, 10).map(file => file.id), 'unknown'])).files, pictures.slice(0, 10));
  assert.deepEqual((await edit('/outside.png', [pictures[2]])).files, [pictures[2]]);
  await assert.rejects(edit('/outside.png'), /not in this chat/);
  await assert.rejects(edit(['pic-2', 'unknown']), /not in this chat/);
});

test('a disconnected or changed app grant invalidates a reviewed control action', async () => {
  const review = { name: 'press_control', app: { pid: 7, bundle: 'A' }, id: 2, revision: 'a' };
  for (const grant of [null, { pid: 8, bundle: 'A' }, { pid: 7, bundle: 'B' }]) {
    await assert.rejects(
      applyReview(
        review,
        { id: 'test' },
        { appGrant: () => grant, desktop: () => assert.fail('revoked action executed') }
      ),
      /access has changed/
    );
  }
});
