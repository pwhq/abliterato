// @ts-check
'use strict';

const LIVE = new Set(['queued', 'working', 'review', 'question', 'paused']);

/**
 * Pick the oldest eligible task, giving a person's work priority over a helper.
 * A family being undone and a parent awaiting a live helper are ineligible.
 * @template {{id: string, parentId?: string, task?: {status: string, time: number, yieldedAt?: number, waitingHelper?: string}}} T
 * @param {T[]} threads
 * @param {Set<string>} undoing
 */
function nextQueuedThread(threads, undoing) {
  const liveIds = new Set(threads.filter(thread => thread.task && LIVE.has(thread.task.status)).map(thread => thread.id));
  return threads.filter(thread => thread.task?.status === 'queued' && !undoing.has(thread.parentId || thread.id) &&
    !(thread.task.waitingHelper && liveIds.has(thread.task.waitingHelper)))
    .sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId) || queueTime(a) - queueTime(b))[0];
}

/** @param {{task?: {time: number, yieldedAt?: number}}} thread */
function queueTime(thread) {
  return thread.task?.yieldedAt || thread.task?.time || 0;
}

module.exports = { LIVE, nextQueuedThread };
