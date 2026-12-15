'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { locate, stamp } = require('./files');

const imageName = /\.(?:png|jpe?g|webp|tiff?|bmp|gif|avif|heic|heif)$/i;

// A completed file action is evidence of an output. A path mentioned by a model, a
// proposed change, and a file simply present in the connected folder are not.
function outputChanges(message) {
  if (message.galleryChanges) return message.galleryChanges;
  const changes = [];
  for (const undo of [message.undo, ...(message.undoEntries || []).map(entry => entry.undo)]) {
    if (!undo || undo.state !== 'available' || !undo.afterStamp) continue;
    const relative = undo.kind === 'write_file' ? undo.path : ['copy_file', 'move_file'].includes(undo.kind) ? undo.to : null;
    if (relative) changes.push({ root: undo.root, relative, version: undo.afterStamp });
  }
  return changes;
}

function entries(thread) {
  const items = new Map(), destinations = new Set();
  for (let i = thread.messages.length - 1; i >= 0; --i) {
    const message = thread.messages[i];
    const origin = { messageId: message.id, time: message.time };
    for (const f of message.files || []) {
      if (!items.has(f.id)) items.set(f.id, { ...origin, id: f.id, name: f.name, kind: f.kind, file: f.path, description: f.description });
    }
    for (const [index, change] of outputChanges(message).entries()) {
      const key = JSON.stringify([change.root, change.relative]);
      if (destinations.has(key)) continue;
      destinations.add(key);
      const id = `output:${message.id}:${index}`, name = path.basename(change.relative);
      items.set(id, { ...origin, id, name, kind: imageName.test(name) ? 'image' : 'file', change });
    }
  }
  return items;
}

function resolveItem(P, thread, item) {
  if (!item) throw new Error('This item is no longer in this chat.');
  if (item.change) {
    if (thread.folder?.root !== item.change.root) throw new Error('Reconnect the original folder to use this file.');
    const found = locate(thread.folder, item.change.relative);
    if (!found.stat.isFile() || stamp(found.stat) !== item.change.version) throw new Error('This file changed or moved after the chat saved it.');
    return found;
  }
  const dir = path.join(P.HOME, 'workspace-data', 'attachments', thread.id);
  const file = path.resolve(item.file);
  const root = path.dirname(file) === dir ? dir : P.OUT;
  const rel = path.relative(root, file);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('This file is outside the chat.');
  // HOME and OUT themselves may be relocated. Never follow a replaced chat directory,
  // run subdirectory or file through a symlink.
  const trusted = root === dir ? P.HOME : P.OUT;
  const expected = path.join(fs.realpathSync(trusted), path.relative(trusted, file));
  if (fs.realpathSync(file) !== expected) throw new Error('This file is no longer in its original location.');
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error('This file is unavailable.');
  return { file, stat };
}

function galleryList(P, thread, records = entries(thread)) {
  return Array.from(records.values(), item => {
    const { id, name, kind, time, messageId, description } = item;
    const row = { id, name, kind, time, messageId, description };
    try {
      const { stat } = resolveItem(P, thread, item);
      return { ...row, size: stat.size, version: stamp(stat) };
    } catch (e) {
      return { ...row, unavailable: e.code ? 'The original file is unavailable.' : e.message };
    }
  });
}

async function openSource(source) {
  const fd = await fs.promises.open(source.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const current = await fd.stat();
    if (!current.isFile() || stamp(current) !== stamp(source.stat)) throw new Error('The file changed. Open the gallery again.');
    return fd;
  } catch (error) { await fd.close(); throw error; }
}

async function textPreview(source) {
  const fd = await openSource(source);
  try {
    const limit = 48 * 1024, truncated = source.stat.size > limit;
    const bytes = Buffer.alloc(Math.min(source.stat.size, limit));
    const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
    const data = bytes.subarray(0, bytesRead);
    if (!data.includes(0)) {
      try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(data, { stream: truncated }), truncated }; } catch { /* binary file */ }
    }
    return { unsupported: true };
  } finally { await fd.close(); }
}

function exportName(name) {
  if (process.platform !== 'win32') {
    const base = path.basename(name);
    return base && base !== '.' && base !== '..' ? base : 'File';
  }
  let safe = path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'File';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe)) safe = '_' + safe;
  return safe;
}

// Write to a new file; Save As publishes the completed copy with a rename. Batch
// exports reserve each destination exclusively, including on case-insensitive drives.
async function exportItem(source, destination, name) {
  const input = await openSource(source);
  let output, pending;
  try {
    if (name !== undefined) {
      const { name: base, ext } = path.parse(exportName(name));
      for (let n = 0; !output; ++n) {
        const file = path.join(destination, n === 0 ? base + ext : `${base} (${n})${ext}`);
        try { output = await fs.promises.open(file, 'wx', 0o600); pending = file; }
        catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
    } else {
      if (path.resolve(source.file) === path.resolve(destination)) throw new Error('Choose a different location for the copy.');
      const temp = path.join(path.dirname(destination), '.abliterato-' + randomUUID());
      output = await fs.promises.open(temp, 'wx', 0o600);
      pending = temp;
    }
    await pipeline(input.createReadStream(), output.createWriteStream());
    if (name === undefined) await fs.promises.rename(pending, destination);
    pending = null;
  } finally {
    await input.close();
    if (output) await output.close();
    if (pending) await fs.promises.unlink(pending).catch(() => {});
  }
}

module.exports = { entries, outputChanges, resolveItem, galleryList, textPreview, exportName, exportItem, openSource };
