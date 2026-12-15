'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const sounds = ['Pocket Latch', 'Ghost Tiptoe', 'Bubble Post', 'Moon Bell', 'Clockwork Wren', 'Velvet Knock'];
const events = {
  approval: { label: 'Approval needed', sounds: ['Seance Knock', 'Keyhole Wisp', 'Phantom Doorbell'] },
  question: { label: 'Question waiting', sounds: ['Curious Boo', 'Attic Echo', 'Spirit Flute'] },
  attention: { label: 'Task or download problem', sounds: ['Lost Little Ghost', 'Flickering Wisp', 'Floorboard Phantom'] },
  picture: { label: 'Picture ready', sounds: ['Haunted Portrait', 'Spirit Camera', 'Watercolor Wisp'] },
  download: { label: 'Download ready', sounds: ['Ghost Post', 'Spectral Satchel', 'Midnight Courier'] },
  undo: { label: 'Undo complete', sounds: ['Phantom Rewind', 'Fading Footsteps', 'Unrattled Chains'] },
};
const sampleNames = new Set([...sounds, ...Object.values(events).flatMap(event => event.sounds)]);
const defaultEventSounds = {
  approval: 'Phantom Doorbell', question: 'Curious Boo', attention: 'Lost Little Ghost',
  picture: 'Haunted Portrait', download: 'Ghost Post', undo: 'Fading Footsteps',
};
const bodies = new Map([
  ['done', 'A task is finished.'], ['approval', 'A task needs your approval.'],
  ['question', 'A task is waiting for your answer.'], ['picture', 'Your picture is ready.'],
  ['attention', 'A task needs your attention.'], ['undo', 'Undo is complete.'],
  ['download', 'Your download is ready.'], ['download-error', 'A download needs your attention.'],
  ['test', 'This is your test notification.'],
]);

// Electron's libnotify backend omits the freedesktop sound hints, including suppress-sound.
function showLinuxBanner({ body, soundFile, signal, clicked, failed }) {
  return execFile('/usr/bin/notify-send', ['--app-name=Abliterato', '--icon=abliterato', '--hint=string:desktop-entry:abliterato',
    soundFile ? `--hint=string:sound-file:${soundFile}` : '--hint=boolean:suppress-sound:true',
    '--action=default=Open', '--', 'Abliterato', body], { signal, maxBuffer: 8192 }, (error, result) => {
    if (signal.aborted) return;
    if (result.trim() === 'default') clicked();
    else if (error) failed(error.message);
  });
}

function createNotifications({ directory, Notification, platform, packaged, headless, focused, play, open, failed,
  soundDirectory, linuxBanner = showLinuxBanner }) {
  const file = path.join(directory, 'notifications.json');
  const linuxBanners = new Set();
  let settings;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* First use. */ }
  const stored = settings?.eventSounds;
  if (settings && typeof settings === 'object') {
    settings.eventSounds = { ...defaultEventSounds };
    for (const [kind, event] of Object.entries(events)) {
      const name = stored?.[kind];
      if (name === null || name === '' || event.sounds.includes(name)) settings.eventSounds[kind] = name;
    }
  }
  function persist(next) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(next));
    fs.renameSync(file + '.tmp', file);
    settings = next;
    return next;
  }
  function save(sound, desktop) {
    if ((sound !== '' && !sounds.includes(sound)) || (desktop !== null && typeof desktop !== 'boolean'))
      throw new Error('Unknown notification setting.');
    return persist({ sound, desktop, eventSounds: settings?.eventSounds || { ...defaultEventSounds } });
  }
  function initialize(legacySound, returning) {
    if (!settings || ![true, false, null].includes(settings.desktop) || !['', ...sounds].includes(settings.sound)) {
      const sound = legacySound == null ? 'Ghost Tiptoe' : sounds.includes(legacySound) ? legacySound : '';
      save(sound, returning === true ? true : null);
    }
    return { ...settings, sounds, events };
  }
  function setEventSound(kind, name) {
    if (!Object.hasOwn(events, kind) || (name !== null && name !== '' && !events[kind].sounds.includes(name)))
      throw new Error('Unknown event or sound.');
    initialize();
    // An explicit null keeps following the general cue, even after a restart.
    const eventSounds = { ...settings.eventSounds, [kind]: name };
    return persist({ ...settings, eventSounds });
  }
  function notify(kind, target = {}) {
    const body = bodies.get(kind);
    if (!body) return false;
    const base = settings?.sound;
    const cue = settings?.eventSounds?.[kind === 'download-error' ? 'attention' : kind] ?? base;
    const sound = sounds.includes(base) && sampleNames.has(cue) ? cue : '';
    if (kind !== 'test' && focused()) { if (sound) play(sound); return true; }
    if (settings?.desktop !== true || headless) return false;
    try {
      const clicked = () => open(target);
      if (platform === 'linux') {
        const controller = new AbortController();
        const child = linuxBanner({ body, soundFile: sound ? path.join(soundDirectory, `${sound}.wav`) : null,
          signal: controller.signal, clicked, failed: reason => failed(kind, reason) });
        linuxBanners.add(controller);
        child.once('close', () => linuxBanners.delete(controller));
        return true;
      }
      if (!Notification.isSupported()) return false;
      const note = new Notification({ title: 'Abliterato', body, silent: !sound,
        ...(platform === 'darwin' && packaged && sound ? { sound: `${sound}.wav` } : {}) });
      note.once('click', clicked);
      note.once('failed', (_event, reason) => failed(kind, reason));
      note.show();
      return true; // Submitted to the OS; delivery still depends on its settings.
    } catch (e) { failed(kind, e.message); return false; }
  }
  return { initialize, save, setEventSound, notify, close() { for (const banner of linuxBanners) banner.abort(); } };
}

async function openNotificationSettings(platform, openExternal, desktop = process.env.XDG_CURRENT_DESKTOP || '') {
  try {
    if (platform === 'darwin' || platform === 'win32') {
      await openExternal(platform === 'darwin' ? 'x-apple.systempreferences:com.apple.Notifications-Settings.extension' : 'ms-settings:notifications');
      return true;
    }
    const choices = /kde/i.test(desktop) ? [['/usr/bin/systemsettings', 'kcm_notifications'], ['/usr/bin/systemsettings5', 'kcm_notifications']]
      : /gnome|unity/i.test(desktop) ? [['/usr/bin/gnome-control-center', 'notifications']] : [];
    const command = choices.find(([binary]) => fs.existsSync(binary));
    if (!command) return false;
    return await new Promise(resolve => {
      const child = spawn(command[0], command.slice(1), { detached: true, stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('spawn', () => { child.unref(); resolve(true); });
    });
  } catch { return false; }
}

module.exports = { createNotifications, openNotificationSettings, sampleNames };
