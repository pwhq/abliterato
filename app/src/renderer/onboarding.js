// First run and downloads. A small chat model comes first; the bigger chat model and the picture models are offered
// while it downloads and carry on in the background. The main process owns the queue (src/setup/onboarding.js).
import { mascot, mood } from './mascot.js';
import { permissionGuide, permissionStatus } from './permission.js';
import { toast } from './toast.js';
import { showNotificationOffer } from './notification-sounds.js';

const api = window.abimg;
const el = (id) => document.getElementById(id);
const node = (tag, text, className) => {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (className) item.className = className;
  return item;
};
const size = (bytes) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(bytes >= 10e9 ? 0 : 1).replace(/\.0$/, '')} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const rate = (bps) => (bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} MB/s` : `${Math.max(1, Math.round(bps / 1e3))} KB/s`);
function span(seconds) {
  if (seconds < 90) return 'a minute';
  if (seconds < 3300) return `${Math.ceil(seconds / 60)} minutes`;
  const hours = Math.round(seconds / 1800) / 2;
  return hours === 1 ? 'an hour' : `${hours} hours`;
}
// Before a download starts there is no measured speed, so give the range for a typical home connection.
function typical(bytes) {
  const fast = (bytes * 8) / 100e6,
    slow = (bytes * 8) / 25e6;
  if (slow < 90) return 'about a minute';
  const unit = (seconds) => (seconds < 3300 ? [Math.max(1, Math.round(seconds / 60)), 'minutes'] : [Math.round(seconds / 1800) / 2, 'hours']);
  const [a, first] = unit(fast),
    [b, second] = unit(slow),
    end = `${b} ${b === 1 ? second.slice(0, -1) : second}`;
  return first === second ? `about ${a} to ${end}` : `about ${a} ${first} to ${end}`;
}
const left = (stage) => stage.bytes - stage.doneBytes;
// Show a folder path on one line by contracting its middle, so the start (which drive, whose files) and the end
// (the folder itself) both stay readable. Whole folder names are dropped first; the full path is in the tooltip.
export function fitPath(label, full) {
  const fits = (text) => {
    label.textContent = text;
    return label.scrollWidth <= label.clientWidth;
  };
  if (fits(full)) return;
  const mark = full.includes('\\') ? '\\' : '/',
    parts = full.split(mark);
  const start = parts[0] === '' ? 2 : 1; // a path that begins with a slash has an empty first part
  for (let keep = parts.length - 1; keep > start; keep--) {
    const tail = Math.max(1, Math.min(Math.ceil(keep / 2), keep - start)),
      head = keep - tail;
    if (fits([...parts.slice(0, head), '…', ...parts.slice(-tail)].join(mark))) return;
  }
  for (let keep = full.length - 1; keep > 4; keep--) {
    const tail = Math.ceil(keep * 0.6);
    if (fits(`${full.slice(0, keep - tail)}…${full.slice(-tail)}`)) return;
  }
}
const refit = new ResizeObserver((entries) => {
  for (const entry of entries) fitPath(entry.target, entry.target.title);
});

let state = null,
  view = null,
  firstRun = false,
  editing = false,
  figure = null,
  hooks = {},
  needsPermission = false;

function show(name) {
  if (view === name) return;
  view = name;
  el('setup').dataset.view = name;
  for (const item of document.querySelectorAll('.setup-view')) item.hidden = item.dataset.view !== name;
  const focus = { welcome: 'setupBegin', start: 'setupStart', progress: 'progressDone', ready: 'readyGo' }[name];
  render();
  const target = el(focus);
  (target.disabled || target.hidden ? el(name === 'start' ? 'setupRecheck' : 'progressPause') : target).focus({ preventScroll: true });
  el('setup').scrollTop = 0;
}

function held() {
  return state.paused || state.waiting || !!state.active?.stalled || !!state.error;
}
function queue() {
  return state.stages.filter((stage) => stage.wanted && !stage.ready);
}
function stageLabel(stage) {
  return stage.key === 'starter' ? 'Chat' : stage.key === 'chat' ? 'Smarter chat' : 'Pictures';
}

function renderStart() {
  const starter = state.stages[0],
    { check } = state,
    c = check.checks;
  el('startSize').textContent = `It is ${size(left(starter))}, ${typical(left(starter))} on a typical home connection.`;
  const system = { darwin: `macOS ${c.macos}`, win32: 'Windows', linux: 'Linux' }[c.platform] || c.platform;
  const rows = [
    ['This computer', `${system} · ${c.memGB} GB memory`],
    ['Free space', c.freeBytes == null ? 'Could not be measured' : `${size(c.freeBytes)} free, ${size(left(starter))} needed`],
    ['Comes from', 'Hugging Face. After this, chat works offline.', 'info'],
    ['Saved in', state.home, 'info']
  ];
  el('setupCheck').replaceChildren(
    ...rows.map(([title, text, kind]) => {
      const row = node('li');
      if (kind) row.dataset.state = kind;
      if (title !== 'Saved in') {
        row.append(node('strong', title), node('span', text));
        return row;
      }
      const place = node('span', null, 'setup-place'),
        folder = node('span', text),
        change = node('button', null, 'work-button icon-only');
      folder.title = text;
      refit.disconnect();
      refit.observe(folder); // fits now, and again whenever the window changes width
      change.type = 'button';
      change.dataset.ico = 'folder-input';
      change.title = 'Save somewhere else';
      change.setAttribute('aria-label', 'Save somewhere else');
      change.hidden = !api.chooseStorage;
      change.onclick = async () => {
        const result = await api.chooseStorage();
        if (result.error) toast(result.error, 'error');
      };
      place.append(folder, change);
      row.append(node('strong', title), place);
      return row;
    })
  );
  if (!check.ok) {
    const space = check.blockers.some((text) => /free space/i.test(text));
    el('setupCheck').children[space && check.blockers.length === 1 ? 1 : 0].dataset.state = 'bad';
    if (space) el('setupCheck').children[1].dataset.state = 'bad';
  }
  const problem = el('startProblem');
  if (!problem.dataset.error) {
    problem.hidden = check.ok;
    problem.textContent = check.ok ? '' : check.blockers.join(' ');
  }
  el('setupStart').disabled = !check.ok;
  el('setupRecheck').hidden = check.ok;
}

function offerRow(stage, choosing) {
  const row = node(choosing ? 'label' : 'div', null, 'offer-row'),
    text = node('span', null, 'offer-text'),
    active = state.active?.key === stage.key;
  const why =
    stage.key === 'chat'
      ? `About ${stage.times} times larger than the starter, and better at long or tricky requests.`
      : stage.update
        ? 'This version of Abliterato needs updated picture files.'
        : 'Make and edit images from a description. Also lets chat look at pictures.';
  let detail = why,
    mark;
  if (stage.ready) row.dataset.state = 'ready';
  else if (!stage.available) row.dataset.state = 'unavailable';
  else if (choosing) row.dataset.state = 'choice';
  else row.dataset.state = active && !held() ? 'active' : 'queued';
  if (stage.ready) detail = 'On this computer and ready to use.';
  else if (!stage.available) detail = stage.reason;
  else if (!choosing) detail = active ? (state.active.note === 'tools' ? 'Setting up the drawing tools.' : state.active.note === 'finishing' ? 'Finishing up.' : state.paused ? 'Paused.' : 'Downloading now.') : state.paused ? 'Paused.' : 'Next in line.';
  else if (stage.warning) detail = `${why} ${stage.warning}`;
  if (choosing && row.dataset.state === 'choice') {
    mark = node('input');
    mark.type = 'checkbox';
    mark.dataset.offer = stage.key;
    mark.checked = stage.wanted || !state.asked;
    mark.onchange = renderOfferTotal;
  } else mark = node('span', null, 'offer-mark');
  text.append(node('strong', stageLabel(stage)), node('span', detail));
  const amount = stage.ready ? '' : stage.doneBytes && !stage.wanted ? `${size(left(stage))} more` : stage.wanted && stage.doneBytes ? `${Math.floor((100 * stage.doneBytes) / stage.bytes)}%` : size(stage.bytes);
  row.append(mark, text, node('span', amount, 'offer-size'));
  return row;
}
function chosen() {
  const picks = {};
  for (const box of document.querySelectorAll('#offerRows input')) picks[box.dataset.offer] = box.checked;
  return picks;
}
function renderOfferTotal() {
  const picks = chosen(),
    selected = state.stages.filter((stage) => picks[stage.key] && !stage.ready),
    total = selected.reduce((sum, stage) => sum + left(stage), 0);
  el('offerTotal').replaceChildren(
    ...(total
      ? [node('span', `${size(total)} in all`), node('span', `${typical(total)} on a typical connection`)]
      : selected.length
        ? [node('span', 'All selected files are here.'), node('span', 'Abliterato will finish setting them up in the background.')]
      : [])
  );
  // A complete transfer can still need a retry of verification or setup, so zero remaining bytes is actionable.
  const confirm = el('offerYes');
  confirm.disabled = !selected.length;
  confirm.lastChild.textContent = selected.length && !total ? 'Finish Setup in Background' : 'Download in Background';
}
function renderOffer() {
  const extras = state.stages.slice(1),
    open = extras.filter((stage) => !stage.ready && stage.available),
    choosing = open.some((stage) => !stage.wanted) || editing;
  el('offer').hidden = !extras.length;
  el('offerTitle').textContent = !state.asked && choosing ? 'Want the full version too?' : 'More for Abliterato';
  el('offerLede').textContent = choosing && open.length ? 'These download in the background while you chat. Abliterato switches to the smarter chat by itself when it arrives.' : '';
  const signature = JSON.stringify([choosing, extras.map((s) => [s.ready, s.available, s.wanted, s.reason])]);
  // Keep the checkboxes the person is working with: rebuild only when the choices themselves change.
  if (!choosing || el('offerRows').dataset.signature !== signature) {
    el('offerRows').dataset.signature = signature;
    el('offerRows').replaceChildren(...extras.map((stage) => offerRow(stage, choosing && !stage.ready && stage.available)));
  }
  const boxes = document.querySelectorAll('#offerRows input').length;
  el('offerActions').hidden = !boxes && !open.some((stage) => stage.wanted);
  el('offerYes').hidden = !boxes;
  el('offerNo').textContent = boxes ? (state.asked ? 'Cancel' : 'Not Now') : 'Change';
  el('offerNo').dataset.ico = boxes ? (state.asked ? 'x' : 'clock') : 'pencil';
  el('offerNo').hidden = boxes ? state.asked && !editing : false;
  el('offerTotal').hidden = !boxes;
  if (boxes) renderOfferTotal();
}

function renderProgress() {
  const starter = state.stages[0],
    waitingForChat = !state.chatReady,
    list = queue(),
    a = state.active,
    bar = el('progressBar');
  el('progressTitle').textContent = state.checkingChat ? 'Checking that chat can reply' : waitingForChat ? 'Getting chat ready' : firstRun ? 'Chat is ready' : list.length ? 'Downloading in the background' : 'Downloads';
  // While chat is on its way the bar is the starter alone, because that is the wait that matters. Afterwards it is everything chosen.
  const scope = waitingForChat ? { doneBytes: starter.doneBytes, totalBytes: starter.bytes, etaSec: a?.key === 'starter' ? a.etaSec : null } : state.overall;
  const busy = waitingForChat ? starter.wanted : list.length > 0;
  el('progressBlock').hidden = !busy;
  const fraction = scope.totalBytes ? Math.min(1, scope.doneBytes / scope.totalBytes) : 0;
  bar.firstElementChild.style.setProperty('--p', String(fraction));
  bar.setAttribute('aria-valuenow', String(Math.floor(fraction * 100)));
  bar.dataset.state = held() ? 'held' : 'moving';
  let time = 'Starting…';
  if (state.error) time = 'Stopped';
  else if (state.checkingChat) time = 'Trying a short offline reply…';
  else if (state.paused) time = 'Paused';
  else if (state.needsVpn) time = 'Waiting for your VPN';
  else if (state.waiting || a?.stalled) time = 'Waiting for your internet connection';
  else if (a?.note === 'finishing') time = 'Finishing up';
  else if (a?.note === 'tools' && !a.totalBytes) time = 'Setting up the drawing tools';
  else if (scope.etaSec != null) time = scope.etaSec < 45 ? 'Less than a minute left' : `About ${span(scope.etaSec)} left`;
  else if (a?.totalBytes) time = 'Working out how long this will take…';
  el('progressTime').textContent = time;
  bar.setAttribute('aria-valuetext', `${time}. ${Math.floor(fraction * 100)} percent.`);
  el('progressBytes').textContent = `${size(scope.doneBytes)} of ${size(scope.totalBytes)}`;
  el('progressRate').textContent = a?.bytesPerSec && !held() ? rate(a.bytesPerSec) : '';
  el('progressNote').textContent = !busy
    ? waitingForChat
      ? ''
      : state.stages.every((stage) => stage.ready)
        ? 'Everything is on this computer. Abliterato works with no internet from here.'
        : ''
    : state.needsVpn
      ? 'Abliterato is set to go online only through a VPN. Connect it and the download carries on by itself.'
      : state.waiting || a?.stalled
        ? 'Your progress is saved. The download carries on by itself when the connection is back.'
      : state.paused
        ? 'Your progress is saved. Resume whenever you like.'
        : waitingForChat
          ? 'You can close this window. Your download progress is saved.'
          : 'You can keep chatting while the download finishes.';
  const problem = el('progressProblem');
  problem.hidden = !state.error;
  problem.textContent = state.error ? `${stageLabel(state.stages.find((s) => s.key === state.error.key))} could not finish. ${state.error.message}` : '';
  const pause = el('progressPause');
  pause.hidden = !busy;
  pause.textContent = state.error ? 'Try Again' : state.paused ? 'Resume' : 'Pause';
  pause.dataset.ico = state.error ? 'rotate-cw' : state.paused ? 'play' : 'pause';
  const done = el('progressDone');
  done.hidden = waitingForChat;
  done.textContent = firstRun ? 'Start Chatting' : 'Done';
  done.dataset.ico = firstRun ? 'message-circle' : 'check';
  renderOffer();
  showNotificationOffer(firstRun);
  el('permissionCard').hidden = !needsPermission;
  el('setupHome').textContent = state.home;
  el('setupSources').replaceChildren(
    ...state.sources.map((source) => {
      const row = node('div', null, 'row');
      row.append(node('strong', source.repo), node('span', size(source.bytes)), node('span', source.license || '', 'lic'));
      return row;
    })
  );
}

function renderReady() {
  const pictures = state.stages.find((stage) => stage.key === 'pictures'),
    more = queue();
  el('readyLede').textContent = more.length
    ? `Say hello, or try one of these. ${more.map(stageLabel).join(' and ')} ${more.length > 1 ? 'keep' : 'keeps'} downloading while you chat.`
    : 'Say hello, or try one of these.';
  document.querySelector('[data-try="picture"]').hidden = !pictures?.ready;
}

function renderPill() {
  const pill = el('downloadPill'),
    list = queue(),
    update = state.stages.find((stage) => stage.key === 'pictures' && stage.update && !stage.wanted);
  let text = '',
    kind = 'moving';
  if (state.error) [text, kind] = ['Download needs attention', 'held'];
  else if (list.length && state.paused) [text, kind] = ['Download paused', 'held'];
  else if (list.length && state.needsVpn) [text, kind] = ['Waiting for your VPN', 'held'];
  else if (list.length && (state.waiting || state.active?.stalled)) [text, kind] = ['Waiting for internet', 'held'];
  else if (list.length) text = `Downloading · ${state.overall.totalBytes ? Math.floor((100 * state.overall.doneBytes) / state.overall.totalBytes) : 0}%`;
  else if (update) [text, kind] = ['Pictures need an update', 'held'];
  pill.hidden = !text;
  pill.textContent = text;
  pill.dataset.state = kind;
}

function render() {
  if (!state) return;
  renderPill();
  if (el('setup').hidden) return;
  if (view === 'start') renderStart();
  if (view === 'progress') renderProgress();
  if (view === 'ready') renderReady();
  mood(figure, view === 'progress' ? (state.error ? 'sad' : state.paused ? 'sleeping' : state.waiting || state.active?.stalled ? 'waiting' : queue().length ? 'working' : 'idle') : view === 'start' ? 'idle' : 'greet');
}

function update(next) {
  const before = state;
  state = next;
  for (const stage of state.stages) {
    const was = before?.stages.find((s) => s.key === stage.key);
    if (!was || (stage.key === 'starter' ? before.chatReady || !state.chatReady || !stage.ready : was.ready || !stage.ready)) continue;
    const label = stageLabel(stage);
    if (el('setup').hidden) toast(`${label} is ready`, 'success');
    else hooks.announce?.(`${label} is ready.`);
    if (stage.key === 'pictures') hooks.onPictures?.();
  }
  if (before && (state.waiting || state.active?.stalled) && !(before.waiting || before.active?.stalled)) hooks.announce?.('Waiting for your internet connection. Your progress is saved.');
  // An unanswered offer stays on screen; otherwise chat arriving is the cue to move on.
  if (firstRun && view === 'progress' && state.chatReady && !before?.chatReady && (state.asked || !document.querySelector('#offerRows input'))) return show('ready');
  render();
}

export async function closeOnboarding(prefill) {
  if (!state?.chatReady) return false;
  state = await api.onboarding.status();
  if (!state.chatReady) {
    await showOnboarding({ first: true });
    return false;
  }
  el('setup').hidden = true;
  document.body.classList.remove('setup-open');
  el('workspace').inert = false;
  firstRun = false;
  editing = false;
  view = null;
  hooks.onClose?.();
  renderPill();
  const input = el('chatInput');
  if (prefill) input.value = prefill;
  input.focus();
  return true;
}

/** Open the downloads screen, or the first-run flow when there is no chat model yet. */
export async function showOnboarding({ first = false } = {}) {
  state = await api.onboarding.status();
  if (!state.stages.length) return;
  needsPermission = await permissionStatus().then((s) => s.needed && !s.trusted);
  firstRun = first || !state.chatReady;
  el('setup').hidden = false;
  document.body.classList.add('setup-open');
  el('workspace').inert = true;
  figure?.remove();
  figure = mascot('greet', { detail: 'medium' });
  el('setupFigure').append(figure);
  view = null;
  const starter = state.stages[0];
  show(!state.chatReady && !starter.wanted ? (first ? 'welcome' : 'start') : 'progress');
}
export const onboardingOpen = () => !el('setup').hidden;

async function act(work, problem) {
  problem.hidden = true;
  delete problem.dataset.error;
  const result = await work();
  if (result.state) state = result.state;
  if (result.ok === false) {
    problem.textContent = result.error;
    problem.dataset.error = '1';
    problem.hidden = false;
  }
  render();
  return result.ok !== false;
}

export async function initOnboarding(options) {
  hooks = options;
  el('setupBegin').onclick = () => show('start');
  el('setupRecheck').onclick = async () => {
    state = await api.onboarding.status();
    render();
  };
  el('setupStart').onclick = async () => {
    if (await act(() => api.onboarding.start(), el('startProblem'))) show('progress');
  };
  el('offerYes').onclick = async () => {
    const picks = chosen();
    editing = false;
    await act(() => api.onboarding.choose({ chat: !!picks.chat, pictures: !!picks.pictures }), el('offerProblem'));
  };
  el('offerNo').onclick = async () => {
    if (!document.querySelectorAll('#offerRows input').length) {
      editing = true; // "Change": turn the queued rows back into choices
      return render();
    }
    if (editing) {
      editing = false;
      delete el('offerRows').dataset.signature;
      return render();
    }
    await act(() => api.onboarding.choose({}), el('offerProblem'));
  };
  el('progressPause').onclick = async () => {
    state = await (state.paused || state.error ? api.onboarding.resume() : api.onboarding.pause());
    render();
  };
  el('progressDone').onclick = () => { if (state.chatReady) firstRun ? show('ready') : closeOnboarding(); };
  el('permissionCardGo').onclick = async () => {
    needsPermission = !(await permissionGuide());
    render();
  };
  el('setupOpenHome').onclick = () => api.setupOpenHome();
  el('readyGo').onclick = () => closeOnboarding();
  for (const button of document.querySelectorAll('[data-try]'))
    button.onclick = async () => {
      if (!state.chatReady) return;
      const kind = button.dataset.try;
      if (!(await closeOnboarding(kind === 'ask' ? 'What are three things you can help me with?' : undefined))) return;
      if (kind !== 'ask') document.querySelector(`[data-example="${kind === 'files' ? 'folder' : 'picture'}"]`).click();
    };
  el('downloadPill').onclick = () => showOnboarding();
  api.onEvent(async (ev) => {
    if (ev.type === 'onboarding') update(ev.state);
    if (ev.type === 'need-chat' && el('setup').hidden) {
      state = await api.onboarding.status();
      if (state.chatReady) return;
      await showOnboarding();
    }
  });
  state = await api.onboarding.status();
  renderPill();
  if (!state.chatReady) await showOnboarding({ first: true });
  else el('workspace').inert = false;
}
