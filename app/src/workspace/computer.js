'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID, createHash } = require('node:crypto');
const { folderGrant, locate, listFiles, readText, prepareChange, applyChange } = require('./files');
const { planRequest } = require('./web');

const execute = promisify(execFile);
const IMAGE = 'abliterato-computer:1';
const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Home', 'End', 'PageUp', 'PageDown']);
const installation = 'Start local Docker and follow Set up with Docker in Computer, then try again.';
const specs = [
  'computer_list_files(path?), computer_read_file(path): inspect files in the private computer workspace.',
  'computer_write_file(path, text): save a UTF-8 file in the computer workspace.',
  'computer_command(command): run a shell command inside the offline computer workspace, up to ten minutes.',
  'computer_navigate(path?, url?): open a file using {"path":"form.html"}, or open a public page using {"url":"https://example.org/"}. A successful navigation returns the page contents and control references; use them for the next action. Every public address needs separate approval and opens as an offline copy with no scripts or form submissions.',
  'computer_snapshot(): read the current page and its controls. Use the returned snapshot and ref for one action; inspect again after each change.',
  'computer_click(snapshot, ref): press a control using the snapshot ID and ref from the latest page, e.g. {"snapshot":"s1","ref":"e1"}. Read the returned page for the result.',
  'computer_type(snapshot, ref, text), computer_key(snapshot, ref, key), computer_scroll(snapshot, dy): fill a field, press a key or scroll by pixels. For secrets, call computer_request_help instead.',
  'computer_request_help(reason): hand the browser to the person and wait for Hand Back. Never ask them to put passwords or codes in chat.'
];

function dockerLocal() {
  const win = process.platform === 'win32';
  const binary = (win ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker/Docker/resources/bin/docker.exe')]
    : ['/usr/local/bin/docker', '/usr/bin/docker', path.join(os.homedir(), '.docker/bin/docker'), '/Applications/Docker.app/Contents/Resources/bin/docker']).find(fs.existsSync);
  const endpoint = win ? 'npipe:////./pipe/docker_engine' : [path.join(os.homedir(), '.docker/run/docker.sock'),
    path.join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, 'docker.sock'), '/var/run/docker.sock'].find(file => fs.statSync(file, { throwIfNoEntry: false })?.isSocket());
  if (!binary || !endpoint) throw new Error(installation);
  return { binary, args: ['--host', win ? endpoint : `unix://${endpoint}`] };
}

function bounded(value, limit, field) {
  if (typeof value !== 'string' || !value.length || value.length > limit || value.includes('\0')) throw new Error(`Invalid ${field}.`);
  return value;
}

// No sockets or published ports. Only the private work directory is shared with
// commands; the browser's profile lives on a separate mount the shell never sees.
class Computer {
  constructor(home, id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid chat computer.');
    this.root = path.join(home, 'computers', id);
    this.files = path.join(this.root, 'files');
    this.profile = path.join(this.root, 'profile');
    this.docker = dockerLocal();
    this.docker.args.unshift('--config', path.join(home, 'computer-docker-config'));
    const scope = createHash('sha256').update(this.root).digest('hex').slice(0, 32);
    this.browserName = `abliterato-browser-${scope}`;
    this.commandName = `abliterato-command-${scope}`;
    this.lifetime = new AbortController();
    this.epoch = randomUUID();
  }
  cli(args, options = {}) {
    return execute(this.docker.binary, [...this.docker.args, ...args], { windowsHide: true, timeout: 15000, maxBuffer: 256 * 1024, ...options });
  }
  async ready() {
    try {
      this.image = (await this.cli(['image', 'inspect', '--format', '{{.Id}}', IMAGE])).stdout.trim();
      if (!/^sha256:[a-f0-9]{64}$/.test(this.image)) throw new Error();
    } catch { throw new Error(installation); }
    // A hard exit can leave a command in Docker after the client disappears.
    // Stop exactly this computer's previous processes before accessing its files.
    for (const name of [this.commandName, this.browserName]) await this.removeContainer(name);
    for (const dir of [this.files, this.profile]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.grant = folderGrant(this.files);
    return this;
  }
  async removeContainer(name) {
    try { await this.cli(['rm', '-f', name]); }
    catch (error) { if (!String(error.stderr).includes('No such container')) throw error; }
  }
  options(browser) {
    const uid = process.getuid?.() || 1000, gid = process.getgid?.() || 1000;
    const mount = (source, target, readonly = false) => {
      // Docker's mount parser is CSV. Quote the entire source field, including commas in ABIMG_HOME.
      return `type=bind,"source=${source.replaceAll('"', '""')}",target=${target}${readonly ? ',readonly' : ''}`;
    };
    return ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--pids-limit=160', '--memory=1024m', '--cpus=2', '--init', '--log-driver=none', '--user', `${uid}:${gid}`,
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=192m,mode=1777', '--shm-size=128m', '--mount', mount(this.files, '/workspace', browser),
      ...(browser ? ['--mount', mount(this.profile, '/profile')] : []), '--workdir=/workspace', '--entrypoint=/usr/bin/env', this.image,
      '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/tmp', 'LANG=C.UTF-8'];
  }
  startBrowser() {
    const name = this.browserName;
    const script = fs.readFileSync(path.join(__dirname, 'computer-browser.py'), 'utf8');
    const child = spawn(this.docker.binary, [...this.docker.args, 'run', '--rm', '-i', '--name', name,
      ...this.options(true), 'python', '-I', '-u', '-c', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const session = { child, name, pending: new Map() };
    this.session = session;
    let buffer = '';
    const failed = () => {
      if (this.session === session) { this.session = null; this.epoch = randomUUID(); }
      for (const waiter of session.pending.values()) waiter.reject(Object.assign(new Error('The computer disconnected. Check its state before repeating an action.'), { uncertain: true }));
      session.pending.clear();
    };
    child.once('error', failed);
    child.once('close', failed);
    child.stdin.on('error', failed);
    child.stdout.setEncoding('utf8').on('data', data => {
      buffer += data;
      if (buffer.length > 3 * 1024 * 1024) { child.stdin.end(); failed(); return; }
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const reply = JSON.parse(line), waiter = session.pending.get(reply.id);
          session.pending.delete(reply.id);
          if (reply.error) waiter?.reject(Object.assign(new Error(reply.error), { uncertain: reply.uncertain === true })); else waiter?.resolve(reply.value);
        } catch { child.stdin.end(); failed(); return; }
      }
    });
    return session;
  }
  async browser(request, signal) {
    if (this.retiring) await this.retiring;
    signal?.throwIfAborted();
    if (this.closed) throw new Error('The computer is disconnected.');
    const session = this.session || this.startBrowser();
    const id = randomUUID();
    const deadline = AbortSignal.timeout(35000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const cancel = () => { void this.stopBrowser().catch(() => session.child.kill()); };
    stop.addEventListener('abort', cancel, { once: true });
    try {
      return await new Promise((resolve, reject) => {
        session.pending.set(id, { resolve, reject });
        session.child.stdin.write(JSON.stringify({ ...request, id }) + '\n');
      });
    } finally { stop.removeEventListener('abort', cancel); }
  }
  async stopBrowser() {
    const session = this.session;
    if (!session) return this.retiring;
    this.session = null;
    this.epoch = randomUUID();
    session.child.stdin.end();
    // Closing stdin normally flushes Chromium's profile and removes the container.
    const exited = new Promise(resolve => {
      const timer = setTimeout(resolve, 1500);
      session.child.once('close', () => { clearTimeout(timer); resolve(); });
    });
    this.retiring = exited.then(() => this.removeContainer(session.name)).finally(() => session.child.kill());
    try { await this.retiring; } finally { this.retiring = null; }
  }
  async command(command, signal) {
    const name = this.commandName;
    this.output = '';
    // Create first so cancellation always addresses a known container, even if
    // Stop races startup. PID 1 exiting also terminates background descendants.
    try {
      await this.cli(['create', '--name', name, ...this.options(false), 'timeout', '-k', '2', '600', '/bin/sh', '-c', command]);
      signal.throwIfAborted();
      const running = this.cli(['start', '-a', name], { timeout: 605000, signal });
      const append = chunk => { this.output = (this.output + chunk).slice(-16000); };
      running.child.stdout.setEncoding('utf8').on('data', append);
      running.child.stderr.setEncoding('utf8').on('data', append);
      const { stdout, stderr } = await running;
      return { text: (stdout + stderr).slice(-16000) || 'Command finished (exit 0).' };
    } catch (error) {
      signal.throwIfAborted();
      // execFile's default error contains all argv, including the proposed script.
      throw Object.assign(new Error(`Computer command failed (${error.code || 'interrupted'}). ${String(error.stderr || error.stdout || '').slice(-2000)}`),
        { uncertain: !!error.killed || !Number.isInteger(error.code) || error.code === 124 });
    } finally { await this.removeContainer(name); }
  }
  async prepare(call, signal) {
    const { name, arguments: args } = call;
    const op = name.slice('computer_'.length);
    if (op === 'list_files') return { text: listFiles(this.grant, args.path ?? '.') || 'Folder is empty.' };
    if (op === 'read_file') {
      const text = readText(locate(this.grant, args.path).file);
      return { text, observation: JSON.stringify([args.path, text]) };
    }
    if (op === 'snapshot') return this.inspect(signal);
    if (op === 'request_help') return { handoff: bounded(args.reason, 500, 'reason for help') };
    const review = { name, epoch: this.epoch };
    if (op === 'write_file') {
      const change = prepareChange(this.grant, 'write_file', args);
      return { review: { ...review, change, before: change.before, after: change.after, label: `${change.label} in the computer workspace` } };
    }
    if (op === 'command') return { review: { ...review, text: bounded(args.command, 8000, 'command'), label: 'Run a command in the private computer' } };
    let input = { op };
    if (op === 'navigate') {
      if (args.url !== undefined) {
        if (typeof args.url === 'string' && args.url.startsWith('file:')) {
          throw new Error(`This browser opens local files by workspace path. Use computer_navigate with the key "path", not a file URL or a path on the person's desktop. Files in this computer: ${listFiles(this.grant).slice(0, 2000) || '(empty)'}`);
        }
        const request = planRequest({ url: args.url });
        return { review: { ...review, request, label: `Open an offline copy of ${request.url}` } };
      }
      if (!locate(this.grant, args.path).stat.isFile()) throw new Error('Choose a workspace file.');
      input.path = args.path;
    } else {
      if (!['click', 'type', 'key', 'scroll'].includes(op)) throw new Error('Unknown computer action.');
      input.snapshot = bounded(args.snapshot, 64, 'snapshot');
      if (input.snapshot !== this.view?.snapshot) throw new Error('Inspect the page again before acting.');
      if (op !== 'scroll') input.ref = bounded(args.ref, 12, 'control reference');
      if (input.ref && !Object.hasOwn(this.view.controls, input.ref)) throw new Error('Choose a control from the latest inspection.');
      if (op === 'click' && Object.hasOwn(this.view.links, input.ref)) {
        const request = planRequest({ url: this.view.links[input.ref] });
        return { review: { ...review, request, input: { ...input, op: 'check_link' }, label: `Open an offline copy of ${request.url}` } };
      }
      if (op === 'type') input.text = bounded(args.text, 4000, 'text');
      if (op === 'key') {
        if (!KEYS.has(args.key)) throw new Error('Choose a navigation or editing key.');
        input.key = args.key;
      }
      if (op === 'scroll') {
        if (!Number.isInteger(args.dy) || Math.abs(args.dy) > 2000) throw new Error('Scroll by up to 2,000 pixels.');
        input.dy = args.dy;
      }
    }
    const target = input.ref ? this.view.controls[input.ref] : input.path || `${input.dy} px`;
    return { review: { ...review, input, text: input.text, label: `Computer: ${op} ${target}${input.key ? ' · ' + input.key : ''}` } };
  }
  async inspect(signal) {
    const view = await this.browser({ op: 'snapshot' }, signal);
    this.view = view;
    return { text: `Snapshot ${view.snapshot}\n${view.text}`, observation: view.text };
  }
  async apply(review, signal, openPage) {
    if (this.closed || review.epoch !== this.epoch) throw new Error('Computer control changed. Inspect the computer again.');
    if (review.name === 'computer_command') {
      this.runningCommand = this.command(review.text, AbortSignal.any([this.lifetime.signal, signal]));
      try { return await this.runningCommand; } finally { this.runningCommand = null; }
    }
    if (review.name === 'computer_write_file') {
      await applyChange(this.grant, review.change);
      return { text: review.label };
    }
    this.view = null;
    if (review.request) {
      if (review.input) await this.browser(review.input, signal);
      const page = await openPage(review.request);
      signal.throwIfAborted();
      await this.browser({ op: 'document', ...page }, signal);
    } else await this.browser(review.input, signal);
    try { return await this.inspect(signal); }
    catch (error) {
      signal.throwIfAborted();
      // The action already returned successfully. Retrying it to obtain a fresh
      // snapshot can submit twice. Report the missing observation separately.
      return { text: 'The action ran. Its result has not been verified; use computer_snapshot to check it.' };
    }
  }
  human(input) {
    if (input?.op === 'pointer' && Number.isInteger(input.x) && input.x >= 0 && input.x < 960 && Number.isInteger(input.y) && input.y >= 0 && input.y < 640)
      return this.browser({ op: 'pointer', x: input.x, y: input.y });
    if (input?.op === 'keyboard' && KEYS.has(input.key)) return this.browser({ op: 'keyboard', key: input.key });
    if (input?.op === 'keyboard' && typeof input.text === 'string') return this.browser({ op: 'keyboard', text: bounded(input.text, 4000, 'text') });
    if (input?.op === 'wheel' && Number.isInteger(input.dy) && Math.abs(input.dy) <= 2000) return this.browser({ op: 'wheel', dy: input.dy });
    throw new Error('Unknown computer input.');
  }
  async close() {
    this.closed = true;
    this.lifetime.abort();
    await Promise.all([this.stopBrowser(), this.runningCommand?.catch(() => {})]);
  }
}

module.exports = { Computer, specs };
