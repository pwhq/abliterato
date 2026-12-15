import { mascot, mood, speak } from './mascot.js';
import {imageURL, preferences} from './host.js';
import { permissionGuide } from './permission.js';
import { closeOnboarding } from './onboarding.js';
import { toast } from './toast.js';
import { setMarkdown } from './markdown.js';
import { detailFields, node, toolCard } from './tool-card.js';
import { editableSteps, readSteps, updatePlanCard } from './plan-card.js';
import { updateGoalCard } from './goal-card.js';
import { composerHints, renderMentionMessage } from './composer-hints.js';
import { createGallery } from './gallery.js';
import { computerView } from './computer.js';
import { questionCard } from './question-card.js';

const api = window.abimg.workspace;
const el = (id) => document.getElementById(id);
const live = (task) => ['queued', 'working', 'review', 'question', 'paused'].includes(task?.status);
const drafts = new Map();
const questionDrafts = new Map();
let recall = null;
let hints;

function sentMessage(item) {
  return item.role === 'user' && !item.scheduled && !item.plan && !item.planStart &&
    !/^Start plan revision \d+\.$/.test(item.text || '');
}

function setDraft(text, history = null, mentions = []) {
  recall = history;
  hints.restore(text, mentions);
}

function browseMessages(event) {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const input = event.currentTarget, older = event.key === 'ArrowUp';
  if (input.selectionStart !== input.selectionEnd || !state || state.thread.id !== selected || state.thread.parentId) return;
  if (!older && !recall) return;

  // Leave vertical movement inside a multiline draft (including soft wraps) to the
  // textarea. Consecutive history keys walk whole entries even when one spans lines.
  const caret = input.selectionStart;
  const justRecalled = recall && input.value === recall.entries[recall.index]?.text && caret === input.value.length;
  if (!justRecalled && caret !== (older ? 0 : input.value.length)) {
    const style = getComputedStyle(input);
    const oneLine = parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    if (input.scrollHeight > Math.ceil(oneLine)) return;
  }

  if (!recall) {
    const entries = state.thread.messages.filter(sentMessage).map(({ text, mentions }) => ({ text, mentions }));
    if (!entries.length) return;
    recall = { entries, index: entries.length, draft: hints.draft(), caret };
  } else {
    // Edits to a recalled entry belong to this browsing session, never the transcript.
    recall.entries[recall.index] = hints.draft();
  }
  event.preventDefault();
  const next = recall.index + (older ? -1 : 1);
  if (next < 0) return;
  if (next === recall.entries.length) {
    const { draft, caret } = recall;
    setDraft(draft.text, null, draft.mentions);
    input.setSelectionRange(caret, caret);
  } else {
    recall.index = next;
    hints.restore(recall.entries[next].text, recall.entries[next].mentions);
    input.setSelectionRange(input.value.length, input.value.length);
  }
}
// Pictures are made and changed by asking: the chat model has the image tools. The prompt hints at the next step.
function hint() {
  el('chatInput').placeholder = state?.thread.task?.question ? 'Or answer in your own words…' : state?.thread.task?.recoveryPaused ? 'Tell Abliterato what to try next…' : state?.thread.task?.goalBlocked ? 'Reply to continue working on your goals…' : live(state?.thread.task)
    ? 'Add to this, or line up what’s next…'
    : state?.thread.chatMode === 'plan' ? 'What would you like to plan?'
    : state?.thread.attachments.some((f) => f.kind === 'image')
      ? 'What should change in this picture?'
      : 'Message Abliterato…';
}
// Messages waiting to send: after the current task, or once chat has finished downloading.
function renderLater() {
  const t = state.thread,
    busy = live(t.task);
  const next = (t.later || []).find(item => (item.chatMode || 'chat') === (t.chatMode || 'chat'));
  el('laterList').replaceChildren(
    ...(t.later || []).map(item => {
      const row = node('div', null, 'later-item'),
        remove = button('', () => api.unlater(t.id, item.id).then(refresh), 'x');
      const edit = node('button', item.text, 'later-text');
      edit.type = 'button';
      edit.title = 'Change this message';
      edit.onclick = handle(async () => {
        await api.unlater(t.id, item.id);
        setDraft(item.text, null, item.mentions);
        el('chatInput').focus();
        await refresh();
      });
      row.dataset.ico = 'clock';
      row.append(edit);
    const heldMode = (item.chatMode || 'chat') !== (t.chatMode || 'chat');
    row.title = heldMode ? `Waiting for ${item.chatMode === 'plan' ? 'Plan mode' : 'Chat mode'}` : t.waitingAfterUndo ? 'Waiting for you to send again' : item.held ? 'Sends when chat is ready' : 'Sends after the current task';
    if (heldMode) row.append(node('small', row.title));
    if (!busy && item === next) {
        const now = button('', () => api['send-later'](t.id).then(refresh), 'arrow-up');
        now.className = 'later-act';
        now.setAttribute('aria-label', 'Send this now');
        now.title = 'Send this now';
        row.append(now);
      }
      remove.className = 'later-act';
      remove.setAttribute('aria-label', `Remove “${item.text.slice(0, 40)}” from the waiting list`);
      row.append(remove);
      return row;
    })
  );
}
let followingReply = true;
let lastScrollTop = 0;
function syncScrollIntent() {
  const scroll = el('threadScroll');
  if (scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 32) followingReply = true;
  else if (scroll.scrollTop < lastScrollTop - 1) followingReply = false;
  lastScrollTop = scroll.scrollTop;
}
function followReply() {
  if (!followingReply || messageMenuFor || state?.thread.task?.question) return;
  const scroll = el('threadScroll');
  scroll.scrollTop = scroll.scrollHeight;
  lastScrollTop = scroll.scrollTop;
}
let state,
  selected = preferences.getItem('abliterato.chat'),
  request = 0,
  boot = true,
  gallery,
  computer,
  panel = {},
  welcome;

// In a narrow window the sidebar is a drawer over the chat; rail() opens and closes that drawer and does nothing
// in a wide one, where the sidebar stays put until the person collapses it.
function rail(open) {
  const narrow = matchMedia('(max-width: 800px)').matches;
  el('workspace').classList.toggle('rail-open', open && narrow);
  el('toggleRail').setAttribute('aria-expanded', String(narrow ? open : !el('workspace').classList.contains('rail-closed')));
  document.querySelector('.conversation').inert = open && narrow;
}
function sidebar(open) {
  if (matchMedia('(max-width: 800px)').matches) return rail(open);
  el('workspace').classList.toggle('rail-closed', !open);
  preferences.setItem('abliterato.sidebar', open ? '1' : '0');
  rail(false);
}

function error(message) {
  toast(message, 'error');
}
function handle(fn) {
  return async (event) => {
    try {
      error('');
      await fn(event);
    } catch (e) {
      error(e.message);
    }
  };
}
function button(label, fn, ico) {
  const b = node('button', label, 'work-button');
  b.type = 'button';
  if (ico) b.dataset.ico = ico;
  b.onclick = handle(fn);
  return b;
}
function choices(select, items, value) {
  const signature = JSON.stringify(items);
  if (select.dataset.choices !== signature) {
    select.replaceChildren(...items.map(([key, label]) => new Option(label, key)));
    select.dataset.choices = signature;
  }
  select.value = value;
}
const compact = matchMedia('(max-width: 800px)');
// Plain text only: quoted markup and tool calls in model reasoning never become controls.
function thoughtSection(text, label = 'Thought process') {
  const section = node('details', null, 'reply-thoughts');
  section.append(node('summary', label), node('p', text));
  return section;
}

// fresh: the message arrived while the chat was open, so its figure hops and its picture resolves.
function renderMessage(m, fresh) {
  const article = node('article', null, 'work-message');
  article.id = `message-${m.id}`;
  article.dataset.role = m.role;
  article.classList.toggle('fresh', !!fresh);
  if (m.thoughts) {
    const section = thoughtSection(m.thoughts);
    section.open = !!(fresh && panel.thoughts?.open);
    article.append(section);
    if (m.role === 'status' && !m.text) return article;
  }
  if (m.goalRun) {
    article.dataset.role = 'goal';
    article.append(node('details', null, 'goal-card'));
    return article;
  }
  if (m.plan) {
    article.dataset.role = 'plan';
    const card = node('section', null, 'plan-card');
    card.dataset.revisionId = m.id;
    article.append(card);
    return article;
  }
  if (m.planModeSuggestion) {
    article.dataset.role = 'plan-suggestion';
    const card = node('section', null, 'plan-suggestion'), heading = node('h3', 'Plan mode may help'), reason = node('div', null, 'plan-suggestion-reason');
    setMarkdown(reason, m.planModeSuggestion.reason);
    card.append(heading, reason);
    const t = state.thread, source = t.messages.find((item) => item.id === m.planModeSuggestion.sourceMessageId);
    const canChoose = m.planModeSuggestion.state === 'available' &&
      m.planModeSuggestion.taskId === t.task?.id && !live(t.task) && t.chatMode !== 'plan' && !t.task?.goalId &&
      t.messages.findLast((item) => item.role === 'user')?.id === source?.id;
    if (canChoose) {
      const actions = node('div', null, 'plan-suggestion-actions');
      actions.append(
        button('Not Now', handle(async () => {
          await api['plan-suggestion-dismiss'](t.id, m.id);
          await refresh();
        }), 'x'),
        button('Plan This Request', handle(async () => {
          await api['plan-suggestion'](t.id, m.id);
          await refresh();
        }), 'pencil')
      );
      card.append(actions);
    } else if (m.planModeSuggestion.state !== 'accepted') {
      card.append(node('small', m.planModeSuggestion.state === 'dismissed' ? 'Suggestion dismissed' : 'You can switch to Plan mode from the composer at any time.'));
    }
    article.append(card);
    return article;
  }
  const body = node('div');
  if (m.role === 'user' && m.mentions?.length) renderMentionMessage(body, m, handle(openChat));
  else setMarkdown(body, m.text || '', false, m.role === 'assistant');
  if (m.role === 'action' || (m.role === 'status' && m.decision === 'declined')) {
    const status = m.goalFailed ? 'Did not finish' : m.decision === 'declined' ? 'Declined' : m.decision === 'approved' ? 'Approved · finished' : m.decision === 'automatic' ? 'Ran without asking' : 'Finished';
    const source = m.call || { name: m.tool }, call = { ...source, arguments: { ...(source.arguments || {}) } };
    if (m.helperId && ['message_helper', 'stop_helper'].includes(call.name)) {
      call.arguments = { helper: state.helpers?.find((helper) => helper.id === m.helperId)?.title || 'Helper', ...(call.name === 'message_helper' ? { text: call.arguments?.text } : {}) };
    }
    article.append(toolCard(call, status, body));
  } else {
    const heading = node(
      'h3',
      m.role === 'user'
        ? m.scheduled
          ? 'Routine'
          : 'You'
        : m.role === 'status'
          ? 'Activity'
          : 'Abliterato'
    );
    if (m.model) heading.title = m.model;
    if (m.role === 'assistant') heading.prepend(mascot(fresh && 'happy'));
    article.prepend(heading);
    article.append(body);
  }
  for (const file of m.files || []) {
    if (file.kind !== 'image') {
      const b = button(file.name, () => gallery.open(file.id, b), 'files');
      b.dataset.fileId = file.id; article.append(b);
      continue;
    }
    const b = button('', () => gallery.open(file.id, b));
    b.className = 'work-image';
    b.dataset.fileId = file.id;
    b.setAttribute('aria-label', `Preview ${file.name}`);
    const image = node('img');
    image.width = 320;
    image.onload = () => {
      image.width = Math.max(1, Math.floor(Math.min(320, image.naturalWidth, 360 * image.naturalWidth / image.naturalHeight)));
    };
    image.onerror = () => { b.textContent = `${file.name} · image unavailable`; };
    image.src = imageURL(file.path, 640);
    image.alt = file.description || file.name;
    image.loading = 'lazy';
    const caption = node('span', null, 'image-caption');
    caption.setAttribute('aria-hidden', 'true');
    caption.append(node('span', file.name), node('span', 'Preview'));
    b.append(image, caption);
    article.append(b);
  }
  if (sentMessage(m) && !state.thread.parentId && api.branch) {
    const more = button('', () => openMessageMenu(more, m.id), 'ellipsis-vertical');
    more.className = 'message-more';
    more.setAttribute('aria-label', 'Options for your message');
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('pointerdown', (event) => event.stopPropagation());
    article.append(more);
  }
  return article;
}
function reviewButtons(review, submit, allowSite) {
  const row = node('div', null, 'work-row');
  const decide = async (yes, remember = false) => {
    const choices = row.querySelectorAll('button');
    for (const choice of choices) choice.disabled = true;
    try {
      await submit(yes, remember);
      await refresh();
    } finally {
      for (const choice of choices) choice.disabled = false;
    }
  };
  row.append(button('Decline', () => decide(false), 'x'));
  const once = button(review.requests ? `Approve ${review.requests.length} Requests` : 'Approve This Step', () => decide(true), 'check');
  if (review.canApproveAll) {
    const approvals = node('div', null, 'work-row');
    const all = button('Approve All', () => decide(true, 'tool'), 'check-check');
    if (review.name === 'web_request') {
      all.dataset.info = 'Approve All lets this chat and its helpers read from and send data to any public site without asking again.';
      row.prepend(node('small', all.dataset.info, 'web-approval-scope'));
    } else all.dataset.info = 'Approve this step and future uses of the same tool in this chat.';
    all.setAttribute('aria-description', all.dataset.info);
    approvals.append(all, once);
    row.append(approvals);
  } else row.append(once);
  if (allowSite && review.request && ['GET', 'HEAD'].includes(review.request.method) && review.request.body === undefined)
    row.append(button('Always Allow This Site', () => decide(true, true), 'shield-check'));
  return row;
}
function webRequestFields(request) {
  return detailFields([['Method', request.method], ['Address', request.url], ['What will be sent', request.body]]);
}
function reviewPanel(task) {
  const box = node('section', null, 'work-review'),
    head = node('header'),
    r = task.review, threadId = selected;
  const heading = node('h3', r.request ? 'Allow this web request?' : r.label);
  heading.id = 'approval-title';
  box.setAttribute('aria-labelledby', heading.id);
  const titles = node('div');
  titles.append(node('span', 'Needs your approval', 'review-state'), heading);
  head.append(mascot('waiting'), titles);
  box.append(head);
  if (r.request) box.append(detailFields([['Method', r.request.method], ['Address', r.request.url]]));
  if (r.requests) box.append(...r.requests.map(webRequestFields));
  if (r.root) box.append(detailFields([['Connected folder', r.root]]));
  for (const [label, text] of [
    ['Current contents', r.before],
    ['Proposed contents', r.after],
    [r.name === 'create_routine' ? 'What it will do' : r.name === 'web_request' ? 'What will be sent' : r.name === 'computer_command' ? 'Command' : 'Text to enter', r.text]
  ]) {
    if (typeof text === 'string') {
      const group = node('div', null, 'review-group');
      group.append(node('h4', label), node('pre', text || '(empty)', 'review-copy'));
      box.append(group);
    }
  }
  const row = reviewButtons(r, (yes, remember) => api.review(threadId, r.ticket, yes, remember),
    r.name === 'web_request' && state.thread.askBeforeEachStep && state.thread.chatMode !== 'plan' && !task.planId && !task.goalId);
  row.classList.add('review-buttons');
  box.append(row);
  return { box };
}
function taskMood(task) {
  if (task.status === 'queued') return 'idle';
  if (task.status === 'paused') return 'sleeping';
  if (typeof task.partial === 'string') return task.partial ? 'talking' : 'thinking';
  return /^(create|edit)_image$/.test(task.tool) ? 'drawing' : 'working';
}
// The reply in progress: the figure acts out what the task is doing, above the words or the picture it is making.
function turnPanel(task) {
  const box = node('section', null, 'work-turn'),
    status = node('div', null, 'turn-status'),
    head = node('header'),
    guy = mascot(taskMood(task)),
    title = node('h3'),
    dots = node('span', null, 'typing-dots'),
    partial = node('div'),
    thoughts = thoughtSection('', 'Details'),
    canvas = node('div', null, 'work-pending'),
    progress = node('progress', null, 'image-progress');
  progress.setAttribute('aria-label', 'Image generation progress');
  canvas.append(progress);
  dots.append(node('i'), node('i'), node('i'));
  partial.id = 'partialReply';
  head.append(guy, title, dots);
  status.append(head, thoughts);
  box.append(status, partial, canvas);
  return { box, guy, title, dots, thoughts, partial, canvas, progress };
}
function updateImageProgress(progress, step) {
  if (!step) {
    progress.removeAttribute('value');
    return;
  }
  progress.max = step.total;
  progress.value = step.done;
}
function renderTurn(now, activity, text, thoughts, phase) {
  const waiting = activity === 'Replying' && now === 'thinking';
  panel.title.textContent = activity === 'Replying' && now === 'talking' ? 'Abliterato' : activity;
  mood(panel.guy, now);
  panel.dots.hidden = now !== 'thinking';
  panel.canvas.hidden = now !== 'drawing';
  panel.thoughts.hidden = !thoughts && !waiting;
  if (panel.thoughts.hidden) panel.thoughts.open = false;
  const detail = thoughts || (waiting ? phase || 'Waiting for the first output from the local model.' : '');
  const body = panel.thoughts.lastElementChild;
  if (body.textContent !== detail) body.textContent = detail;
  setMarkdown(panel.partial, text || '', true, true);
}
function endedRow(task, fresh) {
  const box = node('div', null, 'work-row');
  box.append(mascot(task.status === 'error' && 'sad', { settled: !fresh }));
  if (!state.thread.parentId) {
    box.append(button('Use Last Request', () => {
      if (el('sendChat').disabled || selected !== state.thread.id) return;
      const input = el('chatInput');
      const source = state.thread.messages.find(m => m.role === 'user' && m.requestId === task.id && m.text === task.prompt);
      setDraft(task.prompt, null, source?.mentions);
      input.focus();
      el('composer').requestSubmit();
    }, 'rotate-ccw'));
  }
  return { box };
}
// A panel stays in place for as long as it describes the same step, so its figure keeps moving and focus is kept.
function renderTask(task, before) {
  const card = el('taskCard'),
    ended = ['error', 'interrupted', 'stopped'].includes(task?.status),
    key = live(task) || ended ? `${task.id} ${task.review?.ticket || task.question?.ticket || (ended ? task.status : 'turn')}${task.review?.canApproveAll ? ':all' : ''}` : '';
  const threadId = state.thread.id;
  if (before?.question && before.question.ticket !== task?.question?.ticket) {
    const history = el(`message-${before.question.ticket}`);
    if (history) history.hidden = false;
  }
  if (task?.question) el(`message-${task.question.ticket}`).hidden = true;
  else questionDrafts.delete(threadId);
  card.dataset.state = task?.status || 'idle';
  if (panel.key !== key) {
    if (!key) panel = {};
    else if (task.question) {
      const { ticket } = task.question;
      const saved = questionDrafts.get(threadId);
      const draft = saved?.ticket === ticket ? saved : { ticket, answers: [] };
      questionDrafts.set(threadId, draft);
      panel = questionCard(task.question, draft, async values => {
        await api['answer-questions'](threadId, ticket, values);
        await refresh();
        if (selected === threadId && document.activeElement === document.body) el('chatInput').focus({ preventScroll: true });
      });
    } else if (task.status === 'review' && !state.thread.parentId) panel = reviewPanel(task);
    else if (task.status === 'review') panel = helperApprovalWait(task);
    else panel = ended ? endedRow(task, before?.id === task.id && live(before)) : turnPanel(task);
    panel.key = key;
    card.replaceChildren(...(key ? [panel.box] : []));
    if (task?.question && followingReply) card.scrollIntoView({ block: 'start' });
  }
  if (panel.partial) {
    renderTurn(taskMood(task), task.activity, task.partial, task.thoughts, task.replyPhase);
    if (!panel.canvas.hidden) updateImageProgress(panel.progress, task.imageProgress);
  }
}
function helperApprovalWait(task) {
  const box = node('section', null, 'work-turn helper-approval-wait');
  box.append(mascot('waiting'), node('h3', 'Needs your approval in the main chat'), node('p', task.activity));
  return { box };
}

let helperElapsedTimer = null;
const helperUi = new Map();
function renderHelpers() {
  const panel = el('helperCards'), helpers = state.thread.parentId ? [] : state.helpers || [];
  const previous = new Map([...panel.children].map((card) => [card.dataset.helperId, card]));
  let restoreFocus = null;
  const cards = helpers.map((helper) => {
    const old = previous.get(helper.id), signature = JSON.stringify([helper.status, helper.activity, helper.summary, helper.review]);
    let ui = helperUi.get(helper.id) || { note: '', formOpen: false, detailsOpen: false };
    if (old) {
      const form = old.querySelector('.helper-followup'), field = form?.querySelector('textarea');
      if (field) ui.note = field.value;
      if (form) ui.formOpen = !form.hidden;
      ui.detailsOpen = old.querySelector('details')?.open || ui.detailsOpen;
      if (old.contains(document.activeElement)) {
        const active = document.activeElement;
        restoreFocus = { id: helper.id, label: active.getAttribute('aria-label') || active.textContent.trim(), text: active.matches('textarea') };
      }
      helperUi.set(helper.id, ui);
      if (old.dataset.signature === signature) {
        old.dataset.state = helper.status;
        return old;
      }
    }
    const card = node('section', null, 'helper-card');
    card.dataset.helperId = helper.id;
    card.dataset.state = helper.status;
    card.dataset.signature = signature;
    const heading = node('header'), copy = node('div'), title = node('strong', helper.title), status = node('small');
    const labels = { queued: 'Queued', working: 'Working', review: 'Needs approval', paused: 'Paused', done: 'Done', error: 'Needs attention', stopped: 'Stopped', interrupted: 'Interrupted' };
    status.textContent = `${labels[helper.status] || helper.status}${helper.activity && ['queued', 'working', 'review', 'paused'].includes(helper.status) ? ` · ${helper.activity}` : ''}`;
    copy.append(title, status);
    const open = button('Open', async () => { selected = helper.id; await refresh(); rail(false); }, 'arrow-up-right');
    heading.append(copy, open);
    card.append(heading);
    if (helper.status === 'working') {
      const partial = node('div', null, 'markdown helper-partial');
      setMarkdown(partial, helper.partial, true, true);
      card.append(partial);
    } else if (helper.summary && ['done', 'error', 'stopped', 'interrupted'].includes(helper.status)) {
      const summary = node('div', null, 'markdown helper-summary');
      setMarkdown(summary, helper.summary);
      card.append(summary);
    }
    if (helper.review) {
      const review = node('div', null, 'helper-review');
      review.append(node('strong', helper.review.label || 'Review this helper’s request'));
      if (helper.review.requests) review.append(...helper.review.requests.map(webRequestFields));
      else if (helper.review.request) review.append(webRequestFields(helper.review.request));
      else if (helper.review.root) review.append(detailFields([['Connected folder', helper.review.root], ['Path', helper.review.path], ['Current contents', helper.review.before], ['Proposed contents', helper.review.after], ['Destination', helper.review.to]]));
      else if (helper.review.app) review.append(detailFields([['App', helper.review.app.name], ['Text to enter', helper.review.text]]));
      const threadId = state.thread.id;
      const actions = reviewButtons(helper.review, (yes, remember) => api['helper-review'](threadId, helper.id, helper.review.ticket, yes, remember),
        state.thread.askBeforeEachStep && state.thread.chatMode !== 'plan' && !state.thread.task?.goalId);
      review.append(actions);
      card.append(review);
    }
    if (['queued', 'working', 'review', 'paused'].includes(helper.status)) {
      const actions = node('div', null, 'helper-actions');
      if (helper.status !== 'review') {
        const toggle = button('Add a note', () => { const form = card.querySelector('form'); form.hidden = !form.hidden; ui.formOpen = !form.hidden; }, 'message-circle');
        actions.append(toggle);
        const form = node('form', null, 'helper-followup');
        form.hidden = !ui.formOpen;
        const field = node('textarea');
        field.rows = 2;
        field.maxLength = 4000;
        field.value = ui.note;
        field.oninput = () => { ui.note = field.value; };
        field.placeholder = 'Add to this helper’s task…';
        field.setAttribute('aria-label', `Message helper ${helper.title}`);
        const send = button('Send Note', async () => { await api['helper-message'](state.thread.id, helper.id, field.value); ui.note = ''; ui.formOpen = false; await refresh(); }, 'arrow-up');
        form.onsubmit = (event) => { event.preventDefault(); send.click(); };
        form.append(field, send);
        actions.append(form);
      }
      actions.append(button('Stop', () => api['helper-stop'](state.thread.id, helper.id).then(refresh), 'square'));
      card.append(actions);
    }
    const elapsed = node('small', '', 'helper-elapsed');
    elapsed.dataset.started = String(helper.createdAt);
    if (['queued', 'working', 'review', 'paused'].includes(helper.status)) card.append(elapsed);
    return card;
  });
  panel.replaceChildren(...cards);
  if (restoreFocus) {
    const card = panel.querySelector(`[data-helper-id="${CSS.escape(restoreFocus.id)}"]`),
      target = restoreFocus.text
        ? card?.querySelector('textarea')
        : [...(card?.querySelectorAll('button') || [])].find((item) => item.getAttribute('aria-label') === restoreFocus.label || item.textContent.trim() === restoreFocus.label) || card?.querySelector('button');
    target?.focus({ preventScroll: true });
  }
  if (helpers.some((helper) => ['queued', 'working', 'review', 'paused'].includes(helper.status))) {
    if (!helperElapsedTimer) helperElapsedTimer = setInterval(() => {
      for (const item of panel.querySelectorAll('.helper-elapsed')) {
        const seconds = Math.max(0, Math.floor((Date.now() - Number(item.dataset.started)) / 1000));
        item.textContent = seconds < 60 ? `Working for ${seconds}s` : `Working for ${Math.floor(seconds / 60)}m`;
      }
    }, 1000);
  } else if (helperElapsedTimer) {
    clearInterval(helperElapsedTimer);
    helperElapsedTimer = null;
  }
}
export function greet() {
  const guy = mascot('greet', { detail: 'medium' });
  if (welcome) welcome.replaceWith(guy);
  else el('chatWelcome').prepend(guy);
  welcome = guy;
}
function renderModels() {
  const t = state.thread,
    chat = state.models.chat,
    preferred = chat.find((m) => m.fits && m.ready);
  choices(
    el('chatModel'),
    [
      ['auto', preferred ? `Auto · ${preferred.name}` : 'Automatic'],
      ...chat.filter((m) => m.ready || m.id === t.chatModel).map((m) => [m.id, m.name])
    ],
    t.chatModel
  );
  choices(
    el('imageModel'),
    state.models.image.map((m) => [m.id, m.name]),
    t.imageModel
  );
  el('workQuality').value = t.quality;
  const rows = chat
    .filter((m) => m.downloadable)
    .map((m) => {
      const row = node('div', null, 'model-row'),
        name = node('div', m.name),
        more = node('button', null, 'info');
      more.type = 'button';
      more.dataset.ico = 'info';
      more.dataset.info = `${m.detail || m.name}. Apache 2.0 license.`;
      more.setAttribute('aria-label', more.dataset.info);
      name.append(' ', more, node('small', `${(m.bytes / 1e9).toFixed(1)} GB${m.fits ? '' : ' · too big for this computer'}`));
      row.append(name);
      if (m.ready) row.append(node('span', 'On this computer'));
      else if (state.download?.id === m.id) {
        const { done, total } = state.download;
        row.append(
          button(`Pause${total ? ` (${Math.round((100 * done) / total)}%)` : ''}`, () => api['pause-download'](), 'pause')
        );
      } else {
        const b = button(
          m.present ? 'Check Files' : 'Download',
          async () => {
            await api.download(m.id);
            await refresh();
          },
          m.present ? 'shield-check' : 'download'
        );
        b.disabled = !!state.download;
        row.append(b);
      }
      return row;
    });
  el('modelDownloads').replaceChildren(...rows);
}
function renderSettings() {
  const t = state.thread;
  el('workBackground').checked = state.background;
  el('autoCompactSetting').hidden = !api['auto-compact'];
  el('autoCompact').checked = state.autoCompact !== false;
  el('folderName').textContent = t.folder || 'No folder connected.';
  el('forgetFolder').hidden = !t.folder;
  el('appName').textContent = t.app ? `Connected app: ${t.app.name}` : 'No app connected.';
  el('forgetApp').hidden = !t.app;
  const every = { once: 'Once', hourly: 'Every hour', daily: 'Every day', weekly: 'Every week' };
  el('nextRoutine').textContent = t.routine
    ? `${t.chatMode === 'plan' ? 'Deferred in Plan mode. ' : ''}${every[t.routine.cadence]}, next on ${new Date(t.routine.next).toLocaleString()}: “${t.routine.prompt}”`
    : 'No routine. Ask for one in the chat.';
  el('stopRoutine').hidden = !t.routine;
}
// The ⋮ menu on a chat row: rename it, show it in the file manager, or delete it.
let menuFor = null, messageMenuFor = null;
function closeThreadMenu(refocus) {
  if (!menuFor) return;
  const { trigger } = menuFor;
  menuFor = null;
  el('threadMenu').hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (refocus && trigger.isConnected) trigger.focus();
}
function openThreadMenu(trigger, id) {
  if (menuFor?.id === id) return closeThreadMenu(true);
  closeThreadMenu();
  const menu = el('threadMenu'),
    box = trigger.getBoundingClientRect();
  menuFor = { id, trigger };
  menu.querySelector('[data-act="compact"]').hidden = !api.compact;
  menu.querySelector('[data-act="locate"]').textContent =
    { darwin: 'Show in Finder', win32: 'Show in File Explorer' }[state.platform] || 'Show in Folder';
  menu.hidden = false;
  menu.style.setProperty('left', `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`);
  menu.style.setProperty('top', `${Math.min(box.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`);
  trigger.setAttribute('aria-expanded', 'true');
  menu.querySelector('button').focus();
}
function closeMessageMenu(refocus) {
  if (!messageMenuFor) return;
  const { trigger } = messageMenuFor;
  messageMenuFor = null;
  el('messageMenu').hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (refocus && trigger.isConnected) trigger.focus();
}
function openMessageMenu(trigger, messageId) {
  if (messageMenuFor?.messageId === messageId) return closeMessageMenu(true);
  closeMessageMenu();
  const menu = el('messageMenu'), box = trigger.getBoundingClientRect();
  messageMenuFor = { threadId: state.thread.id, messageId, trigger };
  menu.querySelector('[data-act="undo"]').hidden = !state.thread.canUndoMessages;
  menu.hidden = false;
  menu.style.setProperty('left', `${Math.max(8, Math.min(box.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`);
  menu.style.setProperty('top', `${Math.min(box.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`);
  trigger.setAttribute('aria-expanded', 'true');
  menu.querySelector('button:not([hidden])').focus();
}
// Rename in place: the row's title becomes a field. Enter or clicking away saves; Escape leaves it as it was.
let renaming = false;
function renameThread(id) {
  const row = [...el('threadList').children].find((item) => item.dataset.id === id);
  if (!row) return;
  const title = row.querySelector('.thread-open span'),
    field = node('input', null, 'thread-rename');
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    renaming = false;
    const name = field.value.trim();
    try {
      if (save && name && name !== title.textContent) await api.rename(id, name);
    } catch (e) {
      error(e.message);
    }
    await refresh();
  };
  renaming = true;
  field.type = 'text';
  field.maxLength = 80;
  field.value = title.textContent;
  field.setAttribute('aria-label', 'Chat name');
  field.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  };
  field.onblur = () => finish(true);
  row.classList.add('renaming');
  row.append(field);
  field.focus();
  field.select();
}
async function threadAction(act, id) {
  if (act === 'rename') return renameThread(id);
  if (act === 'locate') await api.locate(id);
  if (act === 'compact') await api.compact(id);
  if (act === 'remove') {
    await api.remove(id);
    await refresh();
    if (!state.threads.some((t) => t.id === id)) {
      drafts.delete(id);
      toast('Chat deleted', 'success');
    }
    return;
  }
  await refresh();
}
async function messageAction(act, threadId, messageId) {
  closeMessageMenu(true);
  if (act === 'fork') {
    selected = await api.branch(threadId, messageId);
    await refresh();
    rail(false);
    el('chatInput').focus();
    return;
  }
  if (act === 'undo') {
    const result = await api['undo-request'](threadId, messageId, !!el('chatInput').value);
    if (!result) return; // The person canceled the native warning.
    drafts.set(threadId, { text: result.text, mentions: result.mentions });
    await refresh();
    if (selected === threadId) {
      setDraft(result.text, null, result.mentions);
      el('chatInput').dispatchEvent(new Event('input'));
      el('chatInput').focus();
    }
  }
}
function filterThreads() {
  const words = el('chatSearch').value.trim().toLowerCase();
  for (const row of el('threadList').children) row.hidden = !!words && !row.dataset.title.includes(words);
}
async function openChat(id) {
  if (!state.threads.some(t => t.id === id)) throw new Error('That chat is no longer available.');
  selected = id;
  await refresh();
  rail(false);
  el('chatInput').focus();
}
function render(prev) {
  const t = state.thread,
    task = t.task,
    switched = prev?.id !== t.id;
  computer.update(t);
  syncScrollIntent();
  el('chatTitle').textContent = t.title;
  el('workspace').dataset.helper = t.parentId ? 'true' : 'false';
  el('backToParent').hidden = !t.parentId;
  el('chatOptions').hidden = !!t.parentId;
  el('workSettings').hidden = !!t.parentId;
  if (switched) {
    followingReply = true;
    if (prev) drafts.set(prev.id, { ...hints.draft(), recall });
    const draft = drafts.get(t.id);
    setDraft(draft?.text || '', draft?.recall, draft?.mentions);
    gallery.close(false);
    el('appPicker').hidden = true;
    error('');
  }
  if (!renaming) el('threadList').replaceChildren(
    ...state.threads.map((item) => {
      const row = node('div', null, 'thread-row'),
        more = button('', () => openThreadMenu(more, item.id), 'ellipsis-vertical');
      const b = button('', () => openChat(item.id));
      b.classList.add('thread-open');
      b.append(node('span', item.title));
      row.dataset.title = item.title.toLowerCase();
      row.dataset.id = item.id;
      more.className = 'thread-more';
      more.setAttribute('aria-label', `Options for ${item.title}`);
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.addEventListener('pointerdown', (e) => e.stopPropagation()); // its own click toggles the menu
      row.append(b, more);
      if (item.id === t.id) {
        b.setAttribute('aria-current', 'true');
        row.classList.add('current');
      }
      if (live({ status: item.state }) || item.scheduled) {
        const note = node(
          'small',
          { queued: 'Queued', working: 'Working', review: 'Needs approval', question: 'Needs your answer', paused: 'Paused' }[item.state] ||
            'Routine'
        );
        if (live({ status: item.state }))
          note.prepend(
            mascot({ working: 'working', review: 'waiting', question: 'waiting', paused: 'sleeping' }[item.state], {
              detail: 'tiny',
              settled: item.state === 'review' || item.state === 'question'
            })
          );
        b.append(note);
      }
      return row;
    })
  );
  filterThreads();
  if (!t.messages.length && (switched || el('chatWelcome').hidden)) greet();
  // An empty chat gathers the greeting, the composer and the suggestions in the middle of the window.
  const empty = !t.messages.length && !live(task) && !t.later?.length;
  const conversation = document.querySelector('.conversation'), composer = el('composer');
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches && !el('workspace').inert;
  const moveComposer = motion && prev && empty !== conversation.classList.contains('fresh');
  const oldTop = moveComposer && composer.getBoundingClientRect().top;
  el('chatWelcome').hidden = !empty;
  el('welcomeChips').hidden = !empty || !!t.parentId;
  conversation.classList.toggle('fresh', empty);
  if (switched || prev.messages.length > t.messages.length) {
    closeMessageMenu(false);
    el('messages').replaceChildren(...t.messages.map((m) => renderMessage(m)));
  } else el('messages').append(...t.messages.slice(prev.messages.length).map((m) => renderMessage(m, true)));
  const sources = new Map(state.threads.map(chat => [chat.id, chat.title]));
  for (const link of el('messages').querySelectorAll('.chat-reference')) {
    link.disabled = !sources.has(link.dataset.chatId);
    link.title = link.disabled ? 'Chat unavailable' : `Open ${sources.get(link.dataset.chatId)}`;
    if (link.disabled) link.setAttribute('aria-label', `${link.textContent} (chat unavailable)`);
    else link.removeAttribute('aria-label');
  }
  hints.refresh();
  if (messageMenuFor && prev.canUndoMessages !== t.canUndoMessages) closeMessageMenu(true);
  renderTask(task, switched ? null : prev.task);
  gallery.update(t);
  el('compactStatus').hidden = !t.compactPending;
  renderHelpers();
  const planning = t.chatMode === 'plan';
  el('planMode').hidden = !!t.parentId || !api['set-mode'];
  el('planMode').setAttribute('aria-pressed', String(planning));
  el('planMode').title = planning ? 'Planning only. Select to return to Chat without starting the draft.' : 'Research and draft a plan before taking action';
  el('welcomeChips').hidden ||= planning;
  const pinned = el('goalProgress');
  pinned.hidden = planning || !task?.goalId;
  el('editGoals').hidden = pinned.hidden || !live(task);
  for (const entry of t.messages.filter(item => item.goalRun)) {
    const article = el(`message-${entry.id}`);
    const current = !planning && task?.goalId === entry.id;
    const active = current && live(task);
    article.hidden = current;
    if (active) el('editGoals').onclick = () => {
      const dialog = el('goalEditor');
      dialog.dataset.thread = t.id;
      dialog.dataset.entry = entry.id;
      dialog.dataset.revision = String(entry.goalRun.revision);
      el('goalTitles').value = entry.goalRun.items.map(item => item.title).join('\n') || task.prompt;
      el('goalEditError').hidden = true;
      el('planGoalEditHint').hidden = !t.messages.some(item => item.execution?.taskId === task.id);
      dialog.showModal();
    };
    updateGoalCard((current ? pinned : article).querySelector('.goal-card'), entry, active ? task : null, id => {
      const result = el(`message-${id}`);
      if (!result) return;
      followingReply = false;
      const detail = result.querySelector('details.tool-card');
      if (detail) detail.open = true;
      result.tabIndex = -1;
      result.focus({ preventScroll: true });
      result.scrollIntoView({ block: 'center' });
    });
  }
  const revisions = new Map(t.messages.filter(m => m.plan).map(m => [m.id, m]));
  const latest = t.messages.findLast(m => m.plan);
  for (const card of el('messages').querySelectorAll('.plan-card')) {
    const item = revisions.get(card.dataset.revisionId);
    updatePlanCard(card, item, { latest: item === latest, planning, busy: live(task) || state.helpers?.some(h => live(h)),
      waiting: !!t.later?.length, task, button, start: () => api['start-plan'](t.id, item.id).then(refresh),
      edit: () => {
        const dialog = el('planEditor');
        dialog.dataset.thread = t.id;
        dialog.dataset.revision = item.id;
        el('planGoal').value = item.plan.goal;
        el('planOutcomes').value = (item.plan.goals || [item.plan.goal]).join('\n');
        el('planSteps').value = editableSteps(item.plan.steps);
        el('planQuestions').value = item.plan.questions;
        el('editPlanError').hidden = true;
        dialog.showModal();
      } });
  }
  el('draftFiles').replaceChildren(
    ...t.attachments.map((f) => button(`Remove ${f.name}`, () => api.detach(t.id, f.id), 'x'))
  );
  for (const id of [
    'chatAttach',
    'chatModel',
    'imageModel',
    'workQuality'
  ])
    el(id).disabled = live(task) || !!t.parentId;
  el('chatInput').disabled = !!t.parentId;
  el('composer').hidden = !!t.parentId;
  el('taskControls').hidden = !live(task);
  el('stopArtifact').hidden = !live(task);
  const pause = el('pauseTask'), paused = task?.status === 'paused';
  pause.hidden = task?.status === 'review' || task?.status === 'question';
  pause.setAttribute('aria-label', task?.computerWait ? 'Open Computer' : paused ? 'Resume' : 'Pause');
  pause.dataset.ico = paused ? 'play' : 'pause';
  pause.dataset.info = task?.computerWait ? 'Open Computer to hand back control' : paused ? 'Resume this task' : 'Pause after the current step';
  el('sendLater').hidden = !live(task);
  el('sendChat').dataset.info = task?.question ? 'Send your answer (Enter)' : live(task) ? 'Send now for the next step (Enter)' : 'Send message (Enter)';
  renderLater();
  hint();
  renderModels();
  renderSettings();
  if (moveComposer) {
    for (const animation of composer.getAnimations()) if (animation.id === 'dock') animation.cancel();
    const distance = oldTop - composer.getBoundingClientRect().top;
    composer.animate([{ transform: `translateY(${distance}px)` }, { transform: 'none' }], {
      id: 'dock', duration: 620, easing: 'cubic-bezier(.22,1,.36,1)'
    });
  }
  if (motion && switched && prev && !empty) el('messages').animate([{ opacity: .3 }, { opacity: 1 }], { duration: 220 });
  if (prev?.task?.status !== task?.status && !switched) {
    const last = t.messages.at(-1);
    el('workAnnounce').textContent =
      task?.status === 'done' ? `Abliterato: ${last?.text || 'Finished'}` : task?.activity || '';
  }
  followReply();
}
async function refresh() {
  const token = ++request;
  let next = await api.state(selected);
  if (boot && next.thread.parentId) {
    selected = next.thread.parentId;
    next = await api.state(selected);
  }
  boot = false;
  if (token !== request) return;
  const prev = state?.thread;
  state = next;
  selected = state.thread.id;
  preferences.setItem('abliterato.chat', selected);
  render(prev);
}
let showNetwork = () => {};
function settings() {
  showNetwork();
  el('workspaceSettings').showModal();
}
export async function initWorkspace(showSetup) {
  computer = computerView(api, refresh);
  gallery = createGallery({ getThread: () => state?.thread, isBusy: () => live(state?.thread.task), handle, jump: id => {
    const article = el(`message-${id}`);
    if (!article) return;
    followingReply = false; article.tabIndex = -1; article.focus({ preventScroll: true }); article.scrollIntoView({ block: 'center' });
  } });
  hints = composerHints(el('chatInput'), el('composerHints'), () => (state?.threads || []).filter(t => t.id !== selected && t.referenceTime), !!api.compact);
  el('threadScroll').addEventListener('scroll', syncScrollIntent, {passive: true});
  const contentSize = new ResizeObserver(followReply);
  for (const id of ['messages','taskCard','threadScroll']) contentSize.observe(el(id));
  const click = (id, fn) => {
    el(id).onclick = handle(fn);
  };
  if (preferences.getItem('abliterato.sidebar') === '0') el('workspace').classList.add('rail-closed');
  click('toggleRail', () => {
    sidebar(true);
    el('newChat').focus();
  });
  click('backToParent', async () => {
    if (!state.thread.parentId) return;
    selected = state.thread.parentId;
    await refresh();
    el('chatInput').focus();
  });
  click('closeRail', () => {
    sidebar(false);
    el('toggleRail').focus();
  });
  el('chatSearch').oninput = filterThreads;
  for (const choice of el('threadMenu').children)
    choice.onclick = handle(() => {
      const { id } = menuFor;
      closeThreadMenu(choice.dataset.act !== 'rename');
      return threadAction(choice.dataset.act, id);
    });
  el('threadMenu').addEventListener('keydown', (e) => {
    const choices = [...el('threadMenu').querySelectorAll('button:not([hidden])')],
      at = choices.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      closeThreadMenu(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      choices[(at + (e.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length].focus();
    }
  });
  for (const choice of el('messageMenu').children)
    choice.onclick = handle(() => {
      const { threadId, messageId } = messageMenuFor || {};
      if (!threadId || !messageId) return;
      return messageAction(choice.dataset.act, threadId, messageId);
    });
  el('messageMenu').addEventListener('keydown', (e) => {
    const choices = [...el('messageMenu').querySelectorAll('button:not([hidden])')], at = choices.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      closeMessageMenu(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      choices[(at + (e.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length].focus();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (menuFor && !el('threadMenu').contains(e.target)) closeThreadMenu();
    if (messageMenuFor && !el('messageMenu').contains(e.target)) closeMessageMenu();
  });
  el('threadList').addEventListener('scroll', () => closeThreadMenu(), { passive: true });
  el('threadScroll').addEventListener('scroll', () => closeMessageMenu(), { passive: true });
  compact.addEventListener('change', () => rail(false));
  click('newChat', async () => {
    selected = await api.new();
    await refresh();
    rail(false);
    el('chatInput').focus();
  });
  click('chatOptions', settings);
  click('workSettings', settings);
  click('closeSettings', () => el('workspaceSettings').close());
  click('imageSetup', () => {
    el('workspaceSettings').close();
    return showSetup();
  });
  click('chatAttach', () => api.attach(selected));
  click('planMode', async () => {
    await api['set-mode'](selected, state.thread.chatMode === 'plan' ? 'chat' : 'plan');
    await refresh();
    el('chatInput').focus();
  });
  click('cancelGoalEdit', () => el('goalEditor').close());
  el('editGoalsForm').onsubmit = handle(async event => {
    event.preventDefault();
    const dialog = el('goalEditor');
    try {
      await api['edit-goals'](dialog.dataset.thread, dialog.dataset.entry, Number(dialog.dataset.revision), el('goalTitles').value.split('\n').map(line => line.trim()).filter(Boolean));
      dialog.close();
      await refresh();
    } catch (e) {
      el('goalEditError').textContent = e.message;
      el('goalEditError').hidden = false;
    }
  });
  click('cancelPlanEdit', () => el('planEditor').close());
  el('editPlanForm').onsubmit = handle(async event => {
    event.preventDefault();
    const dialog = el('planEditor');
    try {
      await api['edit-plan'](dialog.dataset.thread, dialog.dataset.revision, {
        goal: el('planGoal').value, goals: el('planOutcomes').value.split('\n').map(line => line.trim()).filter(Boolean),
        steps: readSteps(el('planSteps').value), questions: el('planQuestions').value
      });
      dialog.close();
      await refresh();
    } catch (e) {
      el('editPlanError').textContent = e.message;
      el('editPlanError').hidden = false;
    }
  });
  click('stopTask', () => api.stop(selected));
  click('pauseTask', () =>
    state.thread.task.computerWait ? el('openComputer').click() : state.thread.task.status === 'paused' ? api.resume(selected) : api.pause(selected)
  );
  click('chooseFolder', () => api.folder(selected, false));
  click('forgetFolder', () => api.folder(selected, true));
  click('listApps', async () => {
    if (!(await permissionGuide())) return;
    const apps = await api.apps(),
      picker = el('appPicker');
    if (!apps.length) throw new Error('Open a window in the app you want to use, then choose it here.');
    choices(picker, [['', 'Select an app…'], ...apps.map((a) => [String(a.pid), a.name])], '');
    picker.hidden = false;
    picker.focus();
  });
  el('appPicker').onchange = handle(async () => {
    await api.app(selected, Number(el('appPicker').value));
    el('appPicker').hidden = true;
  });
  click('forgetApp', () => api.app(selected, null));
  click('importChat', () => api.import(selected, 'gguf'));
  click('importImage', () => api.import(selected, 'image'));
  for (const id of ['chatModel', 'imageModel', 'workQuality'])
    el(id).onchange = handle(() =>
      api.models(selected, el('chatModel').value, el('imageModel').value, el('workQuality').value)
    );
  // Where the files live, and whether Abliterato waits for a VPN before going online.
  if (window.abimg.storage) {
    const place = await window.abimg.storage();
    el('storagePath').textContent = place.home;
    if (place.missing) toast(`Abliterato could not find its folder at ${place.missing}, so it is using the usual place for now.`, 'info');
    click('storageChange', async () => {
      const result = await window.abimg.chooseStorage();
      if (result.error) throw new Error(result.error);
    });
    click('storageShow', () => window.abimg.setupOpenHome());
  } else el('storage').hidden = true;
  if (window.abimg.network) {
    const show = (now) => {
      el('vpnOnly').checked = now.vpnOnly;
      el('vpnStatus').textContent = !now.vpnOnly ? '' : now.vpn ? 'A VPN is connected.' : 'No VPN is connected, so Abliterato will stay offline.';
    };
    show(await window.abimg.network());
    el('vpnOnly').onchange = handle(async () => show(await window.abimg.setVpnOnly(el('vpnOnly').checked)));
    showNetwork = async () => show(await window.abimg.network());
  } else el('internet').hidden = true;
  if (window.abimg.theme) {
    el('appTheme').value = await window.abimg.theme();
    el('appTheme').onchange = handle(() => window.abimg.setTheme(el('appTheme').value));
  } else el('appearance').hidden = true;
  el('workBackground').onchange = handle(() => api.background(el('workBackground').checked));
  el('autoCompact').onchange = handle(() => api['auto-compact'](el('autoCompact').checked));
  click('stopRoutine', async () => {
    await api.routine(selected, '');
    await refresh();
    toast('Routine stopped', 'success');
  });
  const pastes = new Map();
  el('chatInput').onpaste = handle(async (event) => {
    const images = Array.from(event.clipboardData?.files || []).filter(file =>
      file.type.startsWith('image/') || (!file.type && /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(file.name))
    );
    if (!images.length || !api.pasteImages) return; // Leave ordinary text to the native paste action.
    event.preventDefault();
    if (el('chatAttach').disabled) throw new Error('Wait for the task to finish before attaching a picture.');
    const id = selected;
    if (images.length + state.thread.attachments.length > 10) throw new Error('Attach up to ten files at a time.');
    const saving = Promise.resolve(pastes.get(id)).then(() => api.pasteImages(id, images));
    pastes.set(id, saving);
    try { await saving; } finally { if (pastes.get(id) === saving) pastes.delete(id); }
  });
  // Enter sends. While Abliterato is working that steers it: the message joins the conversation and is read at the
  // next step. Send Later (Option or Alt with Enter) lines the message up for when the task finishes.
  const submit = async (later) => {
    const input = el('chatInput'),
      { text, mentions } = hints.draft(),
      id = selected, ticket = state.thread.task?.question?.ticket;
    if (el('sendChat').disabled) return;
    el('sendChat').disabled = true;
    try {
      if (pastes.has(id)) await pastes.get(id); // Include a paste even if Enter immediately follows it.
      if (later) await api.later(id, text, mentions);
      else if (ticket && text.trim() !== '/compact') await api['answer-questions'](id, ticket, { text, mentions });
      else await api.send(id, text, mentions);
      if (id === selected && input.value === text) setDraft('');
      else if (id !== selected && drafts.get(id)?.text === text) drafts.delete(id);
    } finally {
      el('sendChat').disabled = false;
      await refresh();
    }
  };
  el('composer').onsubmit = handle((event) => {
    event.preventDefault();
    return submit(false);
  });
  click('sendLater', () => submit(true));
  let listening;
  el('chatInput').addEventListener('input', () => {
    if (!welcome || el('chatWelcome').hidden) return;
    mood(welcome, 'listening');
    clearTimeout(listening);
    listening = setTimeout(() => mood(welcome, 'idle'), 1400);
  });
  el('chatInput').onkeydown = (e) => {
    if (hints.key(e)) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') browseMessages(e);
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (e.altKey && live(state.thread.task)) el('sendLater').click();
      else if (!el('sendChat').disabled) el('composer').requestSubmit();
    }
  };
  for (const b of document.querySelectorAll('[data-example]'))
    b.onclick = handle(async () => {
      if (b.dataset.example === 'folder') {
        await api.folder(selected, false);
        await refresh();
        if (!state.thread.folder) return;
        setDraft('What files are in this folder?');
      } else {
        if (!(await window.abimg.info()).setupReady) return showSetup();
        setDraft('Make a picture of a lighthouse on black volcanic rocks at dusk');
      }
      el('chatInput').focus();
    });
  el('workspace').ondragover = (e) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  el('workspace').ondrop = handle(async (e) => {
    e.preventDefault();
    e.stopPropagation();
    await api.drop(selected, Array.from(e.dataTransfer.files));
  });
  document.addEventListener('keydown', (e) => {
    if (el('workspace').hidden || !el('setup').hidden || el('workspaceSettings').open || el('planEditor').open || el('goalEditor').open) return;
    if (gallery.key(e)) return;
    if (e.key === 'Escape') {
      if (el('workspace').classList.contains('rail-open')) {
        rail(false);
        el('toggleRail').focus();
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'n') {
      e.preventDefault();
      el('newChat').click();
    }
  });
  const openNotification = handle(async ({ downloads, threadId }) => {
    if (!downloads && !threadId) return;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    if (downloads === 'setup') {
      if (el('setup').hidden) await showSetup();
      return;
    }
    if (!el('setup').hidden && !await closeOnboarding()) return;
    if (downloads === 'models') {
      settings();
      const advanced = el('modelDownloads').closest('details');
      advanced.open = true;
      advanced.querySelector('summary').focus();
      el('modelDownloads').scrollIntoView({ block: 'center' });
    } else if (threadId) await openChat(threadId);
  });
  window.abimg.onEvent((ev) => {
    if (ev.type === 'gallery-left-fullscreen') gallery.leftFullscreen();
    if (ev.type === 'notification-open') void openNotification(ev);
    if (ev.type === 'workspace-changed') refresh().catch((e) => error(e.message));
    if (ev.id === selected && ev.task === state?.thread.task?.id) {
      if (ev.type === 'workspace-stream' && panel.partial) {
        syncScrollIntent();
        renderTurn(ev.text ? 'talking' : 'thinking', state.thread.task.activity, ev.text, ev.thoughts, state.thread.task.replyPhase);
        if (ev.text) speak(panel.guy);
        followReply();
      }
      if (ev.type === 'workspace-progress' && panel.progress) {
        panel.title.textContent = ev.activity;
        updateImageProgress(panel.progress, ev.imageProgress);
      }
    }
    if (ev.type === 'workspace-stream') {
      const partial = document.querySelector(`[data-helper-id="${CSS.escape(ev.id)}"] .helper-partial`);
      if (partial) setMarkdown(partial, ev.text, true, true);
    }
  });
  window.addEventListener('workspace-models-changed', () => refresh().catch((e) => error(e.message)));
  await refresh();
}
