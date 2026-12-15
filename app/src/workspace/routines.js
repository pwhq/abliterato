'use strict';
const intervals = { hourly: 3600000, daily: 86400000, weekly: 604800000 };

function routine(cadence, prompt, mode = 'chat', first) {
  if (cadence !== 'once' && !Object.hasOwn(intervals, cadence))
    throw new Error('Choose when the task should run.');
  if (
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    prompt.length > 16000 ||
    !['chat', 'create', 'edit'].includes(mode)
  )
    throw new Error('Choose a task type and enter a request.');
  const next = first ? new Date(first).getTime() : Date.now() + intervals[cadence];
  if (!Number.isFinite(next) || next <= Date.now()) throw new Error('Choose a future time for the task.');
  return { cadence, prompt: prompt.trim(), mode, next };
}
module.exports = { intervals, routine };
