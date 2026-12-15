import { node } from './tool-card.js';
import { setMarkdown } from './markdown.js';

export const editableSteps = steps => steps.map((s, i) => `${i + 1}. ${s.replaceAll('\n', '\n   ')}`).join('\n');

export function readSteps(text) {
  const lines = text.trimEnd().split('\n');
  if (!/^1[.)]\s/.test(lines[0])) return lines.map(line => line.trim()).filter(Boolean);
  const steps = [];
  for (const line of lines) {
    const item = /^\d+[.)]\s+(.*)/.exec(line);
    if (item) steps.push(item[1]);
    else steps[steps.length - 1] += '\n' + line.replace(/^   /, '');
  }
  return steps;
}

// Keep focus on the controls when a stream or a download refreshes the rest of the window.
export function updatePlanCard(card, item, { latest, planning, busy, waiting, task, button, edit, start }) {
  const run = item.execution;
  const stage = run?.status === 'running' && task?.id === run.taskId ? task.status : run?.status;
  const signature = JSON.stringify([latest, planning, busy, waiting, stage, run]);
  if (card.dataset.signature === signature) return;
  card.dataset.signature = signature;
  const label = { done: 'Finished', blocked: 'Blocked', review: 'Needs approval', question: 'Needs your answer', stopped: 'Stopped',
    error: 'Needs attention', interrupted: 'Interrupted', paused: 'Paused', working: 'In progress', queued: 'Queued' }[stage];
  const header = node('header');
  header.append(node('span', `Plan · Revision ${item.revision}`), node('span', label || (latest ? 'Draft' : 'Earlier draft')));
  const steps = node('ol');
  for (const [i, step] of item.plan.steps.entries()) {
    const li = node('li'), text = node('div');
    setMarkdown(text, step);
    li.append(text);
    if (run) {
      if (i < run.completed.length) li.append(node('small', `Done: ${run.completed[i]}`));
      else if (run.goalsEdited) li.append(node('small', 'Goals changed before this step'));
      else if (i === run.completed.length) li.append(node('small', label || 'Current step'));
    }
    steps.append(li);
  }
  const goal = node('h3', item.plan.goal);
  goal.id = `plan-${item.id}`;
  card.setAttribute('aria-labelledby', goal.id);
  const outcomes = node('ul');
  for (const title of item.plan.goals || [item.plan.goal]) outcomes.append(node('li', title));
  card.replaceChildren(header, goal, node('h4', 'Goals'), outcomes, node('h4', 'Steps'), steps);
  if (item.plan.questions) card.append(node('h4', 'Open questions'), node('p', item.plan.questions));
  if (run?.note && run.status !== 'done') card.append(node('p', run.note));
  if (planning && latest) {
    const actions = node('div', null, 'work-row plan-actions');
    const revise = button('Edit Plan', edit, 'pencil');
    revise.disabled = busy;
    actions.append(revise);
    if (!run) {
      const go = button('Start This Plan', start, 'play');
      go.classList.add('ink');
      go.disabled = busy || waiting;
      if (waiting) go.title = 'Finish or remove waiting messages first';
      actions.append(go);
    }
    card.append(actions);
  }
}
