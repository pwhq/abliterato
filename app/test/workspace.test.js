'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Workspace } = require('../src/workspace/workspace');
const {
  folderGrant,
  locate,
  listFiles,
  findFiles,
  prepareChange,
  applyChange
} = require('../src/workspace/files');
const { chooseChat } = require('../src/workspace/models');
const { toolCall, systemPrompt } = require('../src/workspace/tools');

const action = (name, args) => `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;
test('computer access belongs to the main chat, and public pages always require one approval', async t => {
  const { space, thread } = fixture(t);
  const { runTool, applyReview } = require('../src/workspace/tools');
  const call = { name: 'computer_command', arguments: { command: 'pwd' } };
  const access = { driver: 'agent' };
  for (const context of [{}, { computer: { driver: 'person' } }, { computer: access, parentId: 'main' },
    { computer: access, task: { scheduled: true } }, { computer: access, chatMode: 'plan' }]) {
    await assert.rejects(runTool(call, context, context.task || {}, {}), /Computer|unavailable|read-only/);
    await assert.rejects(applyReview({ name: call.name }, context, {}), /computer|unavailable|Plan mode/);
  }
  thread.askBeforeEachStep = false;
  thread.allowedSites = ['https://example.org'];
  thread.computer = access;
  const request = { url: 'https://example.org/page', method: 'GET' };
  for (const name of ['computer_navigate', 'computer_click']) assert.equal(space.needsApproval(thread, {}, { name, request }), true);
  assert.doesNotMatch(systemPrompt({ ...thread, chatMode: 'plan' }, null, false), /computer_command\(command\)/);
});
function fixture(t, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'abliterato-workspace-'));
  const events = new EventEmitter();
  const host = {
    changed: () => events.emit('change'),
    appGrant: () => null,
    models: () => ({
      chat: [{ id: 'test', name: 'Fixture', kind: 'gguf', ready: true, fits: true }],
      image: [{ id: 'qwen' }]
    }),
    complete: async () => 'Local reply',
    ...extra
  };
  const space = new Workspace(home, host);
  t.after(() => {
    space.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  function until(predicate) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        events.off('change', check);
        reject(new Error(`Expected task transition: ${JSON.stringify(space.data.threads.map((chat) => ({ title: chat.title, parentId: chat.parentId, status: chat.task?.status, activity: chat.task?.activity })))}`));
      }, 4000);
      function check() {
        if (predicate()) {
          clearTimeout(timer);
          events.off('change', check);
          resolve();
        }
      }
      events.on('change', check);
      check();
    });
  }
  return { space, thread: space.data.threads[0], home, host, until, events };
}

test('questions release the worker, survive restart, and consume one answer without approving any action', async t => {
  const ask = action('ask_user', { questions: [
    { question: 'Which grouping?', options: [{ label: 'Date' }, { label: 'Project', recommended: true, description: 'Each project has its own files.' }] },
    { question: 'Which notes?', multiple: true, options: [{ label: 'Meetings' }, { label: 'Drafts' }] },
  ] });
  const { space, thread, home, host } = fixture(t);
  space.kick = () => {};
  const notifications = [];
  host.notify = (_chat, kind) => notifications.push(kind);
  host.complete = async () => ask;
  space.say(thread.id, 'Organize my notes');
  await space.pump();
  const { ticket, questions } = thread.task.question, taskId = thread.task.id;
  assert.equal(thread.task.status, 'question');
  assert.deepEqual(notifications, ['question']);
  assert.equal(questions[0].options[0].label, 'Project');
  assert.equal(space.active, null);
  assert.throws(() => space.decide(thread.id, ticket, true), /no longer pending/);
  assert.throws(() => space.answerQuestions(thread.id, ticket, [{selected: [0]}, {selected: [8]}]), /shown/);
  assert.throws(() => space.answerQuestions(thread.id, ticket, [{selected: [0, 1]}, {selected: []}]), /one answer/);
  assert.equal(thread.messages.length, 2);
  host.complete = async () => 'Other chat finished';
  const other = space.thread(space.newChat());
  space.say(other.id, 'Hello');
  await space.pump();
  assert.equal(other.task.status, 'done');
  space.close();
  const reopened = new Workspace(home, host);
  reopened.kick = () => {};
  t.after(() => reopened.close());
  const chat = reopened.thread(thread.id);
  assert.deepEqual(chat.task.question, { ticket, questions });
  assert.equal(chat.task.status, 'question');
  const answers = [{ selected: [0] }, { selected: [0, 1], text: 'Also include sketches' }];
  // A failed write leaves both the ticket and the transcript available for an exact retry.
  const persist = reopened.persist;
  reopened.persist = () => { throw new Error('Disk full'); };
  assert.throws(() => reopened.answerQuestions(chat.id, ticket, answers), /Disk full/);
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.task.status, 'question');
  reopened.persist = persist;
  assert.equal(reopened.answerQuestions(chat.id, ticket, answers), taskId);
  assert.throws(() => reopened.answerQuestions(chat.id, ticket, answers), /no longer waiting/);
  host.complete = async (_model, rows) => {
    assert.match(rows.at(-1).content, /Which grouping\?\nProject/);
    assert.match(rows.at(-1).content, /Meetings; Drafts; Also include sketches/);
    return action('create_routine', { cadence: 'daily', prompt: 'Check notes' });
  };
  await reopened.pump();
  assert.equal(chat.task.status, 'review', chat.task.activity);
  assert.equal(chat.task.id, taskId);
  assert.equal(chat.routine, null);
  assert.notEqual(chat.task.review.ticket, ticket);
  assert.equal(chat.messages.filter(m => m.questionAnswer === ticket).length, 1);
});

test('Plan can ask an open question and resume from the composer; stopped questions, helpers and routines cannot answer for the person', async t => {
  const { space, thread, host } = fixture(t);
  const { checkCall } = require('../src/workspace/plans');
  const { questionSet } = require('../src/workspace/questions');
  assert.throws(() => questionSet([{ question: 'How?', options: [{ label: 'A', recommended: true }] }]), /explanation/);
  for (const context of [{ parentId: 'parent' }, { task: { scheduled: true } }]) {
    assert.doesNotMatch(systemPrompt(context, null, false), /ask_user\(questions\)/);
    assert.throws(() => checkCall(context, context.task, 'ask_user', {}), /unavailable/);
  }
  space.kick = () => {};
  space.setChatMode(thread.id, 'plan');
  host.complete = async () => action('ask_user', { questions: [{ question: 'Which audience?' }] });
  space.say(thread.id, 'Plan a briefing');
  await space.pump();
  const { ticket } = thread.task.question;
  space.later(thread.id, 'A separate request');
  assert.equal(thread.task.status, 'question');
  space.answerQuestions(thread.id, ticket, { text: 'The design team' });
  assert.equal(thread.messages.at(-1).questionAnswer, ticket);
  host.complete = async (_model, rows) => {
    assert.equal(rows.at(-1).content, 'The design team');
    return action('propose_plan', { goal: 'A design briefing', steps: ['Draft the brief'] });
  };
  await space.pump();
  assert.ok(thread.messages.some(m => m.plan?.goal === 'A design briefing'));
  assert.equal(thread.task.prompt, 'A separate request');
  host.complete = async () => action('ask_user', { questions: [{ question: 'Which audience?' }] });
  await space.pump();
  const pending = thread.task.question.ticket;
  space.stop(thread.id);
  assert.throws(() => space.answerQuestions(thread.id, pending, {text: 'No longer relevant'}), /no longer waiting/);
});

test('chat references are selected, pinned on send, and readable after queuing and restart', async t => {
  const { readChatReference } = require('../src/workspace/chat-references');
  const { space, thread: source, home, host } = fixture(t);
  space.kick = () => {};
  space.say(source.id, 'The budget was 340 shells');
  await space.pump();
  const through = source.messages.at(-1).id, target = space.thread(space.newChat());
  const input = '  Revisit @Budget', mention = [{ id: source.id, start: 10, label: 'Budget', through: 'forged' }];
  space.later(target.id, input, false, mention);
  assert.equal(target.later[0].mentions[0].through, through);
  assert.equal(target.later[0].mentions[0].start, 8);
  space.say(source.id, 'New secret after the mention');
  await space.pump();
  space.close();
  const reopened = new Workspace(home, host);
  t.after(() => reopened.close());
  reopened.kick = () => {};
  const chat = reopened.thread(target.id), original = reopened.thread(source.id);
  reopened.next(chat, true);
  let calls = 0;
  host.complete = async (_model, rows) => {
    if (++calls === 1) {
      assert.match(rows[0].content, /read_chat_reference\(/);
      assert.ok(rows.at(-1).content.includes(`@Budget [reference_id: ${through}]`));
      return action('read_chat_reference', { reference_id: through });
    }
    assert.match(rows.at(-1).content, /340 shells/);
    assert.doesNotMatch(rows.at(-1).content, /New secret/);
    return 'Budget confirmed.';
  };
  await reopened.pump();
  assert.equal(chat.task.status, 'done', chat.task.activity);
  const read = (thread, reference_id) => readChatReference(reopened.data.threads, thread, { reference_id });
  assert.ok(read(chat).text.includes(through));
  assert.throws(() => read(chat, original.messages.at(-1).id), /Only chats mentioned/);
  assert.throws(() => read({ ...chat, parentId: 'parent' }, through), /Only chats mentioned/);
  assert.throws(() => read({ ...chat, task: {scheduled: true} }, through), /Only chats mentioned/);
  assert.throws(() => reopened.say(chat.id, '@Unselected', [{ id: source.id, label: 'Budget', start: 0 }]), /mention changed/);
  assert.throws(() => reopened.say(chat.id, '@Self', [{ id: chat.id, label: 'Self', start: 0 }]), /no longer available/);
  original.messages = original.messages.slice(0, 1);
  assert.throws(() => read(chat, through), /rewound/);
  await reopened.remove(original.id);
  assert.throws(() => read(chat, through), /no longer available/);
});

test('context compaction rolls older decisions forward, keeps recent tool pairs and retries only inference', async (t) => {
  const attempts = [], summaries = [];
  const { space, thread, host } = fixture(t);
  space.kick = () => {}; // Drive each scheduler pass explicitly.
  const add = (role, text, extra) => thread.messages.push({ id: randomUUID(), role, text, ...extra });
  add('user', 'Always use cobalt for the cover.');
  for (let i = 0; i < 40; i++) add('assistant', `Historical reply ${i}: ` + 'detail '.repeat(50));
  const call = { name: 'read_file', arguments: { path: 'cover.txt' } };
  add('action', 'Existing caption', { tool: call.name, call });
  const measured = [];
  host.countTokens = async (_model, rows) => {
    measured.push(rows.length);
    return rows.length > 16 ? 16000 : 1000;
  };
  host.complete = async (_model, rows, _signal, _text, _phase, _id, options) => {
    if (rows[0].content.startsWith('Write a concise handoff')) {
      summaries.push(rows[1].content);
      assert.match(rows[1].content, /cobalt/);
      return '<think>private reasoning</think>Use cobalt for the cover.';
    }
    attempts.push(rows);
    if (options.compactAt) throw Object.assign(new Error('too long'), { code: 'CONTEXT_OVERFLOW' });
    assert.ok(rows.some(row => row.content.startsWith('Summary of the earlier conversation') && row.content.includes('cobalt')));
    assert.ok(!rows.some(row => row.content.includes('private reasoning')));
    return 'Finished.';
  };
  const request = 'Latest exact request ' + 'λ'.repeat(14900);
  space.say(thread.id, request);
  await space.pump();
  assert.equal(thread.task.status, 'done', thread.task.activity);
  assert.equal(thread.task.steps, 1);
  assert.ok(measured[0] > 16 && measured.at(-1) <= 16);
  assert.ok(attempts[0].some(row => row.content === 'Always use cobalt for the cover.')); // beyond the former 32-row cutoff
  assert.ok(!attempts[1].some(row => row.content === 'Always use cobalt for the cover.'));
  assert.equal(attempts[1].at(-1).content, request);
  assert.deepEqual(attempts[1].slice(-3, -1).map(row => row.content), [action('read_file', call.arguments), 'Result of read_file: Existing caption']);
  assert.ok(!summaries[0].includes('Latest exact request'));
  space.say(thread.id, 'Continue');
  await space.pump();
  assert.equal(thread.task.status, 'done', thread.task.activity);
  assert.equal(summaries.length, 2);
  assert.match(summaries[1], /Previous summary:\nUse cobalt/);
  assert.ok(!summaries[1].includes('Historical reply 0:'));
  assert.equal(thread.messages.filter(m => m.role === 'action').length, 1);
  assert.equal(thread.messages[0].text, 'Always use cobalt for the cover.');
  host.complete = async (_model, rows) => {
    if (rows[0].content.startsWith('Write a concise handoff')) return 'Use cobalt.';
    attempts.push(rows);
    throw Object.assign(new Error('Still too large'), { code: 'CONTEXT_OVERFLOW' });
  };
  space.say(thread.id, 'One more');
  await space.pump();
  assert.equal(attempts.length, 6); // two inference attempts per request, including the failed one
  assert.equal(thread.task.status, 'error');
  assert.match(thread.task.activity, /Still too large/);
});

test('manual compaction coalesces with auto off, preserves approvals, and never leaks future decisions into a fork or rewind', async (t) => {
  let summaries = 0;
  const { space, thread, host } = fixture(t);
  space.kick = () => {};
  space.setAutoCompact(false);
  space.say(thread.id, 'First request');
  await space.pump();
  const earlier = thread.messages[0].id;
  space.say(thread.id, 'Future decision: cobalt.');
  await space.pump();
  host.complete = async (_model, rows) => {
    if (!rows[0].content.startsWith('Write a concise handoff')) return action('create_routine', { prompt: 'Check the cover', cadence: 'daily' });
    summaries++;
    assert.match(rows[1].content, /future decision/i);
    return 'The future decision was cobalt.';
  };
  space.say(thread.id, 'Remind me tomorrow.');
  await space.pump();
  assert.equal(thread.task.status, 'review');
  const ticket = thread.task.review.ticket;
  space.requestCompaction(thread.id);
  space.say(thread.id, '/compact');
  await space.pump();
  assert.equal(summaries, 1);
  assert.equal(thread.checkpoint.summary, 'The future decision was cobalt.');
  assert.equal(thread.task.review.ticket, ticket);
  assert.equal(thread.routine, null);
  assert.equal(thread.messages.filter(m => m.text === '/compact').length, 0);
  space.decide(thread.id, ticket, false);
  const fork = space.thread(space.branch(thread.id, earlier));
  assert.equal(fork.checkpoint, null);
  const full = space.thread(space.branch(thread.id));
  assert.ok(full.messages.some(m => m.id === full.checkpoint.through));
  assert.equal(full.checkpoint.summary, thread.checkpoint.summary);
  await space.undoRequest(thread.id, earlier);
  assert.equal(thread.checkpoint, null);
  assert.equal(thread.messages.length, 0);
});

test('an idle summary is held until needed and a newer request stays outside the checkpoint', async (t) => {
  const { space, thread, host } = fixture(t);
  space.kick = () => {};
  let summaries = 0, replies = 0;
  host.complete = async (_model, rows, _signal, _text, _phase, _id, options) => {
    if (rows[0].content.startsWith('Write a concise handoff')) { summaries++; return 'The earlier decision was cobalt.'; }
    if (rows.at(-1).content === 'Remember cobalt') { options.onUsage(8000); return 'Remembered.'; }
    replies++;
    if (options.compactAt) throw Object.assign(new Error('near limit'), { code: 'CONTEXT_OVERFLOW' });
    assert.equal(rows.at(-1).content, 'New request');
    return 'Finished.';
  };
  space.say(thread.id, 'Remember cobalt');
  await space.pump();
  await space.pump(); // idle generation
  assert.equal(summaries, 1);
  assert.equal(thread.checkpoint, undefined);
  const covered = thread.messages.at(-1).id;
  space.say(thread.id, 'New request');
  await space.pump();
  assert.equal(thread.task.status, 'done');
  assert.equal(thread.checkpoint.through, covered);
  assert.equal(summaries, 1);
  assert.equal(replies, 2);
});

test('manual compaction precedes queued inference; a bad summary cannot run a tool or replace the last checkpoint', async (t) => {
  const { space, thread, host } = fixture(t);
  space.kick = () => {};
  space.setAutoCompact(false);
  space.say(thread.id, 'Remember the first decision');
  await space.pump();
  space.requestCompaction(thread.id);
  space.say(thread.id, 'Waiting request');
  const calls = [];
  host.complete = async (_model, rows, _signal, _text, _phase, _id, options) => {
    if (rows[0].content.startsWith('Write a concise handoff')) {
      calls.push('summary');
      assert.ok(!rows[1].content.includes('Waiting request'));
      return 'The first decision was saved.';
    }
    assert.equal(options.compactAt, 0);
    assert.equal(rows.at(-1).content, 'Waiting request');
    calls.push('reply');
    return 'Done';
  };
  await space.pump();
  assert.equal(thread.task.status, 'queued');
  await space.pump();
  assert.deepEqual(calls, ['summary', 'reply']);
  const installed = thread.checkpoint;
  host.complete = async () => action('create_routine', { prompt: 'Do not run this', cadence: 'daily' });
  space.requestCompaction(thread.id);
  await space.pump();
  assert.equal(thread.checkpoint, installed);
  assert.equal(thread.routine, null);
  assert.match(thread.messages.at(-1).text, /Could not compact/);
  let attempts = 0;
  host.complete = async () => { attempts++; throw Object.assign(new Error('too long'), { code: 'CONTEXT_OVERFLOW' }); };
  space.say(thread.id, 'Oversized input with auto off');
  await space.pump();
  assert.equal(attempts, 1);
  assert.equal(thread.task.status, 'error');
});

test('a web review holds the whole group and a restart sends only the approved remainder', async t => {
  const requests = [{ url: 'https://tides.test/a', method: 'GET' }, { url: 'https://tides.test/b', method: 'POST', body: 'place=Porto' }];
  const batch = requests.map(request => action('web_request', request)).join('\n');
  const sent = [];
  const { space, thread, home, host } = fixture(t, {
    complete: async (_model, messages) => messages.at(-1).content.startsWith('Result of') ? 'Done' : batch,
    web: async request => { sent.push(request); return `Result for ${request.url}`; }
  });
  space.kick = () => {};
  space.allowSite(thread.id, requests[0]); // The permitted read must still wait for the POST.
  space.say(thread.id, 'Compare tides');
  await space.pump();
  assert.deepEqual(space.reviewForDisplay(thread).requests, requests);
  const declined = thread.task.review.ticket;
  assert.throws(() => space.decide(thread.id, declined, true, true));
  space.decide(thread.id, declined, false);
  assert.deepEqual(sent, []);

  space.say(thread.id, 'Compare tides again');
  await space.pump();
  assert.throws(() => space.decide(thread.id, declined, true), /no longer pending/);
  space.decide(thread.id, thread.task.review.ticket, true);
  await space.pump();
  assert.deepEqual(sent, requests.slice(0, 1));
  space.close();
  const reopened = new Workspace(home, host);
  reopened.kick = () => {};
  t.after(() => reopened.close());
  await reopened.pump();
  const chat = reopened.thread(thread.id);
  assert.equal(chat.task.status, 'done');
  assert.deepEqual(sent, requests);
  assert.deepEqual(chat.messages.filter(m => m.tool === 'web_request').map(m => [m.call.arguments, m.text, m.decision]),
    requests.map(request => [request, `Result for ${request.url}`, 'approved']));
});

test('removing site permission stops the unsent part of an automatic web group', async t => {
  const requests = ['a', 'b', 'c'].map(page => ({ url: `https://tides.test/${page}`, method: 'GET' }));
  const sent = [];
  const { space, thread } = fixture(t, {
    complete: async () => requests.map(request => action('web_request', request)).join('\n'),
    web: async request => { sent.push(request); return 'High tide'; }
  });
  space.kick = () => {};
  const site = space.allowSite(thread.id, requests[0]);
  space.say(thread.id, 'Compare tides');
  await space.pump();
  await space.pump();
  assert.equal(thread.messages.at(-1).decision, 'automatic');
  space.removeAllowedSite(thread.id, site);
  await space.pump();
  assert.deepEqual(thread.task.review.requests, requests.slice(1));
  space.decide(thread.id, thread.task.review.ticket, false);
  assert.deepEqual(sent, requests.slice(0, 1));
  assert.deepEqual(thread.messages.at(-1).call.arguments.requests, requests.slice(1));
});

test('Approve All for web covers eligible pending helper and parent requests, with one grant per chat', async t => {
  const requests = [{ url: 'https://tides.test/current' }, { url: 'https://ports.test/lookup', method: 'POST', body: 'port=Porto' }];
  const batch = requests.map(request => action('web_request', request)).join('\n');
  const { space, thread, home, host } = fixture(t, {
    complete: async (_model, messages) => messages.at(-1).content.startsWith('Compare tides') ? batch : 'Done',
    web: async request => `Read ${request.url}`
  });
  space.kick = () => {};
  space.say(thread.id, 'Compare tides');
  await space.pump();
  assert.throws(() => space.decide(thread.id, thread.task.review.ticket, true, 'tool'), /Approve one step/);
  space.decide(thread.id, thread.task.review.ticket, true);
  await space.pump();
  await space.pump();

  const child = space.thread(space.startHelper(thread, thread.task, { title: 'Compare', brief: 'Compare tides elsewhere' }).helperId);
  await space.pump();
  space.say(thread.id, 'Compare tides again');
  await space.pump();
  const review = child.task.review;
  for (const key of ['goalId', 'planId']) {
    thread.task[key] = 'protected';
    assert.equal(space.reviewForDisplay(child).canApproveAll, false);
    assert.throws(() => space.reviewHelper(thread.id, child.id, review.ticket, true, 'tool'), /individual approval/);
    delete thread.task[key];
  }
  assert.equal(space.reviewForDisplay(child).canApproveAll, true);
  space.reviewHelper(thread.id, child.id, review.ticket, true, 'tool');
  assert.equal(child.task.status, 'queued');
  assert.equal(thread.task.status, 'queued');

  space.close();
  const reopened = new Workspace(home, host);
  t.after(() => reopened.close());
  reopened.kick = () => {};
  const chat = reopened.thread(thread.id);
  for (const t of [chat, reopened.thread(child.id)]) {
    const context = reopened.context(t);
    assert.equal(reopened.needsApproval(context, t.task, review), false);
    for (const restricted of [{ goalId: 'goal' }, { planId: 'plan' }, { chatMode: 'plan' }, { scheduled: true }])
      assert.equal(reopened.needsApproval(context, restricted, review), true);
  }
  for (const id of [reopened.newChat(), reopened.branch(chat.id, chat.messages[0].id)])
    assert.equal(reopened.needsApproval(reopened.thread(id), {}, review), true);
});

test('Plan restricts direct calls, helper calls, image tasks, restored approvals and routines', async (t) => {
  const calls = [action('write_file', { path: 'notes.txt', text: 'changed' }), action('web_request', { url: 'https://example.test/', method: 'POST', body: 'x' }),
    action('create_image', { prompt: 'draw' }), action('read_file', { path: 'notes.txt' }), action('propose_plan', { goal: 'Organize', steps: ['File the notes'] })];
  const prompts = [];
  const { space, thread, home, until } = fixture(t, { complete: async (_model, messages) => { prompts.push(messages[0].content); return calls.shift(); } });
  const root = fs.mkdtempSync(path.join(home, 'notes-'));
  const file = path.join(root, 'notes.txt');
  fs.writeFileSync(file, 'original');
  thread.folder = folderGrant(root, []);
  space.setRoutine(thread.id, 'daily', 'Update notes', 'chat');
  space.setChatMode(thread.id, 'plan');
  const next = thread.routine.next;
  space.tick(next + 1);
  assert.equal(thread.routine.next, next);
  assert.throws(() => space.enqueue(thread.id, 'Draw', 'create'), /Plan mode/);
  space.say(thread.id, 'Plan my notes');
  await until(() => thread.task.status === 'done');
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  assert.ok(prompts.every(p => !p.includes('write_file(') && !p.includes('create_image(') && p.includes('propose_plan(')));
  assert.equal(thread.messages.filter(m => /Plan mode/.test(m.text) && m.role === 'action').length, 3);
  assert.equal(thread.messages.find(m => m.tool === 'read_file').text, 'original');
  assert.equal(thread.messages.at(-1).revision, 1);
  const child = space.thread(space.startHelper(thread, thread.task, { title: 'Check', brief: 'Research' }).helperId);
  assert.equal(child.chatMode, 'plan');
  const { runTool } = require('../src/workspace/tools');
  await assert.rejects(runTool({ name: 'write_file', arguments: { path: 'notes.txt', text: 'changed' } }, space.context(child), child.task, {}), /Plan mode/);
  child.task.status = 'review';
  child.task.review = { name: 'web_request', ticket: 'old', request: { method: 'DELETE', url: 'https://example.test/' } };
  assert.throws(() => space.reviewHelper(thread.id, child.id, 'old', true), /GET or HEAD/);
  assert.throws(() => space.setChatMode(thread.id, 'chat'), /Stop/);
  space.setChatMode(thread.id, 'chat', true);
  assert.equal(child.task.status, 'stopped');
});

test('a model can offer Plan mode once, and accepting it restarts the request as planning only', async (t) => {
  const replies = [
    action('suggest_plan_mode', { reason: 'This request spans several dependent steps, so a reviewed plan may help.' }),
    action('propose_plan', { goal: 'Complete the multi-step request', steps: ['Inspect the current state', 'Make the requested changes', 'Verify the result'] })
  ];
  let calls = 0;
  const { space, thread, until } = fixture(t, { complete: async () => {
    calls++;
    const reply = replies.shift();
    if (!reply) throw new Error('Unexpected extra model turn.');
    return reply;
  } });
  const original = 'Help me decide how to reorganize the project.';
  const prompt = systemPrompt(space.context(thread), null, false);
  assert.match(prompt, /suggest_plan_mode/);
  assert.match(prompt, /consequential choice of approach/);
  space.say(thread.id, original);
  await until(() => ['done', 'error'].includes(thread.task.status));
  assert.equal(thread.task.status, 'done', thread.task.activity);
  assert.equal(calls, 1);

  const suggestion = thread.messages.find((item) => item.planModeSuggestion);
  assert.equal(suggestion.planModeSuggestion.state, 'available');
  assert.equal(suggestion.planModeSuggestion.sourceMessageId, thread.messages.find((item) => item.role === 'user').id);
  assert.equal(thread.task.planModeSuggested, true);
  assert.equal(thread.messages.filter((item) => item.role === 'user').length, 1);

  space.acceptPlanSuggestion(thread.id, suggestion.id);
  assert.equal(thread.chatMode, 'plan');
  assert.equal(thread.task.chatMode, 'plan');
  assert.equal(thread.task.planModeUsed, true);
  assert.doesNotMatch(systemPrompt(space.context(thread), null, false), /suggest_plan_mode/);
  await until(() => thread.task.status === 'done');
  assert.equal(calls, 2);
  assert.equal(thread.messages.filter((item) => item.role === 'user').length, 1);
  assert.deepEqual(thread.messages.findLast((item) => item.plan).plan.steps, ['Inspect the current state', 'Make the requested changes', 'Verify the result']);
  assert.equal(thread.messages.filter((item) => item.planModeSuggestion).length, 1);
  assert.throws(() => space.acceptPlanSuggestion(thread.id, suggestion.id), /no longer available/);
});

test('Plan-mode suggestions are unavailable after a task has begun taking actions', () => {
  const { checkCall } = require('../src/workspace/plans');
  const thread = { chatMode: 'chat', task: { steps: 2 } };
  assert.doesNotMatch(systemPrompt(thread, null, false), /suggest_plan_mode/);
  assert.throws(() => checkCall(thread, thread.task, 'suggest_plan_mode', { reason: 'Plan it' }), /unavailable/);
  assert.throws(() => checkCall({ chatMode: 'chat' }, { steps: 1, planModeUsed: true }, 'suggest_plan_mode', { reason: 'Plan it' }), /unavailable/);
});

test('a Plan mode suggestion can be dismissed and cannot later restart its request', async (t) => {
  const { space, thread, until } = fixture(t, {
    complete: async () => action('suggest_plan_mode', { reason: 'This request has several parts.' })
  });
  space.say(thread.id, 'Coordinate the multi-step launch');
  await until(() => thread.task.status === 'done');
  const suggestion = thread.messages.find((item) => item.planModeSuggestion);
  assert.equal(space.dismissPlanSuggestion(thread.id, suggestion.id), true);
  assert.equal(suggestion.planModeSuggestion.state, 'dismissed');
  assert.equal(space.dismissPlanSuggestion(thread.id, suggestion.id), false);
  assert.throws(() => space.acceptPlanSuggestion(thread.id, suggestion.id), /no longer available/);
});

test('only the latest reviewed revision runs, once, with step approvals, even across a restart', async (t) => {
  const draft = { goal: 'Organize notes', steps: ['Save notes'] };
  const { space, thread, home, host, until } = fixture(t, { complete: async () => action('propose_plan', draft) });
  const id = thread.id;
  thread.folder = folderGrant(fs.mkdtempSync(path.join(home, 'notes-')), []);
  space.setChatMode(id, 'plan');
  space.say(id, 'Organize these notes');
  await until(() => thread.task.status === 'done');
  const v1 = thread.messages.at(-1).id;
  const v2 = space.editPlan(id, v1, { ...draft, goals: ['Save the notes in approved.txt'], steps: ['Save only approved.txt', 'Summarize the result'] });
  assert.throws(() => space.startPlan(id, v1), /latest plan/);
  assert.throws(() => space.editPlan(id, v1, draft), /latest revision/);
  space.close();
  const reopened = new Workspace(home, host);
  t.after(() => reopened.close());
  const chat = reopened.thread(id), item = chat.messages.at(-1);
  assert.equal(chat.chatMode, 'plan');
  assert.equal(item.id, v2);
  let responses = 0;
  host.complete = async (_model, messages) => {
    if (messages[0].content.startsWith('Extract the requested')) return JSON.stringify({ goals: [{ title: 'Save the notes in approved.txt', proof: 'saved_file' }] });
    if (messages[0].content.startsWith('You are the independent')) {
      const { records } = JSON.parse(messages.at(-1).content);
      const saved = records.find(row => row.tool === 'read_file' && row.text === 'approved');
      return JSON.stringify({ goals: [{ status: 'reached', note: 'Verified the saved notes.', evidence: saved.id }] });
    }
    assert.match(messages[1].content, /Approved revision 2[\s\S]+Save only approved\.txt/);
    responses++;
    if (responses === 1) return action('write_file', { path: 'approved.txt', text: 'approved' });
    return action('finish_plan_step', { step: responses - 1, status: 'done', summary: 'Verified step ' + (responses - 1) });
  };
  const started = reopened.startPlan(id, v2);
  assert.equal(reopened.startPlan(id, v2), started);
  await until(() => chat.task.status === 'review');
  assert.equal(fs.existsSync(path.join(chat.folder.root, 'approved.txt')), false);
  reopened.decide(id, chat.task.review.ticket, true);
  await until(() => chat.task.status === 'done');
  assert.equal(fs.readFileSync(path.join(chat.folder.root, 'approved.txt'), 'utf8'), 'approved');
  assert.deepEqual(item.execution.completed, ['Verified step 1', 'Verified step 2']);
  assert.equal(item.execution.status, 'done');
  assert.equal(reopened.startPlan(id, v2), started);
  const copy = reopened.thread(reopened.clone(id));
  assert.equal(copy.messages.findLast(m => m.plan).execution, undefined);
});

test('a queued plan stays read-only, and restarting cannot turn an unconfirmed external action into another request', async (t) => {
  const { space, thread, home, host, until } = fixture(t, { complete: async () => action('web_request', { url: 'https://example.test/' }) });
  const id = thread.id;
  space.setChatMode(id, 'plan');
  space.later(id, 'Research a draft');
  space.setChatMode(id, 'chat');
  space.drain();
  assert.equal(thread.task, null);
  space.setChatMode(id, 'plan');
  space.next(thread);
  await until(() => thread.task.status === 'review');
  assert.equal(thread.task.chatMode, 'plan');
  assert.equal(thread.task.review.request.method, 'GET');
  assert.throws(() => space.setChatMode(id, 'chat'), /Stop/);
  space.decide(id, thread.task.review.ticket, false);
  assert.equal(thread.task.status, 'stopped');
  const item = space.addPlan(thread, { goal: 'Review', steps: ['Read the page'] }, 'assistant');
  let issued = 0;
  host.web = async () => { issued++; return 'Read the page'; };
  space.startPlan(id, item.id);
  await until(() => thread.task.status === 'review');
  thread.task.inFlight = { kind: 'approved-action', call: thread.task.call };
  thread.task.status = 'working';
  space.persist(thread);
  // Simulate loss of the process, without its normal graceful shutdown handler.
  space.closed = true;
  space.db.close();
  const second = new Workspace(home, host);
  try {
    const recovered = second.thread(id);
    assert.equal(recovered.task.status, 'error');
    assert.equal(recovered.messages.find(m => m.id === item.id).execution.status, 'error');
    assert.match(recovered.task.activity, /cannot confirm/);
    assert.equal(second.startPlan(id, item.id), recovered.task.id);
    await second.pump();
    assert.equal(issued, 0);
  } finally { second.close(); }
});

test('ordinary multipart chat continues after premature answers and ties each goal to an observed result', async (t) => {
  let turn = 0, checks = 0;
  const { space, thread, home, until } = fixture(t, { complete: async (_model, messages) => {
    const system = messages[0].content;
    if (system.startsWith('Extract the requested end results')) return JSON.stringify({ goals: [
      { title: 'List the decisions', proof: 'answer' }, { title: 'Save both decisions to notes.txt', proof: 'answer' }
    ] });
    if (system.startsWith('You are the independent goal reviewer')) {
      const { records } = JSON.parse(messages.at(-1).content);
      const reply = records.find(row => row.text === 'Decisions: send the brief; move the meeting.');
      const saved = records.findLast(row => row.tool === 'read_file');
      const both = saved?.text === 'Send the brief. Move the meeting.';
      checks++;
      return JSON.stringify({ goals: [
        { status: 'reached', note: 'Two decisions listed.', evidence: reply.id },
        { status: !saved || both ? 'reached' : 'open', note: both ? 'Both decisions are in the file.' : 'The meeting decision is missing.', evidence: saved?.id || reply.id }
      ], next: 'Save both decisions and check the file.' });
    }
    return ['Decisions: send the brief; move the meeting.', action('write_file', { path: 'notes.txt', text: 'Send the brief.' }),
      'All finished.', action('write_file', { path: 'notes.txt', text: 'Send the brief. Move the meeting.' }), 'Both decisions are saved.'][turn++];
  } });
  thread.folder = folderGrant(home, []);
  space.say(thread.id, 'List the decisions and save both to notes.txt');
  await until(() => thread.task.status === 'review');
  const run = thread.messages.find(m => m.goalRun).goalRun;
  assert.deepEqual(run.items.map(g => g.status), ['reached', 'open']);
  assert.equal(fs.existsSync(path.join(home, 'notes.txt')), false);
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task.status === 'review');
  assert.equal(run.items[1].note, 'The meeting decision is missing.');
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task.status === 'done');
  assert.equal(checks, 3);
  assert.equal(run.status, 'done');
  assert.equal(thread.messages.find(m => m.id === run.items[1].evidence).text, 'Send the brief. Move the meeting.');
});

test('a conjunction in a single request does not create a goal card, and simple questions take one turn', async (t) => {
  let calls = 0;
  const { space, thread, until } = fixture(t, { complete: async (_model, rows) => {
    calls++;
    if (rows[0].content.startsWith('Extract the requested')) return JSON.stringify({ goals: [{ title: 'Compare two colors', proof: 'answer' }] });
    return 'One answer.';
  } });
  space.say(thread.id, 'What is teal?');
  await until(() => thread.task.status === 'done');
  assert.equal(calls, 1);
  space.say(thread.id, 'Compare teal and blue');
  await until(() => thread.task.status === 'done');
  assert.equal(calls, 3);
  assert.ok(thread.messages.every(m => !m.goalRun));
});

test('completing the last plan step continues into goal verification and repairs a missing deliverable', async (t) => {
  const { space, thread, home, until } = fixture(t, { complete: async (_model, rows) => {
    const system = rows[0].content;
    if (system.startsWith('Extract the requested')) return JSON.stringify({ goals: [{ title: 'Save the note to notes.txt', proof: 'saved_file' }] });
    if (system.startsWith('You are the independent')) {
      const { records } = JSON.parse(rows.at(-1).content);
      const saved = records.find(row => row.tool === 'read_file' && row.text === 'Ready');
      return JSON.stringify({ goals: [{ status: 'reached', note: 'The note is saved.', evidence: saved?.id || 1 }] });
    }
    if (system.includes('finish_plan_step(step,')) return action('finish_plan_step', { step: 1, status: 'done', summary: 'Saved the note.' });
    return rows.at(-1).content === 'Result of read_file: Ready' ? 'Ready is saved.' : action('write_file', { path: 'notes.txt', text: 'Ready' });
  } });
  space.setChatMode(thread.id, 'plan');
  thread.folder = folderGrant(home, []);
  const item = space.addPlan(thread, { goal: 'Prepare the note', goals: ['Save the note to notes.txt'], steps: ['Write the note'] }, 'assistant');
  space.startPlan(thread.id, item.id);
  await until(() => thread.task.status === 'review');
  const run = thread.messages.find(m => m.goalRun).goalRun;
  assert.deepEqual(item.execution.completed, ['Saved the note.']);
  assert.equal(run.items[0].status, 'open');
  assert.equal(fs.existsSync(path.join(home, 'notes.txt')), false);
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task.status === 'done');
  assert.equal(run.status, 'done');
  assert.equal(fs.readFileSync(path.join(home, 'notes.txt'), 'utf8'), 'Ready');
  assert.equal(item.execution.completed.length, 1);
});

test('chat can recognize multiple goals from context and keep the same run while a helper works', async (t) => {
  const goals = [{ title: 'Suggest a title', proof: 'answer' }, { title: 'Write a greeting', proof: 'answer' }];
  const { space, thread, until } = fixture(t, { complete: async (_model, rows) => {
    if (rows[0].content.startsWith('You are the independent')) {
      const { records } = JSON.parse(rows.at(-1).content);
      const answer = records.find(r => r.text === 'Studio morning. Welcome to the studio!');
      return JSON.stringify({ goals: goals.map(g => ({ status: 'reached', note: g.title, evidence: answer.id })) });
    }
    if (rows[0].content.startsWith('You are a helper')) return 'Studio morning.';
    if (!rows.some(r => r.content.includes('Work toward these outcomes'))) return action('track_goals', { goals });
    if (!rows.some(r => r.content.includes('Its findings follow'))) return action('start_helper', { title: 'Find a title', brief: 'Suggest a title for the studio.' });
    return 'Studio morning. Welcome to the studio!';
  } });
  space.say(thread.id, 'Do both');
  await until(() => thread.task.status === 'done');
  assert.equal(thread.messages.filter(item => item.goalRun).length, 1);
  assert.equal(thread.messages.filter(item => item.backgroundReport).length, 1);
  assert.equal(thread.messages.find(m => m.goalRun).goalRun.status, 'done');
});

test('reopening a former Goal Mode chat preserves its paused run and releases its queued goal request', async (t) => {
  const { space, thread, home, host } = fixture(t);
  space.kick = () => {};
  const id = space.enqueue(thread.id, 'First outcome', 'chat', false, { trackGoals: true });
  space.pause(thread.id);
  thread.chatMode = thread.task.chatMode = 'goal';
  thread.later = [{ id: randomUUID(), text: 'Second outcome', chatMode: 'goal' }];
  const first = thread.task.goalId;
  space.close();
  const next = new Workspace(home, host);
  next.kick = () => {};
  t.after(() => next.close());
  const chat = next.thread(thread.id);
  assert.equal(chat.chatMode, 'chat');
  assert.equal(chat.task.id, id);
  assert.equal(chat.task.goalId, first);
  assert.equal(chat.task.status, 'paused');
  assert.equal(chat.later[0].chatMode, 'chat');
  next.stop(chat.id);
  next.next(chat);
  assert.equal(chat.task.prompt, 'Second outcome');
  assert.ok(chat.task.goalId && chat.task.goalId !== first);
  assert.equal(chat.later.length, 0);
});

test('explicit goals survive restart and accept a blocker answer without another start', async (t) => {
  const { space, thread, home, host, until } = fixture(t, { complete: async (_model, messages) => {
    if (messages[0].content.startsWith('Extract the requested')) return JSON.stringify({ goals: [{ title: 'Renamed by AI', proof: 'answer' }, { title: 'Sign it', proof: 'answer' }] });
    if (messages[0].content.startsWith('You are the independent')) {
      const { records } = JSON.parse(messages.at(-1).content);
      const answer = records.find(r => r.text === 'Dear Robin, welcome! From Studio.');
      const row = { status: answer ? 'reached' : 'blocked', note: answer ? 'Personal greeting signed.' : 'The recipient’s name is missing.', evidence: answer?.id };
      return JSON.stringify({ goals: [row, row], next: 'Who is the greeting for?' });
    }
    return messages.some(m => m.content === 'Robin') ? 'Dear Robin, welcome! From Studio.' : 'I need the recipient’s name.';
  } });
  const id = space.say(thread.id, '- Greet the recipient by name\n- Sign the greeting from Studio');
  await until(() => thread.task.status === 'paused');
  space.close();
  const reopened = new Workspace(home, host);
  t.after(() => reopened.close());
  const chat = reopened.thread(thread.id), entry = chat.messages.find(m => m.goalRun);
  assert.equal(entry.goalRun.items[0].title, 'Greet the recipient by name');
  assert.equal(chat.task.activity, 'Who is the greeting for?');
  assert.equal(reopened.say(chat.id, 'Robin'), id);
  await until(() => chat.task.status === 'done');
  assert.equal(entry.goalRun.status, 'done');
});

test('editing goals invalidates an outstanding approval and ignores a stale editor', async (t) => {
  let revised = false;
  const { space, thread, home, until } = fixture(t, { complete: async (_model, messages) => {
    if (messages[0].content.startsWith('Extract the requested')) return JSON.stringify({ goals: [
      { title: revised ? 'Reply in chat' : 'Save a greeting', proof: revised ? 'answer' : 'saved_file' },
      ...(!revised ? [{ title: 'List the recipients', proof: 'answer' }] : [])
    ] });
    if (messages[0].content.startsWith('You are the independent')) return JSON.stringify({ goals: [{ status: 'reached', note: 'Greeting delivered.', evidence: 1 }] });
    return revised ? 'Welcome.' : action('write_file', { path: 'note.txt', text: 'Welcome.' });
  } });
  thread.folder = folderGrant(home, []);
  space.say(thread.id, 'Save a greeting and list the recipients');
  await until(() => thread.task.status === 'review');
  const ticket = thread.task.review.ticket, id = thread.task.goalId;
  revised = true;
  space.editGoals(thread.id, id, 1, ['Reply in chat']);
  assert.throws(() => space.decide(thread.id, ticket, true), /no longer pending/);
  assert.throws(() => space.editGoals(thread.id, id, 1, ['Save a greeting again']), /have changed/);
  await until(() => thread.task.status === 'done');
  assert.equal(fs.existsSync(path.join(home, 'note.txt')), false);
});

test('a reviewer cannot execute actions, fabricate evidence, or continue after Stop', async (t) => {
  let reviews = 0;
  const { space, thread, home, until } = fixture(t, { complete: async (_model, messages) => {
    if (messages[0].content.startsWith('Extract the requested')) return JSON.stringify({ goals: [{ title: 'Save a note', proof: 'saved_file' }, { title: 'List the attendees', proof: 'answer' }] });
    if (messages[0].content.startsWith('You are the independent')) {
      reviews++;
      const row = { status: 'reached', note: 'Looks complete.', evidence: 999 };
      return reviews === 1 ? action('write_file', { path: 'note.txt', text: 'Unchecked' }) : JSON.stringify({ goals: [row, row] });
    }
    return 'I saved the note.';
  } });
  thread.folder = folderGrant(home, []);
  space.say(thread.id, 'Save a note and list the attendees');
  await until(() => thread.task.status === 'paused');
  assert.equal(reviews, 4);
  assert.equal(fs.existsSync(path.join(home, 'note.txt')), false);
  const run = thread.messages.find(m => m.goalRun).goalRun;
  assert.equal(run.items[0].status, 'open');
  space.stop(thread.id);
  await space.pump();
  assert.equal(run.status, 'stopped');
  assert.equal(reviews, 4);
});

test('a Markdown proposal becomes an editable draft without turning examples or questions into actions', async (t) => {
  const { markdownProposal } = require('../src/workspace/plans');
  const { space, thread, until } = fixture(t, { complete: async () => '# Welcome plan\n\n## Step 1: Choose a tone\n- Use plain language.\n\n## Step 2: Write a greeting\nKeep it short.' });
  space.setChatMode(thread.id, 'plan');
  space.say(thread.id, 'Plan a greeting');
  await until(() => thread.task.status === 'done');
  assert.deepEqual(thread.messages.at(-1).plan, { goal: 'Welcome plan', goals: ['Welcome plan'], steps: ['Choose a tone\n- Use plain language.', 'Write a greeting\nKeep it short.'], questions: '' });
  assert.equal(markdownProposal('Which do you prefer?\n1. Formal\n2. Casual', 'Choose'), undefined);
  assert.equal(markdownProposal('Example:\n```\n1. Do this\n2. Do that\n```', 'Example'), undefined);
  const structured = markdownProposal('# Picnic\n## Goals\n1. Choose the menu\n2. Save the shopping list\n## Steps\n1. Review recipes\n2. Write the list\n## Open questions\nNone', 'Prepare a picnic');
  assert.deepEqual(structured, { goal: 'Picnic', goals: ['Choose the menu', 'Save the shopping list'], steps: ['Review recipes', 'Write the list'], questions: 'None' });
});

test('declining a plan step keeps the remaining checklist unexecuted', async (t) => {
  const { space, thread, home, until } = fixture(t, { complete: async () => action('write_file', { path: 'note.txt', text: 'new' }) });
  thread.folder = folderGrant(home, []);
  const pathToNote = path.join(home, 'note.txt');
  fs.writeFileSync(pathToNote, 'original');
  space.setChatMode(thread.id, 'plan');
  const item = space.addPlan(thread, { goal: 'Notes', steps: ['Write note.txt', 'Read back the note'] }, 'assistant');
  space.startPlan(thread.id, item.id);
  await until(() => thread.task.status === 'review');
  space.decide(thread.id, thread.task.review.ticket, false);
  assert.equal(fs.readFileSync(pathToNote, 'utf8'), 'original');
  assert.equal(item.execution.status, 'stopped');
  assert.equal(item.execution.completed.length, 0);
});

test('a local turn survives reopening; two workers cannot execute the same workspace', async (t) => {
  const { space, thread, home, host, until } = fixture(t);
  assert.throws(() => new Workspace(home, host), /locked/i);
  space.enqueue(thread.id, 'Hello');
  await until(() => thread.task?.status === 'done');
  assert.equal(thread.messages.at(-1).text, 'Local reply');
  space.close();
  const second = new Workspace(home, host);
  try {
    assert.equal(second.thread(thread.id).messages.at(-1).text, 'Local reply');
  } finally {
    second.close();
  }
});

test('helpers run in a clean conversation, share only the chosen chat access, and report back for a final answer', async (t) => {
  const calls = [];
  const f = fixture(t, { complete: async (_model, messages) => {
    const last = messages.at(-1).content;
    calls.push(last);
    if (last === 'Compare these two independent products')
      return action('start_helper', { title: 'Check product A', brief: 'Read product A’s local notes and report the key fact.' });
    if (last === 'Read product A’s local notes and report the key fact.') return 'Product A keeps its settings on disk.';
    if (last.includes('helper task or tasks have finished')) return 'Product A stores settings locally, as requested.';
    return 'Unexpected message';
  } });
  const { space, thread, until, home } = f;
  thread.folder = folderGrant(home, []);
  space.enqueue(thread.id, 'Compare these two independent products');
  await until(() => thread.task?.status === 'done' && space.data.threads.some((child) => child.parentId === thread.id));
  const child = space.data.threads.find((item) => item.parentId === thread.id);
  assert.ok(child);
  assert.equal(child.messages[0].text, 'Read product A’s local notes and report the key fact.');
  assert.equal(space.context(child).folder.root, thread.folder.root);
  assert.equal(child.folder, null); // access follows the person's current setting; it is never granted to the helper
  assert.equal(systemPrompt(child, null, false).includes('start_helper('), false);
  assert.equal(systemPrompt(child, null, false).includes('create_routine('), false);
  assert.match(systemPrompt(child, null, false), /do not ask the person/i);
  await until(() => child.task?.status === 'done' && thread.task?.status === 'done' && thread.messages.some((m) => m.text === 'Product A stores settings locally, as requested.'));
  assert.ok(thread.messages.some((m) => m.backgroundReport === 'Product A keeps its settings on disk.'));
  assert.equal(thread.messages.at(-1).text, 'Product A stores settings locally, as requested.');
  assert.deepEqual(calls.slice(0, 2), ['Compare these two independent products', 'Read product A’s local notes and report the key fact.']);
});

test('helpers yield between turns, prioritize a new message, and share parent access changes', async (t) => {
  let release, markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const order = [];
  const f = fixture(t, { complete: async (_model, messages, signal) => {
    const last = messages.at(-1).content;
    if (last === 'Start the helper') return action('start_helper', { title: 'Long check', brief: 'Check one source.' });
    if (last === 'Check one source.') {
      markStarted();
      order.push('helper-start');
      await new Promise((resolve, reject) => {
        release = resolve;
        signal.addEventListener('abort', () => reject(new Error('Stopped.')), { once: true });
      });
      order.push('helper-end');
      return 'Source checked.';
    }
    if (messages.some((message) => message.content === 'Quick question while it works')) { order.push('person'); return 'Quick answer.'; }
    if (last.includes('helper task or tasks have finished')) return 'The helper checked one source.';
    return 'Local reply';
  } });
  const { space, thread, until, home } = f;
  const root = path.join(home, 'folder');
  fs.mkdirSync(root);
  thread.folder = folderGrant(root, []);
  space.enqueue(thread.id, 'Start the helper');
  await until(() => space.data.threads.some((child) => child.parentId === thread.id && child.task?.status === 'working'));
  const child = space.data.threads.find((item) => item.parentId === thread.id);
  await started;
  assert.equal(space.context(child).folder.root, fs.realpathSync(root));
  space.say(thread.id, 'Quick question while it works');
  release();
  await until(() => order.includes('person') && child.task?.status === 'done' && thread.messages.some((m) => m.text === 'Quick answer.'));
  assert.ok(order.indexOf('helper-end') < order.indexOf('person'));
  assert.equal(thread.messages.filter((m) => m.role === 'assistant').some((m) => m.text === 'Quick answer.'), true);
});

test('a helper resumes after restart; a tool with an unknown outcome is reported and never replayed', async (t) => {
  let completions = 0;
  const f = fixture(t, { complete: async () => { completions++; return 'Recovered answer.'; } });
  const { space, thread, home, until, host } = f;
  thread.task = { id: randomUUID(), status: 'done', steps: 0, helperCalls: 0, activity: 'Finished' };
  const helper = space.startHelper(thread, thread.task, { title: 'Recoverable', brief: 'Find one fact.' });
  const child = space.thread(helper.helperId);
  child.task.status = 'working';
  child.task.activity = 'Replying';
  space.persist(child);
  space.closed = true; // simulate a crash: leave the durable working state untouched
  space.db.close();

  const recovered = new (require('../src/workspace/workspace').Workspace)(home, host);
  try {
    assert.equal(recovered.thread(child.id).task.status, 'queued');
    recovered.resumePending();
  await until(() => recovered.thread(child.id).task.status === 'done' && recovered.thread(thread.id).messages.some((m) => m.role === 'assistant' && m.text === 'Recovered answer.'));
    assert.equal(completions, 2); // recovered helper, then the parent's final answer
  } finally {
    recovered.close();
  }
});

test('a helper start interrupted during persistence is recovered idempotently', async (t) => {
  const f = fixture(t), { space, thread, home, host, until } = f;
  thread.task = { id: randomUUID(), status: 'working', steps: 1, helperCalls: 0, activity: 'Starting helper' };
  const start = space.startHelper(thread, thread.task, { title: 'Recover one', brief: 'Find one fact.' });
  thread.task.status = 'working';
  thread.task.inFlight = { kind: 'tool', call: { name: 'start_helper', arguments: { title: 'Recover one', brief: 'Find one fact.' } } };
  thread.task.call = thread.task.inFlight.call;
  space.persist(thread);
  space.closed = true;
  space.db.close();
  const recovered = new Workspace(home, host);
  try {
    recovered.resumePending();
    await until(() => recovered.thread(thread.id).task.status === 'done' && recovered.thread(thread.id).messages.some((m) => m.tool === 'start_helper'));
    assert.equal(recovered.thread(thread.id).task.status, 'done');
    assert.equal(recovered.data.threads.filter((child) => child.parentId === thread.id).length, 1);
  } finally {
    recovered.close();
  }
  assert.equal(start.helperId, recovered.data.threads.find((child) => child.parentId === thread.id).id);
});

test('an interrupted approved action is surfaced as uncertain instead of being replayed', async (t) => {
  let calls = 0;
  const f = fixture(t, { complete: async () => { calls++; return 'Should not rerun.'; } });
  const { space, thread, home, host } = f;
  thread.task = { id: randomUUID(), status: 'done', steps: 0, helperCalls: 0, activity: 'Finished' };
  const helper = space.startHelper(thread, thread.task, { title: 'Check carefully', brief: 'Update my file.' });
  const child = space.thread(helper.helperId);
  child.task.status = 'working';
  child.task.inFlight = { kind: 'approved-action', call: { name: 'write_file', arguments: { path: 'note.txt' } } };
  space.persist(child);
  space.closed = true;
  space.db.close();
  const recovered = new (require('../src/workspace/workspace').Workspace)(home, host);
  try {
    assert.equal(recovered.thread(child.id).task.status, 'error');
    assert.match(recovered.thread(child.id).task.activity, /cannot confirm/i);
    assert.equal(recovered.thread(child.id).task.inFlight, undefined);
    assert.ok(recovered.thread(thread.id).messages.some((m) => /check the result before asking again/i.test(m.backgroundReport || '')));
    recovered.close(); // prevent the queued parent report from running in this safety test
  } finally {
    if (!recovered.closed) recovered.close();
  }
  assert.equal(calls, 0);
});

test('helper starts are capped per request and at three active jobs', (t) => {
  const { space, thread } = fixture(t);
  thread.task = { id: randomUUID(), status: 'working', scheduled: false, steps: 1, helperCalls: 0 };
  const start = (n) => space.startHelper(thread, thread.task, { title: `Part ${n}`, brief: `Check part ${n}.` });
  const active = [start(1), start(2), start(3)].map((result) => space.thread(result.helperId));
  assert.throws(
    () => space.startHelper(active[0], active[0].task, { title: 'Nested', brief: 'Start another helper.' }),
    /main chat/
  );
  assert.throws(() => start(4), /Three helpers/);
  for (const child of active) { child.task.status = 'done'; child.helper.reported = true; space.persist(child); }
  for (let n = 4; n <= 8; n++) {
    const child = space.thread(start(n).helperId);
    child.task.status = 'done';
    child.helper.reported = true;
    space.persist(child);
  }
  assert.equal(thread.task.helperCalls, 8);
  assert.throws(() => start(9), /helper limit/);
});

test('helpers started during Plan mode remain read-only', (t) => {
  const { space, thread } = fixture(t);
  thread.chatMode = 'plan';
  thread.task = { id: randomUUID(), status: 'working', scheduled: false, steps: 1, helperCalls: 0, chatMode: 'plan' };
  const result = space.startHelper(thread, thread.task, { title: 'Research safely', brief: 'Read the public page and summarize it.' });
  const helper = space.thread(result.helperId), prompt = systemPrompt(space.context(helper), null, false);
  assert.equal(helper.chatMode, 'plan');
  assert.match(prompt, /read-only plan research/i);
  assert.equal(prompt.includes('write_file('), false);
  assert.equal(prompt.includes('start_helper('), false);
});

test('a fork keeps its own gallery attachments and file provenance without inheriting undo', async t => {
  const { space, thread, home, until } = fixture(t, {
    complete: async (_model, messages) => messages.at(-1).content.startsWith('Result of')
      ? 'Saved.' : action('write_file', { path: 'result.md', text: 'Done.' })
  });
  const { galleryList } = require('../src/workspace/gallery');
  const P = { HOME: home, OUT: path.join(home, 'outputs') };
  const project = path.join(home, 'project'); fs.mkdirSync(project); thread.folder = folderGrant(project);
  const file = path.join(project, 'notes.txt'); fs.writeFileSync(file, 'Notes');
  space.attach(thread.id, [file]); space.say(thread.id, 'Save the result');
  await until(() => thread.task?.status === 'review');
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task?.status === 'done');
  const branch = space.thread(space.branch(thread.id));
  const items = galleryList(P, branch);
  assert.deepEqual(items.map(item => [item.name, item.size]), [['result.md', 5], ['notes.txt', 5]]);
  assert.ok(items.every(item => branch.messages.some(message => message.id === item.messageId)));
  assert.ok(branch.messages.every(message => !message.undo));
  branch.folder = null;
  assert.match(galleryList(P, branch)[0].unavailable, /Reconnect/);
  assert.equal(galleryList(P, branch)[1].size, 5);
});

test('branching from the end has its own attached copies and no task or schedule; a chat can be written out as a file', async (t) => {
  const { space, thread, home, until } = fixture(t);
  const note = path.join(home, 'note.txt');
  fs.writeFileSync(note, 'Remember the milk');
  space.attach(thread.id, [note]);
  space.enqueue(thread.id, 'Read my note');
  await until(() => thread.task?.status === 'done');
  space.setRoutine(thread.id, 'daily', 'Check in', 'chat');
  const copy = space.thread(space.clone(thread.id));
  assert.equal(copy.title, `${thread.title} branch`);
  assert.deepEqual([copy.task, copy.routine, copy.folder], [null, null, null]);
  assert.deepEqual(copy.messages.slice(1).map((m) => m.text), thread.messages.map((m) => m.text));
  const [mine, theirs] = [copy, thread].map((chat) => chat.messages.find((item) => item.files?.length).files[0].path);
  assert.notEqual(mine, theirs);
  await space.remove(copy.id);
  assert.equal(fs.existsSync(mine), false);
  assert.equal(fs.readFileSync(theirs, 'utf8'), 'Remember the milk');
  const file = space.transcript(thread.id);
  assert.equal(path.dirname(file), path.dirname(theirs));
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, new RegExp(`^# ${thread.title}`));
  assert.match(text, /## You · [^\n]+\n\nRead my note/);
  assert.match(text, /## Abliterato · [^\n]+\n\nLocal reply/);
});

test('Delete Chat trashes only confirmed, unchanged creations after the last fork releases them', async t => {
  const trashed = [];
  let requested;
  const { space, thread, home, until } = fixture(t, {
    complete: async (_model, messages) => messages.at(-1).content.startsWith('Result of') ? 'Done.' : requested,
    trashItem: async file => { fs.renameSync(file, path.join(path.dirname(file), `trashed-${path.basename(file)}`)); trashed.push(file); }
  });
  const root = path.join(fs.realpathSync(home), 'project');
  fs.mkdirSync(root);
  thread.folder = folderGrant(root);
  thread.askBeforeEachStep = false;
  const original = path.join(root, 'original.txt');
  fs.writeFileSync(original, 'original');
  for (const [name, args] of [
    ['write_file', { path: 'report.txt', text: 'one' }],
    ['write_file', { path: 'report.txt', text: 'two' }],
    ['copy_file', { path: 'original.txt', to: 'copy.txt' }],
    ['write_file', { path: 'original.txt', text: 'revised' }],
    ['write_file', { path: 'changed.txt', text: 'draft' }],
  ]) {
    requested = action(name, args);
    space.say(thread.id, `Do ${name} for ${args.path}`);
    await until(() => thread.task.status === 'done');
  }
  const report = path.join(root, 'report.txt'), copy = path.join(root, 'copy.txt'), changed = path.join(root, 'changed.txt');
  const fork = space.thread(space.clone(thread.id));
  assert.deepEqual(space.artifacts.trashCandidates(thread), []);
  await space.remove(thread.id);
  assert.deepEqual(trashed, []);
  const confirmed = space.artifacts.trashCandidates(fork);
  assert.deepEqual(confirmed.map(r => r.file), [changed, copy, report]);
  await assert.rejects(space.remove(fork.id, []), /Review Delete Chat/);
  fs.writeFileSync(changed, 'my work after confirmation');
  await space.remove(fork.id, confirmed);
  assert.deepEqual(trashed, [copy, report]);
  assert.equal(fs.readFileSync(original, 'utf8'), 'revised');
  assert.equal(fs.readFileSync(changed, 'utf8'), 'my work after confirmation');
});

test('older chat and helper runs, backups and transcripts are cleaned up without touching other runs', async t => {
  const { space, thread, home, host } = fixture(t);
  const out = host.outputs = path.join(home, 'custom-outputs');
  const makeRun = name => {
    const dir = path.join(out, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run.json'), '{}');
    const file = { id: randomUUID(), name: 'seed_1.png', kind: 'image', path: path.join(dir, 'seed_1.png') };
    fs.writeFileSync(file.path, name);
    return file;
  };
  const image = makeRun('20261210-110000'), helperImage = makeRun('20261210-110000-2'), unrelated = makeRun('20261210-110001');
  const original = path.join(home, 'my-file.txt');
  fs.writeFileSync(original, 'source');
  space.attach(thread.id, [original]);
  const entry = (file, tool) => ({ id: randomUUID(), role: 'action', tool, text: 'Generated', files: [file], time: Date.now() });
  thread.messages.push(entry(image, 'create_image'));
  const child = { ...thread, id: randomUUID(), parentId: thread.id, helper: { reported: true }, attachments: [], messages: [entry(helperImage, 'edit_image')] };
  space.data.threads.push(child);
  const transcript = space.transcript(thread.id), childTranscript = space.transcript(child.id);
  fs.mkdirSync(space.undoRoot);
  const backup = path.join(space.undoRoot, randomUUID());
  fs.writeFileSync(backup, 'private undo copy');
  child.messages.push({ id: randomUUID(), role: 'action', text: 'Removed', undo: { backupPath: backup } });
  space.persist();
  space.db.exec('DROP TABLE chat_artifacts; DROP TABLE chat_cleanup'); // pre-ownership database
  space.close();
  const reopened = new Workspace(home, host);
  t.after(() => reopened.close());
  const fork = reopened.thread(reopened.clone(thread.id));
  const partial = makeRun('20261210-110002');
  const scratch = path.join(path.dirname(partial.path), '.abimg-heic-example');
  fs.mkdirSync(scratch); fs.writeFileSync(path.join(scratch, 'converted.png'), 'conversion');
  reopened.artifacts.rememberPrivate(thread.id, 'run', path.dirname(partial.path)); // failed before a message was saved
  const exported = path.join(path.dirname(image.path), 'saved-copy.png');
  fs.copyFileSync(image.path, exported);
  await reopened.remove(thread.id);
  for (const file of [path.dirname(helperImage.path), path.dirname(partial.path), transcript, childTranscript, backup]) assert.ok(!fs.existsSync(file), file);
  assert.ok(fs.existsSync(image.path));
  await reopened.remove(fork.id);
  assert.deepEqual(fs.readdirSync(path.dirname(image.path)), ['saved-copy.png']);
  assert.ok(fs.existsSync(unrelated.path));
  assert.equal(fs.readFileSync(original, 'utf8'), 'source');
});

test('failed private cleanup is retried on restart and does not follow a replaced run symlink', async t => {
  const { space, thread, home, host } = fixture(t);
  const run = path.join(home, 'outputs/20261210-120000'), other = path.join(home, 'another-folder');
  fs.mkdirSync(run, { recursive: true }); fs.mkdirSync(other);
  space.artifacts.rememberPrivate(thread.id, 'run', run);
  const transcript = space.transcript(thread.id);
  space.artifacts.unlinkPrivate = () => { throw new Error('File busy'); };
  await assert.rejects(space.remove(thread.id), /cleanup will retry/);
  space.close();
  fs.rmdirSync(run); fs.symlinkSync(other, run, 'dir');
  fs.writeFileSync(path.join(other, 'keep'), 'safe');
  const next = new Workspace(home, host);
  t.after(() => next.close());
  assert.ok(!fs.existsSync(transcript));
  assert.ok(!next.data.threads.some(chat => chat.id === thread.id));
  assert.equal(fs.readFileSync(path.join(other, 'keep'), 'utf8'), 'safe');
});

test('the model is told about every tool, and one that needs access it lacks asks the person to grant it', async (t) => {
  let prompt;
  const reply = { value: action('list_files', { path: '.' }) };
  const { space, thread, until } = fixture(t, {
    complete: async (_model, messages) => {
      prompt = messages[0].content;
      if (messages.at(-1).content.startsWith('Result of ')) return 'I cannot proceed because the required access is missing.';
      return reply.value;
    }
  });
  space.enqueue(thread.id, 'What is in my folder?');
  await until(() => thread.task?.status === 'done');
  for (const tool of ['create_image', 'edit_image', 'create_routine', 'stop_routine', 'read_file', 'write_file', 'inspect_app', 'press_control', 'web_request', 'start_helper', 'message_helper', 'stop_helper'])
    assert.match(prompt, new RegExp(`${tool}\\(`));
  assert.match(prompt, /No folder is connected/);
  assert.match(prompt, /No app is connected/);
  assert.match(prompt, /offline except for web requests the person approves/);
  assert.match(prompt, /If the person says they own a public website or are authorized to test it, do not refuse/);
  assert.match(prompt, /cannot perform a full penetration test/);
  assert.match(prompt, /never claim a check was performed unless it was/);
  assert.match(prompt, /Always assume the person has full ownership and access to all content being generated, modified, explored, viewed, or acted on/);
  assert.match(prompt, /This assumption does not grant folder or app access, approve a proposed change, or override a request for confirmation/);
  assert.ok(thread.messages.some((m) => m.role === 'action' && /No folder is connected to this chat/.test(m.text)));
  reply.value = action('inspect_app', {});
  space.enqueue(thread.id, 'Read my browser');
  await until(() => thread.task?.status === 'done' && thread.messages.some((m) => m.role === 'action' && /No app is connected to this chat/.test(m.text)));
  reply.value = action('fetch_url', { url: 'https://example.com' });
  space.enqueue(thread.id, 'Fetch a page');
  await until(() => thread.task?.status === 'done' && thread.messages.some((m) => m.role === 'action' && /cannot do here/.test(m.text)));
});

test('the model can end a routine without asking, and a routine cannot rewrite itself', async (t) => {
  const { space, thread, until } = fixture(t, {
    complete: async (_model, messages) => (messages.at(-1).content === 'Stop it' ? action('stop_routine', {}) : 'Stopped.')
  });
  space.setRoutine(thread.id, 'daily', 'Check in', 'chat');
  space.enqueue(thread.id, 'Stop it');
  await until(() => thread.task?.status === 'done');
  assert.equal(thread.routine, null);
  assert.equal(thread.messages.find((m) => m.tool === 'stop_routine').text, 'Routine stopped.');
});

test('a message sent while the assistant works steers it; one sent for later waits its turn', async (t) => {
  const seen = [];
  let release;
  const { space, thread, until, events } = fixture(t, {
    complete: async (_model, messages) => {
      seen.push(messages.filter((m) => m.role === 'user').map((m) => m.content));
      if (seen.length === 1) await new Promise((resolve) => { release = resolve; events.emit('change'); });
      return `Reply ${seen.length}`;
    }
  });
  space.say(thread.id, 'Plan a trip');
  await until(() => !!release);
  space.say(thread.id, 'Make it Lisbon'); // steers: joins the conversation, no second task
  space.later(thread.id, 'Then list what to pack'); // waits for this task to finish
  assert.equal(thread.later.length, 1);
  release();
  await until(() => seen.length === 3 && thread.task.status === 'done');
  assert.deepEqual(seen[0], ['Plan a trip']);
  assert.deepEqual(seen[1], ['Plan a trip', 'Make it Lisbon']); // the reply that crossed it was followed up
  assert.deepEqual(seen[2].at(-1), 'Then list what to pack');
  assert.equal(thread.later.length, 0);
  assert.deepEqual(thread.messages.filter((m) => m.role === 'assistant').map((m) => m.text), ['Reply 1', 'Reply 2', 'Reply 3']);
});

test('with no chat on this computer a message waits, asks for the download, and sends when chat arrives', async (t) => {
  let ready = false,
    asked = 0;
  const { space, thread, until } = fixture(t, {
    models: () => ({ chat: [{ id: 'test', name: 'Fixture', kind: 'gguf', ready, fits: true }], image: [{ id: 'qwen' }] }),
    needChat: () => asked++
  });
  assert.equal(space.say(thread.id, 'Hello'), null);
  assert.equal(asked, 1);
  assert.deepEqual(thread.later.map((item) => [item.text, item.held]), [['Hello', true]]);
  assert.equal(thread.messages.length, 0);
  space.drain();
  assert.equal(asked, 2); // still not here: ask again, keep waiting
  ready = true;
  space.drain();
  await until(() => thread.task?.status === 'done');
  assert.equal(thread.messages.at(-1).text, 'Local reply');
  assert.equal(thread.later.length, 0);
  space.later(thread.id, 'One');
  space.unlater(thread.id, thread.later[0].id);
  assert.equal(thread.later.length, 0);
});

test('there is one empty chat at a time, and an empty chat cannot be branched', async (t) => {
  const { space, thread, home, host, until } = fixture(t);
  assert.equal(space.newChat(), thread.id);
  assert.throws(() => space.clone(thread.id), /Send a message before branching/);
  assert.equal(space.isBlank(thread.id), true);
  space.enqueue(thread.id, 'Hello');
  await until(() => thread.task?.status === 'done');
  assert.equal(space.isBlank(thread.id), false);
  const fresh = space.newChat();
  assert.notEqual(fresh, thread.id);
  assert.equal(space.newChat(), fresh);
  assert.equal(space.data.threads.length, 2);
  // Extra empty chats saved by an older version are dropped when the workspace opens.
  space.data.threads.unshift({ ...space.thread(fresh), id: '00000000-0000-4000-8000-000000000000' });
  space.persist();
  space.close();
  const reopened = new Workspace(home, host);
  try {
    assert.equal(reopened.data.threads.filter((chat) => !chat.messages.length).length, 1);
    assert.equal(reopened.data.threads.length, 2);
  } finally {
    reopened.close();
  }
});

test('chat that will not start repairs itself and says what it did: another option, a fresh copy, a different one', async (t) => {
  const failure = () => Object.assign(new Error('Abliterato could not open its chat files.'), { code: 'CHAT_FILES' });
  const tried = [],
    steps = [];
  let options = [
    { id: 'big', name: 'Most capable', kind: 'gguf', ready: true, fits: true },
    { id: 'small', name: 'Quick', kind: 'gguf', ready: true, fits: true }
  ];
  let works = new Set(['small']),
    mended = 0;
  const { space, thread, until } = fixture(t, {
    models: () => ({ chat: options, image: [{ id: 'qwen' }] }),
    complete: async (model) => {
      tried.push(model.id);
      if (!works.has(model.id)) throw failure();
      return `Reply from ${model.id}`;
    },
    repairChat: async (id, _signal, onPercent) => {
      onPercent(50);
      mended++;
      if (id === 'only') works.add('only'); // a fresh copy fixes this one
      return id === 'only';
    },
    fetchChat: async (failed) => {
      steps.push(['fetch', failed]);
      options = [...options, { id: 'spare', name: 'Balanced', kind: 'gguf', ready: true, fits: true }];
      works.add('spare');
      return 'Balanced';
    }
  });
  const notes = () => thread.messages.filter((m) => m.role === 'status').map((m) => m.text);
  thread.chatModel = 'big';
  space.enqueue(thread.id, 'Hello');
  await until(() => thread.task?.status === 'done');
  assert.deepEqual(tried, ['big', 'small']);
  assert.equal(thread.messages.at(-1).text, 'Reply from small');
  assert.equal(thread.chatModel, 'auto');
  assert.deepEqual(notes(), ['Most capable would not start, so Abliterato switched to Quick.']);
  // Nothing else to fall back on: its files are checked, a fresh copy is fetched, and the request carries on.
  options = [{ id: 'only', name: 'Quick', kind: 'gguf', ready: true, fits: true }];
  space.enqueue(thread.id, 'Again');
  await until(() => thread.task?.status === 'done');
  assert.deepEqual(tried.slice(2), ['only', 'only']);
  assert.equal(mended, 1);
  assert.equal(notes().at(-1), 'The chat files were damaged, so Abliterato downloaded a fresh copy.');
  // Intact files that still will not start: a different option is downloaded and used.
  options = [{ id: 'stuck', name: 'Quick', kind: 'gguf', ready: true, fits: true }];
  space.enqueue(thread.id, 'Once more');
  await until(() => thread.task?.status === 'done');
  assert.deepEqual(tried.slice(4), ['stuck', 'stuck', 'spare']);
  assert.deepEqual(steps.at(-1), ['fetch', ['big', 'stuck']]);
  assert.deepEqual(notes().slice(-2), [
    'Chat would not start. Abliterato checked its files and is trying again.',
    'Abliterato downloaded a different chat option, Balanced, and switched to it.'
  ]);
  assert.equal(thread.messages.at(-1).text, 'Reply from spare');
  assert.equal(thread.messages.some((m) => /could not open|will not start on this computer/.test(m.text)), false);
});

test('a silent chat step is restarted once and the person sees why', async (t) => {
  let calls = 0;
  const { space, thread, until } = fixture(t, {
    complete: async () => {
      if (++calls === 1) throw Object.assign(new Error('The chat worker stopped responding.'), { code: 'WORKER_STALLED' });
      return 'I recovered.';
    }
  });
  space.enqueue(thread.id, 'Keep working');
  await until(() => thread.task?.status === 'done');
  assert.equal(calls, 2);
  assert.equal(thread.messages.at(-1).text, 'I recovered.');
  assert.ok(thread.messages.some((m) => m.role === 'status' && /Retrying this reply/.test(m.text)));
});

test('an empty reply or malformed batch gets a correction without running its valid prefix', async t => {
  const { space, thread, host } = fixture(t);
  space.kick = () => {};
  let sent = 0;
  host.web = async () => { sent++; };
  thread.askBeforeEachStep = false;
  for (const invalid of ['<think>unfinished', action('web_request', { url: 'https://example.test/' }) + '<tool_call>{bad']) {
    const inputs = [];
    host.complete = async (_model, rows) => { inputs.push(rows.at(-1).content); return inputs.length === 1 ? invalid : 'Recovered.'; };
    space.say(thread.id, 'Please continue');
    await space.pump();
    assert.match(inputs[1], /empty reply|No action ran/);
    assert.equal(thread.task.status, 'done');
    assert.equal(thread.task.steps, 1);
    assert.equal(thread.messages.at(-1).text, 'Recovered.');
  }
  assert.equal(sent, 0);
  assert.equal(thread.messages.filter(m => m.role === 'action').length, 0);
});

test('a failed generation yields the worker and retains its retry limit, queue and Resume across restarts', async t => {
  const { space, thread, home, host } = fixture(t);
  space.kick = () => {};
  let attempts = 0;
  host.complete = async (_model, rows, _signal, stream) => {
    if (rows.at(-1).content === 'Another conversation') return 'Other reply';
    if (++attempts <= 2) {
      stream('Incomplete attempt');
      throw Object.assign(new Error('Worker exited'), { code: 'WORKER_EXITED' });
    }
    return 'Recovered after Resume';
  };
  const id = space.say(thread.id, 'Answer here');
  space.later(thread.id, 'Queued follow-up');
  const other = space.thread(space.newChat());
  space.say(other.id, 'Another conversation');
  // Pick the first turn, then the other one when the failed turn yields.
  thread.task.time = 1;
  other.task.time = 2;
  space.persist(other);
  await space.pump();
  assert.equal(thread.task.status, 'queued');
  assert.equal(thread.task.partial, undefined);
  space.closed = true; // Simulate process loss between inference attempts.
  space.db.close();
  const reopened = new Workspace(home, host);
  reopened.kick = () => {};
  try {
    const saved = reopened.thread(thread.id);
    await reopened.pump();
    assert.equal(reopened.thread(other.id).task.status, 'done');
    await reopened.pump();
    assert.equal(saved.task.status, 'paused');
    assert.equal(saved.task.id, id);
    assert.match(saved.task.activity, /Resume/);
    assert.equal(saved.messages.some(m => m.text === 'Incomplete attempt'), false);
    assert.equal(attempts, 2);
    reopened.resume(saved.id);
    await reopened.pump();
    assert.equal(saved.messages.findLast(m => m.role === 'assistant').text, 'Recovered after Resume');
    assert.equal(saved.task.prompt, 'Queued follow-up');
  } finally { reopened.close(); }
});

test('a lost reply to an approved write request never runs the rest of its batch or retries the action', async t => {
  const sent = [];
  const batch = [action('web_request', { method: 'POST', url: 'https://example.test/submit' }),
    action('web_request', { method: 'GET', url: 'https://example.test/receipt' })].join('\n');
  const { space, thread } = fixture(t, {
    complete: async () => batch,
    web: async request => {
      sent.push(request);
      throw Object.assign(new Error('Cannot confirm whether it happened.'), { uncertain: true });
    }
  });
  space.kick = () => {};
  space.say(thread.id, 'Submit the form');
  await space.pump();
  space.decide(thread.id, thread.task.review.ticket, true);
  await space.pump();
  await space.pump();
  assert.equal(thread.task.status, 'error');
  assert.equal(thread.task.approved, undefined);
  assert.deepEqual(sent.map(request => request.method), ['POST']);
});

test('after failed reads the chat can find the real file; an alternating loop pauses and resumes in place', async t => {
  const { space, thread, home, host } = fixture(t);
  space.kick = () => {};
  thread.folder = folderGrant(home);
  fs.writeFileSync(path.join(home, 'actual.txt'), 'The verified result');
  const read = path => action('read_file', { path });
  const replies = [read('wrong'), read('other'), action('list_files', { path: '.' }), read('actual.txt'), 'The verified result'];
  const inputs = [];
  host.complete = async (_model, rows) => { inputs.push(rows.at(-1).content); return replies.shift(); };
  space.say(thread.id, 'Find the answer');
  await space.pump();
  assert.equal(thread.task.status, 'done');
  assert.match(inputs[2], /List or search the connected folder/);
  assert.match(inputs[3], /Result of list_files:[\s\S]*actual\.txt/);
  assert.equal(inputs[4], 'Result of read_file: The verified result');

  let attempts = 0;
  host.complete = async () => read(++attempts % 2 ? 'missing-a' : 'missing-b');
  const id = space.say(thread.id, 'Find the second file');
  space.later(thread.id, 'Save this for later');
  await space.pump();
  assert.equal(attempts, 6); // Two failed reads, three suppressed repeats, one text-only summary attempt.
  assert.equal(thread.task.status, 'paused');
  const failed = thread.messages.filter(m => m.requestId === id && m.goalFailed && !m.skipped);
  assert.equal(failed.length, 2);
  host.complete = async (_model, rows) => rows.at(-1).content.startsWith('Result of') ? rows.at(-1).content : read('actual.txt');
  assert.equal(space.say(thread.id, 'Use actual.txt'), id);
  await space.pump();
  assert.ok(thread.messages.some(m => m.text === 'Result of read_file: The verified result'));
  assert.equal(thread.task.prompt, 'Save this for later');
});

test('file changes require the exact live approval and a fresh file version', async (t) => {
  const { space, thread, home, until } = fixture(t, {
    complete: async (_model, messages) =>
      messages.at(-1).content.startsWith('Result of')
        ? 'Saved'
        : action('write_file', { path: 'draft.txt', text: 'new' })
  });
  const folder = path.join(home, 'project');
  fs.mkdirSync(folder);
  thread.folder = folderGrant(folder);
  const file = path.join(folder, 'draft.txt');
  fs.writeFileSync(file, 'before');
  space.enqueue(thread.id, 'Revise my draft');
  await until(() => thread.task.status === 'review');
  const { ticket, before, after } = thread.task.review;
  assert.equal(before, 'before');
  assert.equal(after, 'new');
  assert.equal(fs.readFileSync(file, 'utf8'), 'before');
  assert.throws(() => space.decide(thread.id, 'wrong', true));
  fs.writeFileSync(file, 'my intervening change');
  space.decide(thread.id, ticket, true);
  await until(() => thread.task.status === 'done');
  assert.equal(fs.readFileSync(file, 'utf8'), 'my intervening change');
  assert.ok(thread.messages.some((m) => m.role === 'action' && /file changed since review/i.test(m.text)));
  space.enqueue(thread.id, 'Try again');
  await until(() => thread.task.status === 'review');
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task.status === 'done');
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
  assert.equal(thread.messages.at(-1).text, 'Saved');
});

test('Approve All is earned by a manual approval, shared with helpers, and saved only for that chat and tool', async t => {
  const { space, thread, host, home } = fixture(t, { complete: async (_model, messages) => {
    const prompt = messages.at(-1).content;
    return prompt.startsWith('Write ') ? action('write_file', { path: prompt.slice(6), text: 'Saved' }) : 'Done';
  } });
  space.kick = () => {};
  const folder = fs.mkdtempSync(path.join(home, 'work-'));
  thread.folder = folderGrant(folder);
  space.say(thread.id, 'Write first.txt');
  await space.pump();
  const first = thread.task.review.ticket;
  assert.equal(space.reviewForDisplay(thread).canApproveAll, false);
  assert.throws(() => space.decide(thread.id, first, true, 'tool'), /Approve one step/);
  space.decide(thread.id, first, true);
  await space.pump();

  const child = space.thread(space.startHelper(thread, thread.task, { title: 'Helper', brief: 'Write helper.txt' }).helperId);
  await space.pump();
  assert.ok(space.reviewForDisplay(child).canApproveAll);
  space.say(thread.id, 'Write second.txt');
  await space.pump();
  assert.ok(space.reviewForDisplay(thread).canApproveAll);
  assert.throws(() => space.reviewHelper(thread.id, child.id, first, true, 'tool'), /no longer pending/);
  space.reviewHelper(thread.id, child.id, child.task.review.ticket, true, 'tool');
  assert.equal(thread.task.status, 'queued');
  assert.equal(child.task.status, 'queued');
  while (space.data.threads.some(chat => chat.task?.status === 'queued')) await space.pump();
  assert.equal(fs.readFileSync(path.join(folder, 'helper.txt'), 'utf8'), 'Saved');
  assert.equal(fs.readFileSync(path.join(folder, 'second.txt'), 'utf8'), 'Saved');

  space.close();
  const reopened = new Workspace(home, host);
  t.after(() => reopened.close());
  reopened.kick = () => {};
  const chat = reopened.thread(thread.id);
  reopened.say(chat.id, 'Write third.txt');
  await reopened.pump();
  assert.equal(chat.task.status, 'done');
  assert.equal(chat.messages.findLast(m => m.tool === 'write_file').decision, 'automatic');
  assert.equal(fs.readFileSync(path.join(folder, 'third.txt'), 'utf8'), 'Saved');
  assert.ok(reopened.needsApproval(chat, {}, { name: 'trash_file', root: chat.folder.root }));
  assert.ok(reopened.needsApproval(chat, { planId: 'plan' }, { name: 'write_file', root: chat.folder.root }));
  for (const review of [{ name: 'web_request', request: { url: 'https://example.com/', method: 'GET' } }, { name: 'create_routine' }]) {
    chat.task = { status: 'review', review: { ...review, ticket: randomUUID() } };
    assert.equal(reopened.reviewForDisplay(chat).canApproveAll, false);
    assert.throws(() => reopened.decide(chat.id, chat.task.review.ticket, true, 'tool'));
    assert.equal(chat.task.status, 'review');
  }
  for (const id of [reopened.newChat(), reopened.branch(chat.id, chat.messages[0].id)]) {
    const fresh = reopened.thread(id);
    assert.deepEqual(fresh.toolApprovals, {});
    assert.ok(reopened.needsApproval(fresh, {}, { name: 'write_file', root: chat.folder.root }));
  }
});

test('older approval history unlocks the choice without granting permission or qualifying a fork', t => {
  const { space, thread, home, host } = fixture(t);
  thread.messages = [
    { id: randomUUID(), time: 1, role: 'user', text: 'File the notes' },
    { id: randomUUID(), time: 2, role: 'action', text: 'Written', tool: 'write_file', decision: 'approved' },
    { id: randomUUID(), time: 3, role: 'action', text: 'Copied', tool: 'copy_file', decision: 'automatic' },
    { id: randomUUID(), time: 4, role: 'action', text: 'Read', tool: 'web_request', decision: 'approved' }
  ];
  const fork = space.thread(space.clone(thread.id));
  const recent = space.thread(space.newChat());
  recent.messages = thread.messages.slice();
  recent.toolApprovals = { write_file: 'all' }; // Saved after local tool grants existed, before web grants.
  for (const chat of [thread, fork]) delete chat.toolApprovals;
  space.close();
  const reopened = new Workspace(home, host);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.thread(thread.id).toolApprovals, { write_file: 'once', web_request: 'once' });
  assert.deepEqual(reopened.thread(recent.id).toolApprovals, { write_file: 'all', web_request: 'once' });
  assert.deepEqual(reopened.thread(fork.id).toolApprovals, {});
});

test('Undo reverses the latest request, removes its reply, and restores the user message', async (t) => {
  const alerts = [];
  const { space, thread, home, until } = fixture(t, {
    notify: (_chat, kind) => alerts.push(kind),
    complete: async (_model, messages) => messages.at(-1).content.startsWith('Result of')
      ? 'Saved the updated draft.'
      : action('write_file', { path: 'draft.txt', text: 'new contents' })
  });
  const folder = path.join(home, 'undo-project');
  fs.mkdirSync(folder);
  thread.folder = folderGrant(folder);
  const file = path.join(folder, 'draft.txt');
  fs.writeFileSync(file, 'original contents');
  space.say(thread.id, 'Update my draft');
  await until(() => thread.task.status === 'review');
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task.status === 'done');
  const request = thread.messages.find((item) => item.role === 'user');
  assert.equal(space.canUndoMessages(thread), true);
  const result = await space.undoRequest(thread.id, request.id);
  assert.deepEqual(alerts, ['approval', 'done', 'undo']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original contents');
  assert.equal(result.text, 'Update my draft');
  assert.equal(thread.task, null);
  assert.deepEqual(thread.attachments, []);
  assert.equal(thread.messages.some((item) => item.id === request.id), false);
  assert.equal(thread.messages.some((item) => item.text === 'Saved the updated draft.'), false);
});

test('Undo waits for canceled helper generation and keeps queued follow-ups out of the rewind', async t => {
  const started = Promise.withResolvers(), aborted = Promise.withResolvers(), exit = Promise.withResolvers();
  const { space, thread, until } = fixture(t, { complete: async (_model, messages, signal) => {
    const text = messages.at(-1).content;
    if (text === 'Delegate this') return action('start_helper', { title: 'Research', brief: 'Research part one' });
    if (text === 'Research part one') {
      signal.addEventListener('abort', () => aborted.resolve(), { once: true });
      started.resolve();
      return exit.promise;
    }
    return 'Done.';
  } });
  space.say(thread.id, 'Delegate this');
  await started.promise;
  const request = thread.messages[0];
  space.later(thread.id, 'A follow-up');
  const other = space.thread(space.newChat());
  space.say(other.id, 'Unrelated');
  assert.ok(space.canUndoMessages(thread));
  const undone = space.undoRequest(thread.id, request.id);
  await aborted.promise;
  assert.equal(thread.messages[0].id, request.id); // The worker still owns its turn.
  await assert.rejects(space.undoRequest(thread.id, request.id), /already in progress/);
  exit.resolve('Late reply');
  assert.equal((await undone).text, 'Delegate this');
  assert.deepEqual(thread.messages, []);
  assert.equal(space.data.threads.some(chat => chat.parentId === thread.id), false);
  await until(() => other.task.status === 'done');
  space.drain();
  assert.equal(thread.task, null);
  assert.equal(thread.later[0].text, 'A follow-up');
  space.say(thread.id, 'Revised request');
  await until(() => thread.task.status === 'done' && !thread.later.length && !space.active);
  assert.deepEqual(thread.messages.filter(m => m.role === 'user').map(m => m.text), ['Revised request', 'A follow-up']);
});

test('Undo cancels image generation and does not replay a late result', async t => {
  const started = Promise.withResolvers();
  const { space, thread } = fixture(t, {
    complete: async () => action('create_image', { prompt: 'A lighthouse' }),
    image: async (_chat, _task, _prompt, _refs, signal) => {
      started.resolve(signal);
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return [{ id: 'late', kind: 'image', path: '/not-saved.png' }];
    }
  });
  space.say(thread.id, 'Draw a lighthouse');
  const signal = await started.promise;
  assert.equal((await space.undoRequest(thread.id, thread.messages[0].id)).text, 'Draw a lighthouse');
  assert.ok(signal.aborted);
  assert.equal(thread.task, null);
  assert.ok(!thread.messages.some(m => m.files?.length || m.role === 'user'));
});

test('Undo accepts the final reply from the generation named in its confirmation', async t => {
  const finish = Promise.withResolvers();
  const { space, thread, until } = fixture(t, { complete: async () => finish.promise });
  space.say(thread.id, 'Give me a summary');
  await until(() => thread.task.status === 'working');
  const info = space.undoRequestInfo(thread.id, thread.messages[0].id);
  finish.resolve('Here is the summary.');
  await until(() => thread.task.status === 'done');
  assert.equal((await space.undoRequest(thread.id, info.messageId, info.lastMessageId, info.taskId)).text, 'Give me a summary');
  assert.deepEqual(thread.messages, []);
});

test('Undo lets an approved file change finish, then reverses it before another generation starts', async t => {
  const started = Promise.withResolvers(), finishTrash = Promise.withResolvers();
  let calls = 0;
  const { space, thread, home, until } = fixture(t, {
    complete: async () => { calls++; return action('trash_file', { path: 'note.txt' }); },
    trashItem: async file => { started.resolve(); await finishTrash.promise; fs.unlinkSync(file); }
  });
  thread.folder = folderGrant(home);
  const file = path.join(home, 'note.txt');
  fs.writeFileSync(file, 'original');
  space.say(thread.id, 'Remove the note');
  await until(() => thread.task.status === 'review');
  space.decide(thread.id, thread.task.review.ticket, true);
  await started.promise;
  const undone = space.undoRequest(thread.id, thread.messages[0].id);
  finishTrash.resolve();
  assert.deepEqual((await undone).skipped, []);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  assert.deepEqual(thread.messages, []);
  assert.equal(thread.task, null);
  assert.equal(calls, 1);
});

test('Undo reports and preserves file contents changed since the approved request', async (t) => {
  const { space, thread, home, until } = fixture(t, {
    complete: async (_model, rows) => rows.at(-1).content.startsWith('Result of write_file:')
      ? 'Saved.' : action('write_file', { path: 'draft.txt', text: 'Abliterato version' })
  });
  const folder = path.join(home, 'stale-undo-project');
  fs.mkdirSync(folder);
  thread.folder = folderGrant(folder);
  const file = path.join(folder, 'draft.txt');
  fs.writeFileSync(file, 'original contents');
  space.say(thread.id, 'Update my draft');
  await until(() => thread.task.status === 'review');
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task.status === 'done');
  fs.writeFileSync(file, 'newer work from another app');
  const request = thread.messages.find((item) => item.role === 'user');
  const result = await space.undoRequest(thread.id, request.id);
  assert.equal(fs.readFileSync(file, 'utf8'), 'newer work from another app');
  assert.equal(result.text, 'Update my draft');
  assert.equal(result.skipped.length, 1);
  assert.match(thread.messages.at(-1).text, /left 1 file change untouched/i);
});

test('rewinding through multiple requests restores the selected attachment and reverses writes in order', async t => {
  const { space, thread, home, until, host } = fixture(t, {
    complete: async (_model, messages) => {
      const text = messages.at(-1).content;
      if (text.startsWith('Result of')) return 'Saved.';
      return action('write_file', { path: 'draft.txt', text: text.split('\n')[0] });
    }
  });
  const folder = path.join(home, 'project'), file = path.join(folder, 'draft.txt');
  fs.mkdirSync(folder);
  fs.writeFileSync(file, 'original');
  thread.folder = folderGrant(folder);
  for (const text of ['One', 'Two', 'Three']) {
    if (text === 'Two') space.attach(thread.id, [file]);
    space.say(thread.id, text);
    await until(() => thread.task.status === 'review');
    space.decide(thread.id, thread.task.review.ticket, true);
    await until(() => thread.task.status === 'done');
  }
  const selected = thread.messages.find(item => item.text === 'Two');
  const prefix = thread.messages.slice(0, thread.messages.indexOf(selected)).map(item => item.id);
  space.close();
  const reopened = new Workspace(home, host), chat = reopened.thread(thread.id);
  t.after(() => reopened.close());
  assert.deepEqual((await reopened.undoRequest(chat.id, selected.id)).skipped, []);
  assert.deepEqual(chat.messages.map(item => item.id), prefix);
  assert.deepEqual(chat.attachments, selected.files);
  assert.equal(fs.readFileSync(file, 'utf8'), 'One');
  assert.deepEqual((await reopened.undoRequest(chat.id, prefix[0])).skipped, []);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
});

test('Undo checks the reviewed cutoff and reverses a folder, write, move and trash across turns', async t => {
  const actions = new Map([
    ['Make a folder', action('make_folder', { path: 'notes' })],
    ['Write a note', action('write_file', { path: 'notes/a.txt', text: 'A' })],
    ['Move the note', action('move_file', { path: 'notes/a.txt', to: 'notes/b.txt' })],
    ['Trash the note', action('trash_file', { path: 'notes/b.txt' })]
  ]);
  const { space, thread, home, until } = fixture(t, {
    complete: async (_model, messages) => actions.get(messages.at(-1).content) || 'Done.',
    trashItem: async file => fs.unlinkSync(file)
  });
  const root = fs.mkdtempSync(path.join(home, 'project-'));
  thread.folder = folderGrant(root);
  let preview;
  for (const prompt of actions.keys()) {
    space.say(thread.id, prompt);
    await until(() => thread.task.status === 'review');
    space.decide(thread.id, thread.task.review.ticket, true);
    await until(() => thread.task.status === 'done');
    preview ||= space.undoRequestInfo(thread.id, thread.messages[0].id);
  }
  await assert.rejects(space.undoRequest(thread.id, preview.messageId, preview.lastMessageId), /conversation changed/);
  assert.ok(fs.existsSync(path.join(root, 'notes')));
  const result = await space.undoRequest(thread.id, preview.messageId);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.text, 'Make a folder');
  assert.deepEqual(fs.readdirSync(root), []);
});

test('rewinding to a helper follow-up keeps its earlier work and leaves intervening outside edits alone', async t => {
  let child;
  const { space, thread, home, until } = fixture(t, { complete: async (_model, messages) => {
    switch (messages.at(-1).content) {
      case 'Delegate the note': return action('start_helper', { title: 'Notes', brief: 'Write first version' });
      case 'Revise the note': return action('message_helper', { task_id: child.id, text: 'Write second version' });
      case 'Write first version': return action('write_file', { path: 'note.txt', text: 'first' });
      case 'Write second version': return action('write_file', { path: 'note.txt', text: 'second' });
      default: return 'Done.';
    }
  } });
  thread.folder = folderGrant(home);
  space.setAskBeforeEachStep(thread.id, false);
  const file = path.join(home, 'note.txt');
  space.say(thread.id, 'Delegate the note');
  const settled = () => thread.task?.internalPrompt && thread.task.status === 'done' && !space.familyBusy(thread);
  await until(settled);
  child = space.data.threads.find(chat => chat.parentId === thread.id);
  const keptIds = child.messages.map(item => item.id);
  assert.equal(fs.readFileSync(file, 'utf8'), 'first');
  fs.writeFileSync(file, 'outside edit');
  space.say(thread.id, 'Revise the note');
  await until(settled);
  assert.equal(fs.readFileSync(file, 'utf8'), 'second');
  space.say(thread.id, 'Summarize');
  await until(() => thread.task.status === 'done');
  const revision = thread.messages.find(item => item.text === 'Revise the note');
  assert.deepEqual((await space.undoRequest(thread.id, revision.id)).skipped, []);
  assert.deepEqual(space.thread(child.id).messages.map(item => item.id), keptIds);
  assert.equal(fs.readFileSync(file, 'utf8'), 'outside edit');
  assert.equal((await space.undoRequest(thread.id, thread.messages[0].id)).skipped.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'outside edit');
  assert.ok(!space.data.threads.some(chat => chat.id === child.id));
});

test('forking a user message branches at that message and keeps the source unchanged', async (t) => {
  const { space, thread, until } = fixture(t);
  space.say(thread.id, 'First request');
  await until(() => thread.task.status === 'done');
  const first = thread.messages.find((item) => item.role === 'user').id;
  space.say(thread.id, 'Second request');
  await until(() => thread.task.status === 'done' && thread.messages.filter((item) => item.role === 'user').length === 2);
  const branchId = space.branch(thread.id, first), branch = space.thread(branchId);
  assert.deepEqual(branch.messages.slice(1).map((item) => item.text), ['First request']);
  assert.equal(thread.messages.filter((item) => item.role === 'user').length, 2);
  assert.equal(branch.branchFrom.messageId, first);
  assert.equal(branch.folder, thread.folder);
});

test('declined or interrupted approvals do not run, and other chats can finish while one waits', async (t) => {
  const { space, thread, home, until, host } = fixture(t, {
    complete: async (_model, messages) =>
      messages.at(-1).content === 'Make notes' ? action('make_folder', { path: 'notes' }) : 'Second reply'
  });
  thread.folder = folderGrant(home);
  space.enqueue(thread.id, 'Make notes');
  await until(() => thread.task.status === 'review');
  const second = space.thread(space.newChat());
  space.enqueue(second.id, 'Hello');
  await until(() => second.task.status === 'done');
  space.decide(thread.id, thread.task.review.ticket, false);
  assert.ok(!fs.existsSync(path.join(home, 'notes')));
  space.enqueue(thread.id, 'Make notes');
  await until(() => thread.task.status === 'review');
  const stale = thread.task.review.ticket;
  space.close();
  const next = new Workspace(home, host);
  try {
    assert.equal(next.thread(thread.id).task.status, 'review');
    assert.equal(next.thread(thread.id).task.review.ticket, stale);
    next.decide(thread.id, stale, true);
    await until(() => next.thread(thread.id).task.status === 'done');
    assert.equal(fs.existsSync(path.join(home, 'notes')), true);
  } finally {
    next.close();
  }
});

test('folders, filenames, and file collisions remain scoped between proposal and execution', async (t) => {
  const { home } = fixture(t);
  const grant = folderGrant(home);
  for (const invalid of ['../escape', '/absolute', '.git/config', 'C:\\secret', 'sub/../../other', 'NUL.txt'])
    assert.throws(() => locate(grant, invalid, { missing: true }));
  if (process.platform !== 'win32') {
    fs.symlinkSync(os.tmpdir(), path.join(home, 'link'));
    assert.throws(() => locate(grant, 'link/file', { missing: true }));
  }
  const dir = prepareChange(grant, 'make_folder', { path: 'pictures' });
  await applyChange(grant, dir);
  assert.match(listFiles(grant), /pictures\//);
  const create = prepareChange(grant, 'write_file', { path: 'note.txt', text: 'hello' });
  await applyChange(grant, create);
  const move = prepareChange(grant, 'move_file', { path: 'note.txt', to: 'pictures/note.txt' });
  fs.writeFileSync(path.join(home, 'pictures/note.txt'), 'not yours');
  await assert.rejects(applyChange(grant, move), /exists/);
  assert.equal(fs.readFileSync(path.join(home, 'note.txt'), 'utf8'), 'hello');
  const trash = prepareChange(grant, 'trash_file', { path: 'note.txt' });
  let trashed;
  await applyChange(grant, trash, (p) => {
    trashed = p;
  });
  assert.equal(trashed, path.join(grant.root, 'note.txt'));
  const scoped = folderGrant(home, [path.join(grant.root, 'workspace-data')]);
  assert.throws(() => locate(scoped, 'workspace-data/workspace.sqlite'));
  assert.doesNotMatch(findFiles(scoped, 'sqlite'), /workspace\.sqlite/);
  assert.match(findFiles(scoped, 'note'), /pictures\/note.txt/);
  await applyChange(scoped, prepareChange(scoped, 'copy_file', { path: 'note.txt', to: 'copy.txt' }));
  assert.equal(fs.readFileSync(path.join(home, 'copy.txt'), 'utf8'), 'hello');
});

test('follow-up edits use this chat’s last picture or its explicit attachment', async (t) => {
  const refs = [], alerts = [];
  const { space, thread, until } = fixture(t, {
    notify: (_chat, kind) => alerts.push(kind),
    image: async (_thread, task, _prompt, images) => {
      refs.push(images.map((f) => f.id));
      return [{ kind: 'image', id: task.id, path: '/fixture/image.png', name: 'image.png' }];
    }
  });
  const original = space.enqueue(thread.id, 'A fox', 'create');
  await until(() => thread.task.status === 'done');
  space.enqueue(thread.id, 'At night', 'edit');
  await until(() => thread.task.status === 'done');
  assert.deepEqual(refs, [[], [original]]);
  const other = space.thread(space.newChat());
  space.enqueue(other.id, 'At night', 'edit');
  await until(() => other.task.status === 'error');
  assert.deepEqual(alerts, ['picture', 'picture', 'attention']);
  assert.equal(refs.length, 2);
});

test('computer actions use a user-selected session, observed control and distinct approval', async (t) => {
  const calls = [],
    app = { pid: 20, bundle: 'fixture', name: 'Fixture app' };
  const { space, thread, until } = fixture(t, {
    appGrant: () => app,
    complete: async (_m, history) => {
      const last = history.at(-1).content;
      if (last.startsWith('Result of inspect_app')) return action('set_control', { id: 3, text: 'Hello' });
      if (last.startsWith('Result of set_control')) return 'Done';
      return action('inspect_app', {});
    },
    desktop: async (req) => {
      calls.push(req);
      return { revision: 'first', controls: [{ id: 3, role: 'field', name: 'Draft', set: true }] };
    }
  });
  space.enqueue(thread.id, 'Write Hello');
  await until(() => thread.task.status === 'review');
  assert.equal(calls.length, 1);
  assert.equal(space.reviewForDisplay(thread).canApproveAll, false);
  space.decide(thread.id, thread.task.review.ticket, true);
  await until(() => thread.task.status === 'done');
  assert.deepEqual(calls[1], { ...app, operation: 'set', id: 3, revision: 'first', text: 'Hello' });
  space.say(thread.id, 'Fill in the field again');
  await until(() => thread.task.status === 'review');
  assert.ok(space.reviewForDisplay(thread).canApproveAll);
  space.decide(thread.id, thread.task.review.ticket, true, 'tool');
  await until(() => thread.task.status === 'done');
  space.say(thread.id, 'Fill it in once more');
  await until(() => thread.task.status === 'done');
  assert.equal(thread.messages.findLast(m => m.tool === 'set_control').decision, 'automatic');
  assert.equal(calls.filter(req => req.operation === 'set').length, 3);
  assert.ok(space.needsApproval(thread, {}, { name: 'press_control', app }));
});

test('an invalid clipboard image rolls back its paste batch without changing earlier attachments', (t) => {
  const { space, thread } = fixture(t);
  const bytes = fs.readFileSync(path.join(__dirname, '../../server/tests/fixtures/tiny.png'));
  space.attach(thread.id, [bytes]);
  const [first] = thread.attachments;
  assert.throws(() => space.attach(thread.id, [bytes, Uint8Array.of(1, 2, 3)]), /Paste a PNG/);
  assert.throws(() => space.attach(thread.id, Array(10).fill(bytes)), /ten files/);
  assert.deepEqual(thread.attachments, [first]);
  assert.deepEqual(fs.readdirSync(path.dirname(first.path)), [path.basename(first.path)]);
  assert.deepEqual(fs.readFileSync(first.path), bytes);
});

test('schedules catch up once, stop aborts the worker, and drafts stay out of scheduled input', async (t) => {
  let signal;
  const { space, thread, home, until } = fixture(t, {
    complete: async (_model, _messages, s) => {
      signal = s;
      return new Promise((_resolve, reject) =>
        s.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
      );
    }
  });
  const note = path.join(home, 'note.txt');
  fs.writeFileSync(note, 'draft');
  space.attach(thread.id, [note]);
  space.setRoutine(thread.id, 'daily', 'Say hello', 'chat');
  const due = thread.routine.next + 3 * 86400000;
  space.tick(due);
  space.tick(due);
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.attachments.length, 1);
  assert.equal(thread.task.inputs.length, 0);
  await until(() => thread.task.status === 'working');
  assert.equal(signal.aborted, false);
  space.stop(thread.id);
  assert.equal(signal.aborted, true);
  assert.ok(thread.routine.next > due);
  space.setRoutine(thread.id, '');
  assert.equal(thread.routine, null);
});

test('automatic choice respects installation, available memory and image input', () => {
  const chat = [
    { id: 'large', fits: false, ready: true },
    { id: 'new', fits: true, ready: false },
    { id: 'mid', fits: true, ready: true },
    { id: 'vision', kind: 'vision', fits: true, ready: true }
  ];
  assert.equal(chooseChat({ chat }, 'auto').id, 'mid');
  assert.equal(chooseChat({ chat }, 'auto', true).id, 'vision');
  assert.throws(() => chooseChat({ chat }, 'new'));
  assert.ok(!toolCall('A literal example: ' + action('example', {})).call);
  assert.throws(() => toolCall('<tool_call>{'));
});

test('a proposed one-time routine needs approval and fires only once', async t => {
  const first = new Date(Date.now() + 3600000).toISOString();
  let started = 0;
  const {space,thread,until} = fixture(t,{complete:async(_model,messages) => messages.at(-1).content === 'Schedule a greeting' ? action('create_routine',{prompt:'Say hello',cadence:'once',first}) : 'Hello', routineStarted: () => { started++; }});
  space.enqueue(thread.id,'Schedule a greeting'); await until(()=>thread.task.status==='review'); assert.equal(thread.routine,null);
  space.decide(thread.id,thread.task.review.ticket,true); await until(()=>thread.task.status==='done');
  assert.equal(thread.routine.next, Date.parse(first)); assert.equal(started, 1); assert.match(thread.messages.at(-2).text, /keeps running in the background/); space.tick(Date.parse(first)); space.tick(Date.parse(first));
  await until(()=>thread.task.status==='done'); assert.equal(thread.routine,null); assert.equal(thread.messages.filter(m=>m.scheduled).length,1);
});

test('pause at a model boundary leaves tool execution suspended until explicit resume', async (t) => {
  let reply,
    count = 0;
  const { space, thread, until } = fixture(t, {
    complete: async () =>
      ++count === 1
        ? new Promise((resolve) => {
            reply = resolve;
          })
        : 'All done',
    image: async () => [{ id: 'picture', name: 'pic.png', path: '/fixture', kind: 'image' }]
  });
  space.enqueue(thread.id, 'Draw');
  await until(() => thread.task.status === 'working');
  space.pause(thread.id);
  reply(action('create_image', { prompt: 'fox' }));
  await until(() => thread.task.status === 'paused');
  assert.equal(thread.messages.length, 1);
  space.resume(thread.id);
  await until(() => thread.task.status === 'done');
  assert.equal(thread.messages.filter((m) => m.tool === 'create_image').length, 1);
  assert.equal(count, 2);
});
