'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createNotifications, openNotificationSettings } = require('../src/notifications');

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: foreground cues, native background alerts, mute and click targets`, t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-notifications-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    let focused = true, banner, clicked, target;
    const plays = [];
    const soundDirectory = path.join(__dirname, '../assets/notification-sounds');
    class Native extends EventEmitter {
      static isSupported() { return true; }
      constructor(options) { super(); this.options = options; }
      show() { banner = this.options; clicked = () => this.emit('click'); }
    }
    const host = { directory, platform, packaged: true, soundDirectory, Notification: Native,
      focused: () => focused, play: name => plays.push(name), open: value => { target = value; }, failed: assert.fail,
      linuxBanner(options) { banner = options; clicked = options.clicked; return new EventEmitter(); } };
    const alerts = createNotifications(host);
    t.after(() => alerts.close());
    const initial = alerts.initialize();
    assert.equal(initial.sound, 'Ghost Tiptoe');
    assert.equal(initial.desktop, null);
    const variants = Object.values(initial.events).flatMap(event => event.sounds);
    assert.equal(new Set(variants).size, 18);
    for (const event of Object.values(initial.events)) assert.equal(event.sounds.length, 3);
    for (const name of [...initial.sounds, ...variants]) {
      const bytes = fs.readFileSync(path.join(soundDirectory, `${name}.wav`));
      assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
    }
    alerts.notify('done');
    assert.deepEqual(plays, ['Ghost Tiptoe']);
    assert.equal(banner, undefined);
    focused = false;
    assert.equal(alerts.notify('approval', { threadId: 'parent-chat' }), false);
    alerts.save(initial.sound, true);
    alerts.setEventSound('approval', 'Seance Knock');
    assert.equal(alerts.notify('approval', { threadId: 'parent-chat' }), true);
    assert.equal(banner.body, 'A task needs your approval.');
    assert.deepEqual(plays, ['Ghost Tiptoe']);
    if (platform === 'darwin') assert.equal(banner.sound, 'Seance Knock.wav');
    if (platform === 'win32') assert.equal(banner.silent, false);
    if (platform === 'linux') assert.equal(banner.soundFile, path.join(soundDirectory, 'Seance Knock.wav'));
    clicked();
    assert.deepEqual(target, { threadId: 'parent-chat' });
    alerts.save('', true);
    alerts.notify('download', { downloads: 'setup' });
    if (platform === 'linux') assert.equal(banner.soundFile, null);
    else assert.equal(banner.silent, true);
    clicked();
    assert.equal(target.downloads, 'setup');
    focused = true;
    assert.ok(alerts.notify('test'));
    assert.equal(banner.body, 'This is your test notification.');
    alerts.notify('approval');
    assert.deepEqual(plays, ['Ghost Tiptoe']);
    const restored = createNotifications(host);
    assert.equal(restored.initialize('Moon Bell', true).sound, '');
    restored.save('Ghost Tiptoe', true);
    restored.notify('approval');
    restored.setEventSound('attention', 'Lost Little Ghost');
    restored.notify('download-error');
    restored.setEventSound('question', '');
    restored.notify('question');
    restored.setEventSound('approval', null);
    restored.notify('approval');
    assert.deepEqual(plays, ['Ghost Tiptoe', 'Seance Knock', 'Lost Little Ghost', 'Ghost Tiptoe']);
    assert.throws(() => alerts.setEventSound('approval', 'Spirit Camera'), /Unknown/);
    assert.throws(() => alerts.save('../unknown', true), /Unknown/);
  });
}

test('older profiles get the chosen event defaults without losing custom, silent or inherited cues', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-sound-defaults-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'notifications.json'), JSON.stringify({ sound: 'Moon Bell', desktop: false,
    eventSounds: { picture: 'Spirit Camera', undo: '' } }));
  const plays = [];
  const host = { directory, focused: () => true, play: name => plays.push(name) };
  const alerts = createNotifications(host);
  for (const kind of ['approval', 'question', 'attention', 'download-error', 'picture', 'download', 'undo', 'done']) alerts.notify(kind);
  assert.deepEqual(plays, ['Phantom Doorbell', 'Curious Boo', 'Lost Little Ghost', 'Lost Little Ghost', 'Spirit Camera', 'Ghost Post', 'Moon Bell']);
  alerts.setEventSound('approval', null);
  const reopened = createNotifications(host);
  assert.equal(reopened.initialize().eventSounds.approval, null);
  reopened.notify('approval');
  assert.equal(plays.at(-1), 'Moon Bell');
});

test('system settings use fixed local destinations and unknown desktops get instructions', async () => {
  const links = [];
  for (const platform of ['darwin', 'win32']) assert.ok(await openNotificationSettings(platform, url => links.push(url)));
  assert.deepEqual(links, ['x-apple.systempreferences:com.apple.Notifications-Settings.extension', 'ms-settings:notifications']);
  assert.equal(await openNotificationSettings('linux', assert.fail, 'other'), false);
});
