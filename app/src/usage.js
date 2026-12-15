'use strict';
// What this computer is doing right now, for the line under the chat's model pickers: memory in use, processor load and
// disk space where the models live. Read on request from the operating system; nothing is stored or sent anywhere.
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');

/** macOS: app memory + wired + compressed, the figure Activity Monitor calls Memory Used. */
function parseVmStat(text) {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = (name) => { const m = new RegExp(`^${name}:\\s+(\\d+)\\.`, 'm').exec(text); return m ? Number(m[1]) : null; };
  const anonymous = pages('Anonymous pages'), wired = pages('Pages wired down'), compressed = pages('Pages occupied by compressor'), purgeable = pages('Pages purgeable') || 0;
  if (!page || anonymous == null || wired == null || compressed == null) return null;
  return Math.max(0, anonymous - purgeable + wired + compressed) * page;
}

/** Linux: total minus what the kernel says is available without swapping. */
function parseMeminfo(text) {
  const kb = (name) => { const m = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(text); return m ? Number(m[1]) * 1024 : null; };
  const total = kb('MemTotal'), available = kb('MemAvailable');
  return total == null || available == null ? null : total - available;
}

function memoryUsed() {
  const fallback = os.totalmem() - os.freemem();
  if (process.platform === 'darwin') {
    return new Promise((resolve) => execFile('/usr/bin/vm_stat', { timeout: 2000 }, (error, out) => resolve((!error && parseVmStat(out)) || fallback)));
  }
  if (process.platform === 'linux') {
    return fs.promises.readFile('/proc/meminfo', 'utf8').then((text) => parseMeminfo(text) ?? fallback, () => fallback);
  }
  return Promise.resolve(fallback);
}

async function memoryPressure() {
  if (process.platform === 'darwin') {
    // File-backed pages count towards usage but can be reclaimed. Prefer the kernel's
    // pressure level (normal, warning, critical) when deciding to evict idle weights.
    const level = await new Promise(resolve => execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'],
      { timeout: 2000 }, (error, text) => resolve(error ? 0 : Number(text.trim()))));
    if (level > 0) return level > 1;
  }
  return (await memoryUsed()) > 0.92 * os.totalmem();
}

let last = null;
/** Share of processor time spent working since the previous call, across all cores; null on the first call. */
function processor() {
  const now = os.cpus().reduce((sum, cpu) => {
    const t = cpu.times;
    return { idle: sum.idle + t.idle, total: sum.total + t.user + t.nice + t.sys + t.irq + t.idle };
  }, { idle: 0, total: 0 });
  const before = last; last = now;
  const total = before ? now.total - before.total : 0;
  return total > 0 ? Math.min(1, Math.max(0, 1 - (now.idle - before.idle) / total)) : null;
}

async function readUsage(home) {
  let disk = null;
  try { const s = fs.statfsSync(home); disk = { total: Number(s.blocks) * Number(s.bsize), free: Number(s.bavail) * Number(s.bsize) }; } catch {}
  const total = os.totalmem();
  return { memory: { total, used: Math.min(total, await memoryUsed()) }, processor: processor(), cores: os.cpus().length, disk };
}

module.exports = { readUsage, memoryPressure, parseVmStat, parseMeminfo };
