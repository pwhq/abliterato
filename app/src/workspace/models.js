'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { downloadManifest, DEFAULT_HOSTS } = require('../setup/download');
const { engineEnv } = require('../setup/paths');
// Tests and the onboarding preview substitute a small catalog and a loopback stand-in for Hugging Face.
const catalog = require(process.env.ABIMG_CHAT_CATALOG ? path.resolve(process.env.ABIMG_CHAT_CATALOG) : './catalog.json');
function testBase() {
  try {
    const url = new URL(process.env.ABIMG_HF_BASE);
    return ['127.0.0.1', 'localhost'].includes(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

// One-shot workers use stderr for milestones; the resident worker frames them with its text.
const chatPhases = new Map([
  ['abliterato:loading', 'Loading the local model.'],
  ['abliterato:reading', 'Reading the conversation.'],
  ['abliterato:generating', 'Generating the first words.']
]);

function localProcess(executable, args, input, { env, signal, onText, onPhase, timeout = 15 * 60000, idleTimeout = 5 * 60000 } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable, args, { env, windowsHide: true, stdio: 'pipe' });
    let output = '',
      error = '',
      failure,
      failureCode,
      idleTimer;
    const stop = () => child.kill('SIGKILL');
    const timer = setTimeout(() => {
      failure = 'This operation timed out.';
      failureCode = 'WORKER_TIMEOUT';
      stop();
    }, timeout);
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        failure = 'The chat worker stopped responding.';
        failureCode = 'WORKER_STALLED';
        stop();
      }, idleTimeout);
    };
    armIdle();
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      armIdle();
      output += chunk;
      if (output.length > 512 * 1024) {
        failure = 'The worker returned too much data.';
        failureCode = 'WORKER_PROTOCOL';
        stop();
        return;
      }
      onText?.(output);
    });
    let pendingLine = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      error = (error + chunk).slice(-2048);
      if (onPhase) {
        const lines = (pendingLine + chunk).split(/\r?\n/);
        pendingLine = lines.pop().slice(-128);
        for (const line of lines) if (chatPhases.has(line)) onPhase(chatPhases.get(line));
      }
    });
    child.on('error', (e) => {
      failure =
        e.code === 'ENOENT' ? 'Part of Abliterato is missing. Reinstall the app.' : e.message;
    });
    child.stdin.on('error', () => {}); // The worker can reject a model before reading stdin.
    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(idleTimer);
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new Error('Stopped.'));
      else if (failure || code !== 0) {
        const lastError = error.trim().split(/\r?\n/).findLast(line => line && !chatPhases.has(line));
        if (!failure && (code === null || !lastError)) failureCode = 'WORKER_EXITED';
        reject(Object.assign(new Error(failure || lastError || 'Abliterato stopped unexpectedly. Try again.'), failureCode ? { code: failureCode } : {}));
      }
      else resolve(output.trim());
    });
    child.stdin.end(input);
  });
}

function regular(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
function catalogPath(P, item) {
  return path.join(P.HOME, 'models', 'chat', item.id, item.file.path);
}
function visionReady(P, base, index) {
  if (!regular(P.PY) || !regular(path.join(base, 'processor/tokenizer.json'))) return false;
  try {
    const weights = JSON.parse(fs.readFileSync(index, 'utf8')).weight_map;
    if (!weights['lm_head.weight']) return false;
    return [...new Set(Object.values(weights))].every(
      (name) => path.basename(name) === name && regular(path.join(path.dirname(index), name))
    );
  } catch {
    return false;
  }
}

function installedModels(P, imports) {
  const ram = os.totalmem() / 2 ** 30;
  const chat = catalog.map((item) => {
    const file = catalogPath(P, item);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    const present = stat?.isFile() && stat.size === item.file.size;
    let ready = false;
    if (present) {
      try {
        const verified = JSON.parse(fs.readFileSync(path.join(path.dirname(file), '.verified.json'), 'utf8'));
        ready = verified[`models/chat/${item.id}/${item.file.path}`] === `${stat.size}|${Math.round(stat.mtimeMs)}`;
      } catch { /* An unverified local copy can be checked without downloading it again. */ }
    }
    return {
      id: item.id,
      name: item.name,
      detail: item.detail,
      kind: 'gguf',
      file,
      bytes: item.file.size,
      fits: ram >= item.memoryGB,
      present: !!present,
      ready,
      downloadable: true
    };
  });
  const base = path.join(P.HOME, 'models', P.portable ? 'portable' : 'qwen-image-2.1-heretic');
  const file = path.join(
    base,
    P.portable ? 'qwen3vl_8b_heretic-Q4_K_M.gguf' : 'text_encoder/model.safetensors.index.json'
  );
  chat.splice(2, 0, {
    id: 'heretic',
    name: 'Sees pictures',
    detail: 'Qwen3-VL 8B · Heretic',
    kind: P.portable ? 'gguf' : 'vision',
    file,
    ready: P.portable ? regular(file) : visionReady(P, base, file),
    fits: ram >= (P.portable ? 8 : 24)
  });
  const image = [
    { id: 'qwen', name: 'Standard', detail: 'Qwen-Image 2.1 · Heretic' },
    { id: 'omni', name: 'Uncensored', detail: 'Qwen-Image 2.1 · Uncensored Omni', uncensored: true }
  ];
  for (const model of imports) {
    if (model.kind === 'image') image.push(model);
    else if (regular(model.file)) chat.push({ ...model, ready: true, fits: ram >= 2 + 1.25 * fs.statSync(model.file).size / 2 ** 30 });
  }
  return { chat, image };
}

function importedModel(P, kind, selected) {
  const file = fs.realpathSync(selected);
  if (kind === 'image') {
    const markers = P.portable
      ? [
          'qwen_image_2.1-Q4_K.gguf',
          'qwen3vl_8b_heretic-Q4_K_M.gguf',
          'mmproj-qwen3vl_8b_heretic-f16.gguf',
          'vae/qwen_image_2.1_vae_bf16.safetensors'
        ]
      : [
          'transformer/config.json',
          'text_encoder/config.json',
          'processor/tokenizer.json',
          'vae/config.json'
        ];
    if (!markers.every((name) => regular(path.join(file, name))))
      throw new Error('That folder is not a complete set of picture files for this computer.');
  } else {
    if (!regular(file) || !/\.gguf$/i.test(file))
      throw new Error('Choose a chat file ending in .gguf.');
    const fd = fs.openSync(file, 'r');
    try {
      const magic = Buffer.alloc(4);
      fs.readSync(fd, magic, 0, 4, 0);
      if (magic.toString() !== 'GGUF') throw new Error('That file is not a chat file Abliterato can use.');
    } finally {
      fs.closeSync(fd);
    }
  }
  return {
    id: crypto.createHash('sha256').update(file).digest('hex'),
    name: path.basename(file, '.gguf'),
    kind,
    file
  };
}

function chooseChat(models, id, preferVision = false) {
  const available = models.chat.filter((item) => item.ready && item.fits);
  const automatic = (preferVision && available.find((item) => item.kind === 'vision')) || available[0];
  const model = id === 'auto' ? automatic : models.chat.find((item) => item.id === id);
  if (!model?.ready) throw new Error('Chat is not set up yet. Open Settings, then Open Downloads.');
  return model;
}

/** Download a chat option, or with `verify` check every byte of the copy on disk and fetch again what is wrong. */
async function installChat(P, id, signal, onProgress, verify = false) {
  const item = catalog.find((entry) => entry.id === id);
  if (!item) throw new Error('That chat option no longer exists.');
  const dest = `models/chat/${id}`;
  const manifest = { repos: [{ repo: item.repo, revision: item.revision, dest, files: [item.file] }] };
  const disk = fs.statfsSync(P.HOME);
  const file = catalogPath(P, item);
  const partial = fs.statSync(file + '.part', { throwIfNoEntry: false })?.size || 0;
  const existing = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
  if (disk.bavail * disk.bsize + existing < item.file.size - Math.min(partial, item.file.size))
    throw new Error('Free up some space on this computer, then try the download again.');
  const base = testBase();
  const result = await downloadManifest(manifest, P.HOME, {
    hosts: base ? [base.hostname] : DEFAULT_HOSTS,
    ...(base ? { baseUrl: base.origin } : {}),
    signal,
    onProgress,
    forceVerify: verify,
    verifiedFile: path.join(P.HOME, dest, '.verified.json')
  });
  return { fetched: result.skipped < result.files };
}

// The chat helper reports problems in its own terms. Say them plainly.
const PLAIN = [
  [/Could not load this local GGUF model/, 'Abliterato could not open its chat files.', 'CHAT_FILES'],
  [/does not include a chat template|chat template is not supported/, 'That chat file is not a kind Abliterato can use.'],
  [/exceeds the model context|too long for one turn/, 'This request is too long for one reply. Shorten the message or its attachments.', 'CONTEXT_OVERFLOW'],
  [/Not enough memory to start this model/, 'This computer does not have enough free memory for this right now. Close other apps, or pick a lighter option at the top of the chat.'],
  [/The model could not complete the request|Invalid token in this model/, 'The model could not finish its reply.', 'MODEL_ERROR']
];
function plain(error) {
  const known = PLAIN.find(([pattern]) => pattern.test(error.message));
  return known ? Object.assign(new Error(known[1]), known[2] ? { code: known[2] } : {}) : error;
}

async function complete(P, worker, model, messages, signal, onText, onPhase, thread = null, options = {}) {
  const env = engineEnv(P, {
    ABIMG_ALLOW_NETWORK: '0',
    HF_HUB_DISABLE_PROGRESS_BARS: '1',
    PYTHONUNBUFFERED: '1'
  });
  const vision = model.kind === 'vision';
  const stat = fs.statSync(model.file, { throwIfNoEntry: false });
  const key = JSON.stringify([model.kind, model.file, stat?.ino, stat?.size, stat?.mtimeMs]);
  const executable = vision ? P.PY : path.join(P.WORKERS, process.platform === 'win32' ? 'abliterato-chat.exe' : 'abliterato-chat');
  const args = vision ? ['-B', '-E', '-s', '-u', path.join(P.LIB, 'abchat.py'), '--worker'] : ['--worker'];
  const decoder = new StringDecoder('utf8'); // A native token can end in the middle of a Unicode character.
  let text = '';
  const request = {
    model: model.file,
    thread,
    ...(options.compactAt && { compactAt: options.compactAt }),
    ...(options.countOnly && { countOnly: true }),
    messages: messages.map(({ sentAt, ...row }) => sentAt ? { ...row, content: `[Local time: ${sentAt}]\n${row.content}` } : row)
  };
  try {
    // The native worker also caps its JSON transport at 256 KiB. Detect it
    // before writing so an old, uncheckpointed chat takes the recovery path.
    if (Buffer.byteLength(JSON.stringify(request)) > 255 * 1024) {
      if (options.countOnly) return Infinity;
      throw new Error('Conversation exceeds the model context.');
    }
    const result = await worker.run({ key, executable, args, env }, request, {
      signal,
      onEvent(event) {
        if (event.phase) {
          const phase = chatPhases.get('abliterato:' + event.phase);
          if (phase) onPhase?.(phase);
          return;
        }
        const next = event.bytes ? decoder.write(Buffer.from(event.bytes)) : event.text;
        if (!next) return;
        text += next;
        if (text.length > 512 * 1024) throw new Error('The worker returned too much data.');
        onText?.(text);
      }
    });
    if (options.countOnly) return result.prompt;
    if (result?.compact) throw new Error('Conversation exceeds the model context.');
    if (Number.isFinite(result?.prompt)) options.onUsage?.(result.prompt + (result.tokens || 0));
    return (text + decoder.end()).trim();
  } catch (error) { throw plain(error); }
}

module.exports = { catalog, installedModels, importedModel, chooseChat, installChat, complete, localProcess };
