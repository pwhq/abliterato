'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { locate, stamp } = require('./files');
const { outputChanges } = require('./gallery');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const runId = /^\d{8}-\d{6}(?:-\d{1,3})?$/;
const identity = stat => [stat.dev, stat.ino, stat.birthtimeMs].join(':');

function runImages(dir) {
  const manifest = path.join(dir, 'run.json');
  if (!fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) return [];
  try {
    const results = JSON.parse(fs.readFileSync(manifest, 'utf8'))?.results;
    const realDir = fs.realpathSync(dir);
    if (!Array.isArray(results)) return [];
    return results.map(r => r?.out).filter(file => typeof file === 'string' && /\.png$/i.test(file) &&
      [dir, realDir].includes(path.dirname(file))).map(file => path.join(dir, path.basename(file)));
  } catch (error) { if (error instanceof SyntaxError) return []; throw error; }
}

function removeRun(dir) {
  const images = new Set(runImages(dir));
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (/^\.abimg-heic-[\w-]+$/.test(entry.name)) fs.rmSync(file, { recursive: true, force: true });
    } else if (images.has(file) || (!images.size && /^(?:seed_\d+|.+_edit(?:_seed_\d+)?)\.png$/i.test(entry.name)) || /^\.abimg-.*\.part$/.test(entry.name)) {
      fs.unlinkSync(file);
    }
  }
  const manifest = path.join(dir, 'run.json');
  if (fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) fs.unlinkSync(manifest);
  // Preserve anything the person placed alongside the engine's files.
  if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
}

// Ownership outlives the message that introduced a file: editing, undoing, and forking a
// conversation can all remove that message. Helpers' files belong to their main chat.
class ChatArtifacts {
  constructor(db, home, outputs, threads, forgetFiles) {
    this.db = db;
    this.home = home;
    this.homeIdentity = identity(fs.statSync(home));
    this.outputs = path.resolve(outputs);
    this.forgetFiles = forgetFiles;
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_artifacts'").get();
      db.exec(`CREATE TABLE IF NOT EXISTS chat_artifacts (
        owner TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL, version TEXT NOT NULL,
        PRIMARY KEY(owner, kind, file));
        CREATE INDEX IF NOT EXISTS artifact_files ON chat_artifacts(kind,file,version);
        CREATE TABLE IF NOT EXISTS chat_cleanup (owner TEXT PRIMARY KEY)`);
      this.save = db.prepare('INSERT OR REPLACE INTO chat_artifacts VALUES (?, ?, ?, ?)');
      if (!existing) this.adopt(threads);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  runFor(file) {
    if (file?.kind !== 'image' || typeof file.path !== 'string' || !path.isAbsolute(file.path) || !/\.png$/i.test(file.path)) return;
    const dir = path.dirname(path.resolve(file.path));
    if (path.dirname(dir) === this.outputs && runId.test(path.basename(dir))) return dir;
  }

  has(owner) {
    return !!this.db.prepare('SELECT 1 FROM chat_artifacts WHERE owner=? LIMIT 1').get(owner);
  }

  rememberPrivate(owner, kind, file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    const regularFile = kind === 'backup' || kind === 'image';
    if (regularFile ? stat?.isFile() : stat?.isDirectory()) this.save.run(owner, kind, file, identity(stat));
  }

  rememberChange(owner, undo) {
    if (!undo || undo.state !== 'available' || typeof undo.afterStamp !== 'string' ||
      typeof undo.root !== 'string' || !path.isAbsolute(undo.root) || typeof undo.path !== 'string') return;
    if (['copy_file', 'move_file'].includes(undo.kind) && typeof undo.to !== 'string') return;
    const source = path.resolve(undo.root, undo.path);
    if (undo.kind === 'copy_file' || (undo.kind === 'write_file' && undo.before === null)) {
      this.save.run(owner, 'created', undo.to ? path.resolve(undo.root, undo.to) : source, undo.afterStamp);
    } else if (undo.kind === 'write_file' || undo.kind === 'move_file') {
      // A later write or move by this chat retains ownership only for the exact version it created.
      this.db.prepare("UPDATE OR REPLACE chat_artifacts SET file=?, version=? WHERE owner=? AND kind='created' AND file=? AND version=?")
        .run(undo.to ? path.resolve(undo.root, undo.to) : source, undo.afterStamp, owner, source, undo.beforeStamp);
    }
  }

  adopt(threads) {
    const changes = [];
    for (const chat of threads) {
      const owner = chat.parentId || chat.id;
      for (const m of chat.messages) {
        const imageAction = m.role === 'action' && ['create_image', 'edit_image'].includes(m.tool);
        if (imageAction || m.role === 'assistant' || m.helperId) {
          for (const file of m.files || []) {
            const run = this.runFor(file);
            if (run && this.legacyRunContains(run, file.path, imageAction)) {
              this.rememberPrivate(owner, 'run', run);
              this.rememberPrivate(owner, 'image', file.path);
            }
          }
        }
        for (const undo of [m.undo, ...(m.undoEntries || []).map(e => e.undo)].filter(Boolean)) {
          changes.push({ owner, undo, time: undo.appliedAt ?? m.time });
          if (undo.backupPath && path.dirname(undo.backupPath) === path.join(this.home, 'undo') && uuid.test(path.basename(undo.backupPath))) {
            this.rememberPrivate(owner, 'backup', undo.backupPath);
          }
        }
      }
    }
    for (const { owner, undo } of changes.sort((a, b) => a.time - b.time)) this.rememberChange(owner, undo);
    for (const chat of threads) this.inherit(chat.parentId || chat.id, chat.messages);
  }

  legacyRunContains(run, image, imageAction) {
    try {
      if (!fs.lstatSync(run, { throwIfNoEntry: false })?.isDirectory()) return false;
      if (imageAction && fs.lstatSync(image, { throwIfNoEntry: false })?.isFile()) return true;
      // Older reply formats and missing PNGs can also be matched to the engine's manifest.
      return runImages(run).includes(image);
    } catch { return false; } // An inaccessible historical run is not proof of ownership.
  }

  inherit(owner, messages) {
    // A fork can keep a helper's output via a report, even without the original action message.
    const share = this.db.prepare(`INSERT OR IGNORE INTO chat_artifacts
      SELECT ?,kind,file,version FROM chat_artifacts WHERE kind=? AND file=? AND (? IS NULL OR version=?)`);
    for (const m of messages) {
      for (const file of m.files || []) {
        const run = this.runFor(file);
        if (run) {
          share.run(owner, 'run', run, null, null);
          share.run(owner, 'image', file.path, null, null);
        }
      }
      for (const change of outputChanges(m)) {
        if (typeof change.root !== 'string' || !path.isAbsolute(change.root) || typeof change.relative !== 'string' || typeof change.version !== 'string') continue;
        share.run(owner, 'created', path.resolve(change.root, change.relative), change.version, change.version);
      }
    }
  }

  directories(chat) {
    if (!uuid.test(chat.id)) throw new Error('Invalid chat folder.');
    const owner = chat.parentId || chat.id;
    this.rememberPrivate(owner, 'attachments', path.join(this.home, 'attachments', chat.id));
    this.rememberPrivate(owner, 'undo', path.join(this.home, 'undo', owner));
    if (!chat.parentId) this.rememberPrivate(owner, 'computers', path.join(this.home, 'computers', owner));
  }

  trashCandidates(chat) {
    if (!chat.folder) return [];
    const rows = this.db.prepare(`SELECT file,version FROM chat_artifacts a WHERE owner=? AND kind='created'
      AND NOT EXISTS (SELECT 1 FROM chat_artifacts b JOIN chats c ON c.id=b.owner
        WHERE b.kind=a.kind AND b.file=a.file AND b.version=a.version AND b.owner<>a.owner) ORDER BY file`).all(chat.id);
    return rows.filter(row => this.unchanged(chat.folder, row));
  }

  unchanged(grant, row) {
    try {
      const relative = path.relative(grant.root, row.file).split(path.sep).join('/');
      const { file, stat } = locate(grant, relative);
      return file === row.file && stat.isFile() && stamp(stat) === row.version;
    } catch { return false; } // Disconnected folder, replaced parent, symlink, or missing file.
  }

  afterUndo(owner, undo, grant) {
    const source = path.resolve(undo.root, undo.path);
    const dest = undo.to ? path.resolve(undo.root, undo.to) : source;
    if (undo.kind === 'copy_file' || (undo.kind === 'write_file' && undo.before === null)) {
      this.db.prepare("DELETE FROM chat_artifacts WHERE owner=? AND kind='created' AND file=? AND version=?").run(owner, dest, undo.afterStamp);
    } else if (['write_file', 'move_file', 'trash_file'].includes(undo.kind)) {
      const restored = locate(grant, undo.path);
      this.db.prepare("UPDATE OR REPLACE chat_artifacts SET file=?, version=? WHERE owner=? AND kind='created' AND file=? AND version=?")
        .run(source, stamp(restored.stat), owner, dest, undo.kind === 'trash_file' ? undo.beforeStamp : undo.afterStamp);
    }
  }

  queue(owner) {
    this.db.prepare('INSERT OR IGNORE INTO chat_cleanup VALUES (?)').run(owner);
  }

  // The deletion transaction queues its owner. An interrupted unlink is retried on launch;
  // external files are only trashed during the confirmed interaction, never by startup recovery.
  clean() {
    const orphaned = this.db.prepare(`SELECT a.* FROM chat_artifacts a JOIN chat_cleanup q ON q.owner=a.owner
      WHERE a.owner NOT IN (SELECT id FROM chats) ORDER BY a.kind='run'`).all();
    const shared = this.db.prepare(`SELECT 1 FROM chat_artifacts a JOIN chats c ON c.id=a.owner WHERE kind=? AND file=? AND version=? LIMIT 1`);
    const forget = this.db.prepare('DELETE FROM chat_artifacts WHERE owner=? AND kind=? AND file=?');
    const failures = [];
    for (const row of orphaned) {
      try {
        if (row.kind !== 'created' && !shared.get(row.kind, row.file, row.version)) this.unlinkPrivate(row);
        forget.run(row.owner, row.kind, row.file);
      } catch (error) { failures.push(error.message); }
    }
    this.db.exec('DELETE FROM chat_cleanup WHERE owner NOT IN (SELECT owner FROM chat_artifacts)');
    if (failures.length) throw new Error(failures.join('; '));
  }

  unlinkPrivate({ kind, file, version }) {
    const parent = path.dirname(file), name = path.basename(file);
    if (kind === 'run') {
      if (!runId.test(name)) return;
      if (parent !== this.outputs) throw new Error('Reconnect the original output folder to finish cleanup.');
    } else if (kind === 'image') {
      if (!this.runFor({ kind: 'image', path: file }) || !fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) return;
    } else {
      if (!['backup', 'undo', 'attachments', 'computers'].includes(kind) || !uuid.test(name)) return;
      if (identity(fs.statSync(this.home)) !== this.homeIdentity) throw new Error('The workspace folder changed.');
      const area = kind === 'backup' ? 'undo' : kind;
      if (parent !== path.join(this.home, area)) return;
      const dir = fs.lstatSync(parent, { throwIfNoEntry: false });
      if (!dir || !dir.isDirectory() || dir.isSymbolicLink()) return;
    }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || identity(stat) !== version) return;
    if (kind === 'run') removeRun(file);
    else fs.rmSync(file, { recursive: stat.isDirectory(), force: true });
    this.forgetFiles?.(file);
  }
}

module.exports = { ChatArtifacts };
