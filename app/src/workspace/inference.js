'use strict';
const { spawn } = require('node:child_process');
const { memoryPressure } = require('../usage');

// The app owns one inference process. Changing model or changing between chat and pictures
// waits for the previous process to exit, including on Stop. No listener or shared daemon.
class InferenceWorker {
  constructor({ idleMs = 120000, pressure = memoryPressure } = {}) {
    this.idleMs = idleMs;
    this.pressure = pressure;
    this.tail = Promise.resolve();
    this.sequence = 0;
    this.worker = null;
    this.closed = false;
  }

  enqueue(work, signal) {
    if (signal?.aborted) return Promise.reject(new Error('Stopped.'));
    return new Promise((resolve, reject) => {
      const stopped = () => reject(new Error('Stopped.'));
      signal?.addEventListener('abort', stopped, { once: true });
      this.tail = this.tail.then(() => {
        signal?.removeEventListener('abort', stopped);
        signal?.throwIfAborted();
        return work();
      }).then(resolve, reject);
    });
  }

  // The portable image CLI owns a native CPU context for one job. Reserve the same
  // slot for its full lifetime, including against concurrent first-run chat checks.
  runOnce(work, signal) {
    return this.enqueue(async () => {
      await this.terminate();
      if (this.closed) throw new Error('Stopped.');
      signal?.throwIfAborted();
      return work();
    }, signal);
  }

  terminate() {
    clearTimeout(this.timer);
    const worker = this.worker;
    if (!worker) return;
    worker.child.kill('SIGKILL');
    return worker.exited;
  }

  close() {
    this.closed = true;
    return this.terminate();
  }

  idle(worker) {
    const since = Date.now();
    const sequence = this.sequence;
    const check = async () => {
      const release = Date.now() - since >= this.idleMs || await this.pressure();
      if (this.worker !== worker || this.sequence !== sequence || this.closed) return;
      if (release) this.terminate();
      else schedule();
    };
    const schedule = () => {
      this.timer = setTimeout(check, Math.min(15000, Math.max(1, since + this.idleMs - Date.now())));
      this.timer.unref();
    };
    check();
  }

  start({ key, executable, args, env, cwd }) {
    const child = spawn(executable, args, { cwd, env, windowsHide: true, stdio: 'pipe' });
    const worker = { child, key, error: null };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {}); // reported by close (also covers an unavailable executable)
    child.on('error', e => { worker.error = e.code === 'ENOENT' ? 'Part of Abliterato is missing. Reinstall the app.' : e.message; });
    worker.exited = new Promise(resolve => child.once('close', () => {
      if (this.worker === worker) this.worker = null;
      resolve();
    }));
    this.worker = worker;
    return worker;
  }

  run(spec, request, options = {}) {
    return this.enqueue(async () => {
      clearTimeout(this.timer);
      const id = ++this.sequence;
      if (this.worker && (this.worker.key !== spec.key || this.worker.child.killed)) await this.terminate();
      if (this.closed) throw new Error('Stopped.');
      options.signal?.throwIfAborted();
      const worker = this.worker || this.start(spec);
      try {
        const result = await exchange(worker, { ...request, id }, options);
        if (!this.closed && !worker.child.killed) this.idle(worker);
        return result;
      } catch (error) {
        await this.terminate(); // discard partial model state; never replay an interrupted request here
        throw error;
      }
    }, options.signal);
  }
}

function exchange(worker, request, { signal, onEvent, onStderr, timeout = 15 * 60000, stallMs = 5 * 60000 }) {
  const { child } = worker;
  return new Promise((resolve, reject) => {
    let pending = '', errorTail = '', watchdog;
    const deadline = timeout && setTimeout(() => fail(Object.assign(new Error('This operation timed out.'), { code: 'WORKER_TIMEOUT' })), timeout);
    const arm = () => {
      if (!stallMs) return;
      clearTimeout(watchdog);
      watchdog = setTimeout(() => fail(Object.assign(new Error('The worker stopped responding.'), { code: 'WORKER_STALLED' })), stallMs);
    };
    const cleanup = () => {
      clearTimeout(deadline);
      clearTimeout(watchdog);
      child.stdout.off('data', stdout);
      child.stderr.off('data', stderr);
      child.off('close', exited);
      signal?.removeEventListener('abort', abort);
    };
    const fail = error => { cleanup(); reject(error); };
    const abort = () => fail(new Error('Stopped.'));
    const exited = () => {
      if (worker.error) return fail(new Error(worker.error)); // Spawn failed, e.g. a missing executable.
      const detail = errorTail.trim().split(/[\r\n]+/).at(-1) || 'The local worker stopped unexpectedly.';
      fail(Object.assign(new Error(detail), { code: 'WORKER_EXITED' }));
    };
    const stderr = chunk => {
      arm();
      errorTail = (errorTail + chunk).slice(-2048);
      onStderr?.(chunk);
    };
    const stdout = chunk => {
      arm();
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      try {
        if (pending.length > 1024 * 1024) throw new Error('The worker returned too much data.');
        for (const line of lines) {
          if (signal?.aborted) return;
          if (line.length > 1024 * 1024) throw new Error('The worker returned too much data.');
          let event;
          try { event = JSON.parse(line); } catch { /* The worker ended or corrupted a frame. */ }
          if (event?.id !== request.id) throw Object.assign(new Error('Unexpected response from the local worker.'), { code: 'WORKER_PROTOCOL' });
          if (event.error) throw Object.assign(new Error(event.error), { code: 'MODEL_ERROR' });
          if (event.done) {
            cleanup();
            resolve(event);
            return;
          }
          onEvent?.(event);
        }
      } catch (error) { fail(error); }
    };
    child.stdout.on('data', stdout);
    child.stderr.on('data', stderr);
    child.once('close', exited);
    signal?.addEventListener('abort', abort, { once: true });
    arm();
    child.stdin.write(JSON.stringify(request) + '\n');
  });
}

module.exports = { InferenceWorker };
