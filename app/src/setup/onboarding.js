'use strict';
// First-run onboarding: a small chat model first, so the app is usable within minutes, then the downloads the person
// opts into (a larger chat model, the picture models) one after another in the background. The choice is saved in
// HOME/runtime.json and resumes on the next launch. Downloads go through the same allowlisted downloader as Setup.
const fs = require('node:fs');
const os = require('node:os');
const { Aborted, BlockedHost, HttpError, IntegrityError } = require('./download');
const { preflight, freeBytes, GB } = require('./preflight');

const NETWORK = new Set(['ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE']);
const offline = (e) => NETWORK.has(e?.code) || e?.message === 'aborted' || (e instanceof HttpError && (e.status >= 500 || e.status === 429));
const STARTER_HEADROOM = GB / 2;

function plain(e) {
  if (e?.code === 'ENOSPC') return 'This computer ran out of free space. Free up some space, then try again.';
  if (e instanceof IntegrityError) return 'A downloaded file arrived damaged. Try again to download it fresh.';
  if (e instanceof BlockedHost) return 'The download was sent somewhere unexpected, so Abliterato stopped it. Try again.';
  if (e instanceof HttpError) return `Hugging Face could not send a file (error ${e.status}). Try again in a little while.`;
  const message = e?.message || String(e);
  // Setup's own failures are written for the log. The person gets what to do; the detail stays in Abliterato.log.
  if (/engine|manifest|\buv\b|Python|checksum|failed \(|already running|preparation/i.test(message))
    return 'The picture tools could not be set up. Try again. If it keeps happening, reinstall Abliterato.';
  return message;
}

class Onboarding {
  /**
   * chat: catalog (best first), list(), install(id, signal, onProgress, verify), trial(model, signal): short offline reply.
   * runtime: the Setup state machine (picture models). busy(): another model download is running elsewhere.
   */
  constructor(P, { runtime, chat, emit = () => {}, notify = () => {}, log = () => {}, changed = () => {}, keepAwake = () => {}, picturesReady = () => {},
    busy = () => false, mayGoOnline = async () => true, memGB = Math.round(os.totalmem() / GB), retryMs = 20000, stallMs = 15000 } = {}) {
    Object.assign(this, { P, runtime, chat, emit, notify, log, changed, keepAwake, picturesReady, busy, mayGoOnline, memGB, retryMs, stallMs });
    const saved = runtime.readState().onboarding || {};
    this.want = { starter: !!saved.starter, chat: saved.chat || null, pictures: !!saved.pictures };
    this.asked = !!saved.asked; this.paused = !!saved.paused;
    this.running = false; this.active = null; this.waiting = false; this.needsVpn = false; this.error = null; this.ctrl = null; this.stopping = false;
    this.tested = new Map(); // One offline trial reply per candidate in this session, shared by all windows.
    this.checking = null;
    this.pictures = { ready: false, available: false, reason: null, bytes: 0, doneBytes: 0, needBytes: 0, repos: [], hosts: [] };
    this.starter = [...chat.catalog].sort((a, b) => a.file.size - b.file.size)[0];
    const best = chat.catalog.find((item) => memGB >= item.memoryGB);
    this.bigger = best && best.id !== this.starter.id ? best : null;
  }

  save() { this.runtime.writeState({ onboarding: { ...this.want, asked: this.asked, paused: this.paused } }); }

  async refresh() {
    const st = await this.runtime.status({ probe: false });
    const pf = st.preflight;
    this.pictures = {
      ready: st.ready, available: pf.ok, reason: pf.ok ? null : pf.blockers[0], warning: pf.warnings[0] || null,
      bytes: st.present.total || st.totalBytes, doneBytes: st.ready ? st.present.total : st.present.bytes, needBytes: st.ready ? 0 : st.needBytes,
      update: !st.ready && st.state.models === 'ready', repos: st.repos, hosts: st.hosts,
    };
  }

  chatStage(key, item, models) {
    const model = models.find((m) => m.id === item.id) || {};
    const part = fs.statSync(model.file + '.part', { throwIfNoEntry: false })?.size || 0;
    return { key, id: item.id, name: item.name, bytes: item.file.size, doneBytes: model.ready || model.present ? item.file.size : Math.min(part, item.file.size), ready: !!model.ready && this.tested.get(item.id) !== false };
  }

  stages() {
    const models = this.chat.list();
    const free = freeBytes(this.P.HOME);
    const starter = { ...this.chatStage('starter', this.starter, models), wanted: this.want.starter, available: true };
    const left = (stage) => stage.bytes - stage.doneBytes;
    const room = free == null ? Infinity : free - (starter.ready ? 0 : left(starter) + STARTER_HEADROOM);
    const short = (need) => `Needs ${(need / 1e9).toFixed(1)} GB of free space. This computer has ${(Math.max(0, room) / 1e9).toFixed(1)} GB to spare.`;
    const list = [starter];
    if (this.bigger) {
      const stage = this.chatStage('chat', this.bigger, models);
      const fits = stage.ready || left(stage) <= room;
      list.push({ ...stage, wanted: this.want.chat === stage.id, available: fits, reason: fits ? null : short(left(stage)),
        times: Math.round(stage.bytes / starter.bytes) });
    }
    const p = this.pictures;
    const fits = p.ready || p.needBytes <= room;
    list.push({ key: 'pictures', name: 'Pictures', bytes: p.bytes, doneBytes: p.doneBytes, ready: p.ready, wanted: this.want.pictures, update: p.update,
      available: p.ready || (p.available && fits), reason: p.ready ? null : p.reason || (fits ? null : short(p.needBytes)), warning: p.warning });
    return { list, models, free, room };
  }

  snapshot() {
    const { list, models, free } = this.stages();
    const starter = list[0];
    const check = starter.ready
      ? { ok: true, blockers: [], checks: preflight({ home: this.P.HOME, needBytes: 0, minimumMemoryGB: 0 }).checks }
      : preflight({ home: this.P.HOME, needBytes: starter.bytes - starter.doneBytes + STARTER_HEADROOM, minimumMemoryGB: this.starter.memoryGB });
    const a = this.active;
    for (const stage of list) if (a && a.key === stage.key && a.totalBytes) stage.doneBytes = Math.min(stage.bytes, a.doneBytes);
    const queue = list.filter((stage) => stage.wanted && !stage.ready);
    const remaining = queue.reduce((sum, stage) => sum + stage.bytes - stage.doneBytes, 0);
    const steady = a && a.bytesPerSec > 0 && Date.now() - a.started > 5000;
    return {
      home: this.P.HOME, memGB: this.memGB, free, check: { ok: check.ok, blockers: check.blockers, checks: check.checks },
      chatReady: models.some((m) => m.id === this.starter.id && m.ready && m.fits && this.tested.get(m.id) === true), checkingChat: !!this.checking, stages: list, asked: this.asked,
      running: this.running, paused: this.paused, waiting: this.waiting, needsVpn: this.needsVpn, error: this.error,
      active: a && { key: a.key, doneBytes: a.doneBytes, totalBytes: a.totalBytes, bytesPerSec: a.bytesPerSec, stalled: a.stalled, note: a.note,
        etaSec: steady ? (a.totalBytes - a.doneBytes) / a.bytesPerSec : null },
      overall: { doneBytes: queue.reduce((sum, stage) => sum + stage.doneBytes, 0), totalBytes: queue.reduce((sum, stage) => sum + stage.bytes, 0),
        etaSec: steady ? remaining / a.bytesPerSec : null },
      sources: [...[this.starter, this.bigger].filter(Boolean).map((item) => ({ repo: item.repo, bytes: item.file.size, license: 'Apache-2.0' })), ...this.pictures.repos],
      hosts: this.pictures.hosts,
    };
  }

  push(force) {
    const now = Date.now();
    if (!force && now - (this.pushed || 0) < 250) return;
    this.pushed = now; this.emit(this.snapshot());
  }

  async checkChat() {
    if (this.checking) return this.checking;
    const models = this.chat.list().filter((m) => m.id === this.starter.id && m.ready && m.fits);
    if (models.some((m) => this.tested.get(m.id))) return true;
    const candidates = models.filter((m) => !this.tested.has(m.id));
    if (!candidates.length || this.stopping) return false;
    candidates.sort((a, b) => Number(b.id === this.starter.id) - Number(a.id === this.starter.id));
    const controller = new AbortController();
    this.checkController = controller;
    this.checking = (async () => {
      for (const model of candidates) {
        try {
          const text = await this.chat.trial(model, AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]));
          if (text.trim()) { this.tested.set(model.id, true); return true; }
        } catch (e) {
          if (controller.signal.aborted) return false;
          this.log('onboarding', 'chat check', model.id, e.message);
        }
        this.tested.set(model.id, false);
      }
      return false;
    })().finally(() => { this.checking = null; this.checkController = null; if (!this.stopping) this.push(true); });
    this.push(true);
    return this.checking;
  }

  async status() {
    if (!this.running) { await this.refresh(); await this.checkChat(); }
    return this.snapshot();
  }

  /** Start (or continue) the first download: the small chat model. */
  async start() {
    await this.refresh();
    const state = this.snapshot();
    if (!state.check.ok) throw new Error(state.check.blockers.join(' '));
    this.want.starter = true; this.paused = false; this.error = null; this.save();
    this.run();
    return this.snapshot();
  }

  /** Record the answer to the offer and queue what was chosen. */
  async choose({ chat = false, pictures = false } = {}) {
    await this.refresh();
    const { list, room } = this.stages();
    const pick = (key, on) => { const stage = list.find((s) => s.key === key); return on && stage && !stage.ready && stage.available ? stage : null; };
    const picked = [pick('chat', chat), pick('pictures', pictures)].filter(Boolean);
    const need = picked.reduce((sum, stage) => sum + (stage.key === 'pictures' ? this.pictures.needBytes : stage.bytes - stage.doneBytes), 0);
    if (picked.length > 1 && need > room) throw new Error(`There is not enough free space for both (${(need / 1e9).toFixed(1)} GB needed). Choose one for now.`);
    this.want.chat = picked.some((s) => s.key === 'chat') ? this.bigger.id : null;
    this.want.pictures = picked.some((s) => s.key === 'pictures');
    this.asked = true; this.error = null; this.save();
    const a = this.active;
    if (a && ((a.key === 'chat' && !this.want.chat) || (a.key === 'pictures' && !this.want.pictures))) { a.dropped = true; this.interrupt(); }
    if (!this.paused) this.run();
    return this.snapshot();
  }

  pause() {
    this.paused = true; this.save();
    this.interrupt();
    this.push(true);
    return this.snapshot();
  }
  async resume() {
    this.paused = false; this.error = null; this.save();
    await this.refresh();
    this.run();
    return this.snapshot();
  }
  /** App launch: carry on with what was chosen before, unless it was paused. */
  async resumeSaved() {
    await this.refresh();
    await this.checkChat();
    if (!this.stopping && !this.paused && this.next()) this.run();
  }
  /** App quit: stop without recording a pause, so the next launch resumes. */
  stop() { this.stopping = true; this.checkController?.abort(); this.interrupt(); }
  interrupt() { this.ctrl?.abort(); if (this.active?.key === 'pictures') this.runtime.cancel(); this.wake?.(); }

  next() {
    const { list } = this.stages();
    return list.find((stage) => stage.wanted && !stage.ready && stage.available) || null;
  }

  /** Progress from the picture setup (Runtime events). */
  onSetupEvent(ev) {
    const a = this.active;
    if (!a || a.key !== 'pictures' || ev.type !== 'setup') return;
    if (ev.status === 'progress' && ev.phase === 'models') this.progress(ev);
    else if (ev.status === 'start' && ev.phase === 'post') { a.note = 'finishing'; this.push(true); }
    else if (ev.status === 'start' && ev.phase === 'runtime') { a.note = 'tools'; this.push(true); }
    else if (ev.status === 'done' && ev.phase === 'runtime') { a.note = null; this.push(true); }
  }

  progress(p) {
    const a = this.active;
    if (!a) return;
    if (p.doneBytes > a.doneBytes || !a.totalBytes) { a.moved = Date.now(); a.stalled = false; }
    if (p.doneBytes > a.doneBytes) this.waiting = false; // the connection is back
    Object.assign(a, { doneBytes: p.doneBytes, totalBytes: p.totalBytes, bytesPerSec: p.bytesPerSec || 0 });
    this.push(false);
  }

  sleep(ms) { return new Promise((resolve) => { const t = setTimeout(resolve, ms); this.wake = () => { clearTimeout(t); resolve(); }; }).finally(() => { this.wake = null; }); }

  async run() {
    if (this.running) return;
    this.running = true; this.stopping = false; this.keepAwake(true);
    const watch = setInterval(() => {
      const a = this.active;
      if (!a || this.waiting || a.note || !a.totalBytes || a.doneBytes >= a.totalBytes) return;
      const idle = Date.now() - a.moved;
      if (idle > this.stallMs && !a.stalled) { a.stalled = true; this.push(true); }
      if (idle > 4 * this.stallMs && a.key !== 'pictures') { a.restart = true; this.ctrl?.abort(); } // a dead connection: reconnect
    }, 1000);
    // With the VPN option on, a download stops the moment the VPN drops and waits for it to come back.
    const guard = setInterval(async () => {
      const a = this.active;
      if (a && !a.note && !(await this.mayGoOnline()) && this.active === a) { a.offline = true; this.interrupt(); }
    }, 5000);
    try {
      for (;;) {
        await this.refresh();
        const stage = this.next();
        if (!stage || this.paused || this.stopping) break;
        if (!(await this.mayGoOnline())) {
          if (!this.needsVpn) { this.needsVpn = true; this.waiting = true; this.push(true); }
          await this.sleep(5000);
          continue;
        }
        if (this.needsVpn) { this.needsVpn = false; this.waiting = false; this.push(true); }
        if (stage.key !== 'pictures' && this.busy()) { await this.sleep(2000); continue; }
        const a = this.active = { key: stage.key, doneBytes: stage.doneBytes, totalBytes: 0, bytesPerSec: 0, started: Date.now(), moved: Date.now(), stalled: false, note: null };
        this.push(true);
        try {
          if (stage.key === 'pictures') {
            const st = await this.runtime.setupAll({});
            if (!st.ready) throw new Error(st.reasons.join(' ') || 'The picture setup did not finish.');
            this.picturesReady(st);
          } else {
            this.ctrl = new AbortController();
            await this.chat.install(stage.id, this.ctrl.signal, (p) => this.progress(p), this.tested.get(stage.id) === false);
            this.tested.delete(stage.id);
            if (!(await this.checkChat())) throw new Error('Chat could not answer its first check. Try Again checks its files and starts it again.');
          }
          this.waiting = false; this.error = null; this.active = null;
          this.log('onboarding', stage.key, 'ready');
          this.changed(); this.notify(stage);
        } catch (e) {
          this.active = null;
          if (this.paused || this.stopping) break;
          if (a.dropped || a.offline) continue;
          if (a.restart || offline(e)) {
            this.log('onboarding', stage.key, 'waiting for the connection:', String(e?.message || e));
            this.waiting = true; this.push(true);
            await this.sleep(a.restart ? 1000 : this.retryMs);
            continue;
          }
          if (e instanceof Aborted) break;
          this.log('onboarding', stage.key, 'failed:', String(e?.stack || e));
          this.error = { key: stage.key, message: plain(e) };
          this.notify(stage, true);
          break;
        }
      }
    } finally {
      clearInterval(watch); clearInterval(guard);
      this.running = false; this.active = null; this.waiting = false; this.needsVpn = false; this.ctrl = null; this.keepAwake(false);
      await this.refresh().catch(() => {});
      this.push(true);
    }
  }
}

module.exports = { Onboarding };
