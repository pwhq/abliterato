// @ts-check
'use strict';

/** @typedef {{ id: string }} ChatRecord */

class WorkspaceStore {
  /** @param {import('node:sqlite').DatabaseSync} db */
  constructor(db) {
    this.db = db;
    // A second profile must not execute tasks from a workspace that is already open.
    db.exec(`PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, value TEXT NOT NULL); COMMIT;`);
    this.saveSettings = db.prepare('INSERT OR REPLACE INTO settings VALUES (1,?)');
    this.saveChat = db.prepare('INSERT INTO chats VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value');
    this.removeChat = db.prepare('DELETE FROM chats WHERE id=?');
  }

  load() {
    const row = this.db.prepare('SELECT value FROM settings WHERE id=1').get();
    const data = row ? JSON.parse(String(row.value)) : { version: 1, background: false, imports: [] };
    if (data.version !== 1) throw new Error('Unrecognized workspace version.');
    if (typeof data.askBeforeEachStepDefault !== 'boolean') data.askBeforeEachStepDefault = true;
    data.threads = this.db.prepare('SELECT value FROM chats ORDER BY rowid DESC').all()
      .map(chat => JSON.parse(String(chat.value)));
    return data;
  }

  /**
   * Keep ownership records and chat changes in the same transaction.
   * @param {ChatRecord[]} chats
   * @param {string[]} removed
   * @param {() => void} [updateRelated]
   */
  write(chats, removed, updateRelated) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const chat of chats) this.saveChat.run(chat.id, JSON.stringify(chat));
      for (const id of removed) this.removeChat.run(id);
      updateRelated?.();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

module.exports = { WorkspaceStore };
