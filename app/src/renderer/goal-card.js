import { node } from './tool-card.js';

// Keep the disclosure and its controls mounted while progress streams or the chat refreshes.
export function updateGoalCard(card, entry, task, showResult) {
  const run = entry.goalRun;
  const reached = run.items.filter(item => item.status === 'reached').length;
  const count = run.items.length;
  if (!card.firstElementChild || card.dataset.goalId !== entry.id) {
    card.dataset.goalId = entry.id;
    card.open = false;
    const summary = node('summary'), heading = node('span', 'Goals', 'goal-heading');
    heading.dataset.ico = 'goal';
    const countLabel = node('span', '', 'goal-count');
    countLabel.setAttribute('aria-live', 'polite');
    countLabel.setAttribute('aria-atomic', 'true');
    summary.append(heading, countLabel, node('span', '', 'goal-activity'));
    const progress = node('progress');
    progress.setAttribute('aria-label', 'Goals reached');
    summary.append(progress);
    const body = node('div', null, 'goal-body');
    body.append(node('ol', null, 'goal-list'));
    card.replaceChildren(summary, body);
    delete card.dataset.rows;
  }
  const progress = card.querySelector('progress');
  progress.max = count || 1;
  progress.value = reached;
  progress.style.setProperty('--goal-track', `${reached ? count / reached * 100 : 100}%`);
  const label = count ? `${reached} of ${count} reached` : 'Getting started';
  progress.setAttribute('aria-valuetext', label);
  const countLabel = card.querySelector('.goal-count');
  if (countLabel.textContent !== label) countLabel.textContent = label;
  const next = run.items.find(item => item.status === 'open');
  let activity = run.note || 'Finding the goals in your request';
  if (task) {
    activity = task.activity;
    if (task.review?.label) activity = `Awaiting approval: ${task.review.label}`;
    if (task.status === 'working' && task.activity === 'Replying' && next) activity = run.next || next.title;
  } else if (run.status === 'done') activity = count === 1 ? 'Goal reached' : 'All goals reached';
  const detail = card.querySelector('.goal-activity');
  detail.textContent = activity;
  detail.title = activity;
  card.dataset.state = task?.status || run.status;
  const signature = JSON.stringify(run.items);
  if (card.dataset.rows === signature) return;
  card.dataset.rows = signature;
  const list = card.querySelector('ol');
  list.replaceChildren(...run.items.map((item, i) => {
    const row = node('li'), marker = node('span', '', 'goal-marker'), text = node('div');
    marker.setAttribute('aria-hidden', 'true');
    const done = item.status === 'reached', blocked = item.status === 'blocked';
    row.dataset.state = item.status;
    if (done || blocked) marker.dataset.ico = done ? 'check' : 'pause';
    else marker.textContent = String(i + 1);
    text.append(node('span', `${done ? 'Reached' : blocked ? 'Blocked' : 'Unfinished'}: `, 'sr-only'), node('strong', item.title));
    if (item.note) text.append(node('p', item.note));
    if (item.evidence) {
      const view = node('button', 'View Result', 'link');
      view.type = 'button';
      view.dataset.ico = 'eye';
      view.onclick = () => showResult(item.evidence);
      text.append(view);
    }
    row.append(marker, text);
    return row;
  }));
}
