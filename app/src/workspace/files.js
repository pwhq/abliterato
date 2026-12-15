'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { trashName } = require('../platform');

const TEXT_LIMIT = 48 * 1024;
const stamp = (st) => (st ? [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':') : 'absent');

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}
function protectedItem(grant, file) {
  return grant.excluded?.some((root) => inside(root, file));
}

function folderGrant(selected, excluded = []) {
  const root = fs.realpathSync(selected),
    stat = fs.statSync(root);
  if (!stat.isDirectory() || root === path.parse(root).root)
    throw new Error('Choose a workspace folder, rather than an entire drive.');
  const grant = { root, dev: stat.dev, ino: stat.ino, excluded };
  if (protectedItem(grant, root))
    throw new Error('Choose a work folder outside Abliterato’s own data and program files.');
  return grant;
}

function locate(grant, relative, { rootAllowed = false, missing = false } = {}) {
  if (!grant) throw new Error('Choose a folder for this conversation first.');
  const root = fs.realpathSync(grant.root),
    stat = fs.statSync(root);
  if (root !== grant.root || stat.dev !== grant.dev || stat.ino !== grant.ino)
    throw new Error('The workspace folder changed. Choose it again.');
  if (rootAllowed && (relative === '.' || relative === '')) return { file: root, stat };
  if (typeof relative !== 'string' || relative.length > 1024 || /[\\:\x00-\x1f]/.test(relative))
    throw new Error('Use a path relative to the selected folder.');
  const parts = relative.split('/');
  let file = root,
    info;
  for (const [i, part] of parts.entries()) {
    if (
      !part ||
      part.startsWith('.') ||
      /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)
    )
      throw new Error('Choose a visible file or folder inside the workspace.');
    file = path.join(file, part);
    if (protectedItem(grant, file))
      throw new Error('Abliterato’s own program files and local data are outside this workspace.');
    info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info && missing && i === parts.length - 1) break;
    if (
      !info ||
      info.isSymbolicLink() ||
      fs.realpathSync(file) !== file ||
      !(info.isFile() || info.isDirectory())
    )
      throw new Error('The item is missing or is not a regular workspace file or folder.');
    if (i < parts.length - 1 && !info.isDirectory()) throw new Error('The parent is not a folder.');
  }
  return { file, stat: info };
}

function readText(file) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)
  );
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > TEXT_LIMIT) throw new Error('Choose a text file under 48 KB.');
    const bytes = Buffer.alloc(TEXT_LIMIT + 1);
    const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (length > TEXT_LIMIT || bytes.subarray(0, length).includes(0))
      throw new Error('This is not a small text file.');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } finally {
    fs.closeSync(fd);
  }
}

function listFiles(grant, relative = '.') {
  const { file } = locate(grant, relative, { rootAllowed: true });
  const entries = fs
    .readdirSync(file, { withFileTypes: true })
    .filter(
      (e) =>
        !e.name.startsWith('.') &&
        (e.isDirectory() || e.isFile()) &&
        !protectedItem(grant, path.join(file, e.name))
    );
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return (
    entries
      .slice(0, 240)
      .map((e) => e.name + (e.isDirectory() ? '/' : ''))
      .join('\n') + (entries.length > 240 ? '\n… more items' : '')
  );
}

function findFiles(grant, query, start = '.') {
  if (typeof query !== 'string' || !query.trim() || query.length > 240)
    throw new Error('Enter a filename or part of a name.');
  const pending = [start],
    matches = [],
    pattern = query.toLowerCase();
  let visited = 0;
  while (pending.length) {
    const { file } = locate(grant, pending.pop(), { rootAllowed: true });
    const directory = fs.opendirSync(file);
    try {
      for (let item; (item = directory.readSync());) {
        if (++visited > 6000 || matches.length >= 100)
          return matches.concat('Search limit reached. Choose a narrower folder.').join('\n');
        if (item.name.startsWith('.') || !(item.isFile() || item.isDirectory())) continue;
        const full = path.join(file, item.name);
        if (protectedItem(grant, full)) continue;
        const relative = path.relative(grant.root, full).split(path.sep).join('/');
        if (item.name.toLowerCase().includes(pattern)) matches.push(relative);
        if (item.isDirectory()) pending.push(relative);
      }
    } finally {
      directory.closeSync();
    }
  }
  return matches.join('\n') || 'No matching names.';
}

function prepareChange(grant, name, args) {
  const target = locate(grant, args.path, { missing: name === 'write_file' || name === 'make_folder' });
  const result = { name, path: args.path, version: stamp(target.stat), root: grant.root };
  switch (name) {
    case 'write_file': {
      if (
        typeof args.text !== 'string' ||
        Buffer.byteLength(args.text) > TEXT_LIMIT ||
        args.text.includes('\0')
      )
        throw new Error('Proposed text must fit in 48 KB.');
      if (target.stat && !target.stat.isFile()) throw new Error('Choose a file, not a folder.');
      return {
        ...result,
        before: target.stat ? readText(target.file) : null,
        after: args.text,
        label: `${target.stat ? 'Replace' : 'Create'} ${args.path}`
      };
    }
    case 'make_folder':
      if (target.stat) throw new Error('That name is already in use.');
      return { ...result, label: `Create folder ${args.path}` };
    case 'copy_file':
    case 'move_file': {
      const destination = locate(grant, args.to, { missing: true });
      if (destination.stat) throw new Error('The destination already exists.');
      if (!target.stat.isFile()) throw new Error('Choose an individual file to copy or move.');
      return {
        ...result,
        to: args.to,
        label: `${name === 'copy_file' ? 'Copy' : 'Move'} ${args.path} to ${args.to}`
      };
    }
    case 'trash_file':
      if (!target.stat.isFile()) throw new Error(`Choose an individual file to move to ${trashName}.`);
      return { ...result, label: `Move ${args.path} to ${trashName}` };
    default:
      throw new Error('Unknown file action.');
  }
}

async function applyChange(grant, approved, trashItem) {
  const current = prepareChange(grant, approved.name, {
    path: approved.path,
    text: approved.after,
    to: approved.to
  });
  if (
    current.root !== approved.root ||
    current.version !== approved.version ||
    current.before !== approved.before
  )
    throw new Error('The file changed since review. Nothing was changed by Abliterato.');
  const file = path.join(grant.root, current.path);
  if (current.name === 'make_folder') fs.mkdirSync(file);
  else if (current.name === 'trash_file') await trashItem(file);
  else if (current.name === 'copy_file')
    fs.copyFileSync(file, path.join(grant.root, current.to), fs.constants.COPYFILE_EXCL);
  else if (current.name === 'move_file') {
    const dest = path.join(grant.root, current.to);
    fs.linkSync(file, dest); // exclusive: never overwrite a file created after review
    try {
      fs.unlinkSync(file);
    } catch (error) {
      fs.unlinkSync(dest);
      throw error;
    }
  } else {
    const temp = path.join(path.dirname(file), '.abliterato-' + crypto.randomUUID());
    const mode = fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 0o600;
    try {
      fs.writeFileSync(temp, current.after, { flag: 'wx', mode, flush: true });
      if (current.before === null) fs.linkSync(temp, file);
      else fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  return current.label;
}

/** Apply an approved change and retain just enough local state to safely undo that exact result. */
async function applyChangeWithUndo(grant, approved, trashItem, undoRoot) {
  const before = prepareChange(grant, approved.name, { path: approved.path, text: approved.after, to: approved.to });
  if (before.root !== approved.root || before.version !== approved.version || before.before !== approved.before)
    throw new Error('The file changed since review. Nothing was changed by Abliterato.');
  // Creating/removing an entry also changes its parent directory's version. Save both
  // sides so undoing a child change doesn't make an earlier make_folder look stale.
  const affected = approved.name === 'copy_file' ? [approved.to] : [approved.path, approved.to].filter(Boolean);
  const parents = [...new Set(affected.map(file => path.posix.dirname(file)))].filter(dir => dir !== '.')
    .map(dir => ({ path: dir, beforeStamp: stamp(locate(grant, dir).stat) }));
  let backupPath;
  if (approved.name === 'trash_file') {
    if (!undoRoot) throw new Error('Abliterato could not prepare an undo copy. Nothing was removed.');
    fs.mkdirSync(undoRoot, { recursive: true, mode: 0o700 });
    backupPath = path.join(undoRoot, crypto.randomUUID());
    try {
      const { file } = locate(grant, approved.path);
      fs.copyFileSync(file, backupPath, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(backupPath, fs.statSync(file).mode & 0o777);
    } catch (error) {
      fs.rmSync(backupPath, { force: true });
      throw error;
    }
  }
  try {
    const label = await applyChange(grant, approved, trashItem);
    const undo = { state: 'available', kind: approved.name, root: grant.root, path: approved.path, label,
      beforeStamp: before.version, appliedAt: performance.timeOrigin + performance.now() };
    if (approved.name === 'write_file') Object.assign(undo, { before: before.before, after: approved.after });
    else if (approved.name === 'copy_file' || approved.name === 'move_file') undo.to = approved.to;
    if (backupPath) {
      undo.backupPath = backupPath;
      undo.mode = fs.statSync(backupPath).mode & 0o777;
    }
    const destination = ['copy_file', 'move_file'].includes(approved.name) ? approved.to : approved.path;
    const current = locate(grant, destination, { missing: ['write_file', 'make_folder', 'trash_file'].includes(approved.name) });
    undo.afterStamp = stamp(current.stat);
    if (parents.length) undo.parents = parents.map(dir => ({ ...dir, afterStamp: stamp(locate(grant, dir.path).stat) }));
    return { text: label, undo };
  } catch (error) {
    if (backupPath) fs.rmSync(backupPath, { force: true });
    throw error;
  }
}

/** Reverse only the exact bytes/entry produced by this approval; never overwrite a later change. */
async function undoChange(grant, undo, trashItem, restored = () => {}) {
  if (!undo || undo.state !== 'available' || undo.root !== grant?.root)
    throw new Error('This change can no longer be undone in this folder.');
  const targetPath = undo.kind === 'copy_file' || undo.kind === 'move_file' ? undo.to : undo.path;
  const target = locate(grant, targetPath, { missing: true });
  const parents = (undo.parents || []).filter(dir => stamp(locate(grant, dir.path).stat) === dir.afterStamp);
  if (undo.kind === 'trash_file') {
    if (target.stat) throw new Error('That path is in use. Abliterato kept the removed file in Trash.');
    if (!undo.backupPath || !fs.statSync(undo.backupPath, { throwIfNoEntry: false })?.isFile())
      throw new Error('The undo copy is missing. Abliterato did not restore the removed file.');
    fs.copyFileSync(undo.backupPath, target.file, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target.file, undo.mode ?? 0o600);
    fs.rmSync(undo.backupPath, { force: true });
  } else if (!target.stat) {
    if (undo.kind === 'move_file' || (undo.kind === 'write_file' && undo.before !== null))
      throw new Error('This file is no longer at the expected path. Abliterato left the folder untouched.');
    return `The change to ${undo.path} is already undone.`;
  } else if (stamp(target.stat) !== undo.afterStamp) {
    throw new Error('This file changed after the step. Abliterato kept the newer version and did not undo it.');
  } else if (undo.kind === 'write_file') {
    if (readText(target.file) !== undo.after) throw new Error('This file changed after the step. Abliterato kept the newer version and did not undo it.');
    if (undo.before === null) fs.unlinkSync(target.file);
    else {
      const restore = prepareChange(grant, 'write_file', { path: undo.path, text: undo.before });
      await applyChange(grant, restore, trashItem);
    }
  } else if (undo.kind === 'make_folder') {
    if (!target.stat.isDirectory() || fs.readdirSync(target.file).length)
      throw new Error('This folder is no longer empty. Abliterato left it in place.');
    fs.rmdirSync(target.file);
  } else if (undo.kind === 'copy_file') {
    if (!target.stat.isFile()) throw new Error('This copy is no longer a regular file. Abliterato left it in place.');
    fs.unlinkSync(target.file);
  } else if (undo.kind === 'move_file') {
    const original = locate(grant, undo.path, { missing: true });
    if (original.stat) throw new Error('The original path is in use. Abliterato left the moved file in place.');
    fs.linkSync(target.file, original.file);
    try { fs.unlinkSync(target.file); }
    catch (error) { fs.unlinkSync(original.file); throw error; }
  } else throw new Error('This kind of change cannot be undone.');
  if (undo.beforeStamp && undo.beforeStamp !== 'absent' && ['write_file', 'move_file', 'trash_file'].includes(undo.kind)) {
    restored(undo.root, undo.path, undo.beforeStamp, stamp(locate(grant, undo.path).stat));
  }
  for (const dir of parents) restored(undo.root, dir.path, dir.beforeStamp, stamp(locate(grant, dir.path).stat));
  return `Undid ${undo.label}.`;
}

module.exports = { folderGrant, locate, listFiles, findFiles, readText, prepareChange, applyChange, applyChangeWithUndo, undoChange, stamp };
