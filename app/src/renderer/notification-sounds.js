import { preferences } from './host.js';
import { toast } from './toast.js';

const el = id => document.getElementById(id);
const api = window.abimg.notifications;
let desktop, setupStarted = false;

export function showNotificationOffer(firstRun) {
  el('notificationOffer').hidden = !api || !firstRun || (desktop !== null && !setupStarted);
}

export async function initNotificationSounds(info) {
  const picker = el('notificationSound'), preview = el('previewSound'), toggle = el('desktopNotifications');
  // Import the previous renderer-only preference once, including an explicit Off (empty string).
  const saved = await api.get(preferences.getItem('abliterato.notificationSound'), !!preferences.getItem('abliterato.chat'));
  const eventRows = [];
  for (const name of saved.sounds) picker.add(new Option(name));
  picker.value = saved.sound;
  desktop = saved.desktop;
  const appName = info.platform === 'darwin' && !info.packaged ? 'Electron' : 'Abliterato';
  const instructions = {
    darwin: `In System Settings › Notifications, choose ${appName} to turn alerts and sounds on or off.`,
    win32: 'In Windows Settings › System › Notifications, turn alerts for Abliterato on or off.',
    linux: 'In your desktop’s notification settings, choose Abliterato to turn alerts on or off.',
  }[info.platform];
  el('notificationHelp').textContent = instructions;
  el('setupNotificationHelp').textContent = instructions;
  function paint() {
    toggle.checked = desktop === true;
    preview.disabled = !picker.value;
    for (const { select, button } of eventRows) button.disabled = !picker.value || select.value === '';
    el('testNotification').disabled = !toggle.checked;
  }
  paint();
  el('notifications').hidden = false;

  let playing;
  function stop() {
    if (playing) void playing.close();
    playing = null;
  }
  async function play(name, isPreview) {
    if (!picker.value || !name || (playing && !isPreview)) return;
    stop();
    let context;
    try {
      context = playing = new AudioContext();
      await context.resume();
      const bytes = await api.sample(name);
      if (playing !== context) return;
      const buffer = await context.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      if (playing !== context) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => { if (playing === context) stop(); };
      source.start();
    } catch {
      if (context && playing !== context) return;
      stop();
      if (isPreview) toast('The sound could not play. Check your audio output and try again.', 'error');
    }
  }
  async function save(value) {
    desktop = value;
    paint();
    try { await api.save(picker.value, desktop); return true; }
    catch {
      const previous = await api.get();
      desktop = previous.desktop;
      picker.value = previous.sound;
      paint();
      toast('The notification setting could not be saved. Try again.', 'error');
      return false;
    }
  }
  async function test() {
    const requested = await api.test();
    toast(requested ? 'Test requested. Check your desktop notifications.' : 'Desktop notifications are unavailable. Check your notification settings.', requested ? 'info' : 'error');
  }
  async function openSettings() {
    if (!await api.settings()) toast(instructions);
  }
  picker.onchange = () => { stop(); void save(desktop); };
  toggle.onchange = () => save(toggle.checked);
  preview.onclick = () => play(picker.value, true);
  for (const [kind, event] of Object.entries(saved.events)) {
    const row = document.createElement('div'), label = document.createElement('label');
    const select = document.createElement('select'), button = document.createElement('button');
    row.className = 'event-sound-row';
    select.id = `sound-${kind}`;
    label.htmlFor = select.id;
    label.textContent = event.label;
    select.add(new Option('Use general sound', 'inherit'));
    for (const name of event.sounds) select.add(new Option(name));
    select.add(new Option('Off', ''));
    select.value = saved.eventSounds[kind] ?? 'inherit';
    select.onchange = async () => {
      stop();
      paint();
      try { await api.setEventSound(kind, select.value === 'inherit' ? null : select.value); }
      catch {
        select.value = (await api.get()).eventSounds[kind] ?? 'inherit';
        paint();
        toast('The event sound could not be saved. Try again.', 'error');
      }
    };
    button.type = 'button';
    button.className = 'work-button';
    button.dataset.ico = 'play';
    button.textContent = 'Preview';
    button.setAttribute('aria-label', `Preview sound: ${event.label}`);
    button.onclick = () => play(select.value === 'inherit' ? picker.value : select.value, true);
    eventRows.push({ select, button });
    row.append(label, select, button);
    el('eventSoundRows').append(row);
  }
  paint();
  el('openNotificationSettings').onclick = el('setupNotificationSettings').onclick = openSettings;
  el('testNotification').onclick = test;
  el('setupNotificationsYes').onclick = async () => {
    setupStarted = true;
    if (!await save(true)) { setupStarted = false; return; }
    el('setupNotificationChoice').hidden = true;
    el('setupNotificationManage').hidden = false;
    el('setupNotificationSettings').focus();
    await test(); // Registers the sender and lets macOS ask for permission on first use.
  };
  el('setupNotificationsLater').onclick = async () => {
    if (await save(false)) {
      el('notificationOffer').hidden = true;
      (el('progressDone').hidden ? el('progressPause') : el('progressDone')).focus();
    }
  };
  window.abimg.onEvent(event => {
    if (event.type === 'notification') void play(event.sound, false);
    if (event.type === 'notification-test-failed') toast('The test could not be delivered. Check your notification settings.', 'error');
  });
}
