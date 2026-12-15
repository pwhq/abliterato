'use strict';
// First-run preflight: check the operating system, processor, memory and space for the runtime and models.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GB = 2 ** 30;
const MIN_DARWIN = 23; // macOS 14 Sonoma (the mlx / torch wheels are built for 14.0+)
const MEM_WARN_GB = 32, MEM_BLOCK_GB = 16;

function freeBytes(dir) {
  let d = dir;
  for (let i = 0; i < 12 && !fs.existsSync(d); i++) d = path.dirname(d);
  try { const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

/**
 * needBytes: what still has to land on disk (runtime + missing model bytes + headroom). Returns
 * { ok, blockers: [..], warnings: [..], checks: { arch, darwin, macos, memGB, freeBytes, needBytes } }.
 */
function preflight({ home, needBytes, minimumMemoryGB = MEM_BLOCK_GB, platform = process.platform, arch = process.arch, release = os.release(), totalmem = os.totalmem(), systemVersion = typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : null } = {}) {
  const blockers = [], warnings = [];
  const darwin = parseInt(String(release).split('.')[0], 10) || 0;
  // Electron reports the marketing version directly ("27.2"). The Darwin fallback: 23 = macOS 14, 24 = 15, then Apple
  // moved to year numbers (Darwin 25 = macOS 26) and aligned the kernel with it from 26 on (Darwin 27 = macOS 27).
  const macos = systemVersion ? String(systemVersion).split('.')[0] : !darwin ? '?' : darwin >= 26 ? `${darwin}` : darwin === 25 ? '26' : `${darwin - 9}`;
  if (platform === 'darwin' && arch !== 'arm64') blockers.push('Abliterato requires Apple silicon (M1 or later) on macOS.');
  else if (platform !== 'darwin' && !(arch === 'x64' && ['win32', 'linux'].includes(platform))) blockers.push(`No engine is available for ${platform}/${arch}.`);
  if (platform === 'darwin' && darwin && darwin < MIN_DARWIN) blockers.push(`macOS 14 or later is required (this Mac runs macOS ${macos}).`);
  if (platform === 'win32' && darwin < 10) blockers.push('Windows 10 or later is required.');
  const memGB = Math.round(totalmem / GB);
  if (memGB < minimumMemoryGB) blockers.push(`At least ${minimumMemoryGB} GB of memory is required; this computer has ${memGB} GB.`);
  else if (memGB < MEM_WARN_GB) warnings.push(`${memGB} GB of memory is tight. 32 GB or more is recommended; use the 768 px size.`);
  const free = freeBytes(home);
  if (free != null && needBytes != null && free < needBytes) {
    blockers.push(`Not enough free space: ${(needBytes / GB).toFixed(1)} GB needed, ${(free / GB).toFixed(1)} GB free on this volume.`);
  }
  return { ok: blockers.length === 0, blockers, warnings, checks: { platform, arch, darwin, macos, memGB, freeBytes: free, needBytes } };
}

module.exports = { preflight, freeBytes, GB, MIN_DARWIN };
