// @ts-check
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
/** @param {string} channel @returns {(...args: unknown[]) => Promise<unknown>} */
const inv = channel => (...args) => ipcRenderer.invoke(channel, ...args);
const commands = /** @type {const} */ ([
  'state', 'new', 'rename', 'remove', 'branch', 'undo-request', 'locate', 'send', 'set-mode',
  'plan-suggestion', 'plan-suggestion-dismiss', 'edit-plan', 'start-plan', 'edit-goals', 'answer-questions',
  'later', 'unlater', 'send-later', 'stop', 'pause', 'resume', 'review', 'compact', 'auto-compact',
  'helper-message', 'helper-stop', 'helper-review', 'routine', 'background', 'folder', 'attach', 'detach',
  'use-image', 'models', 'import', 'download', 'pause-download', 'apps', 'app', 'accessibility',
  'accessibility-status', 'accessibility-open', 'accessibility-reveal', 'accessibility-move', 'relaunch',
  'gallery', 'gallery-text', 'gallery-save', 'gallery-reveal', 'gallery-fullscreen',
  'computer-setup', 'computer-start', 'computer-frame', 'computer-control', 'computer-input', 'computer-folder', 'computer-disconnect',
]);
/** @param {typeof commands[number] | 'drop'} command @param {...unknown} args */
async function invokeWorkspace(command, ...args) {
  /** @type {{ok: true, value: unknown} | {ok: false, error: string}} */
  const response = await ipcRenderer.invoke('workspace:' + command, ...args);
  if (!response.ok) throw new Error(response.error);
  return response.value;
}
/** @param {string} id @param {File[]} files */
async function drop(id, files) {
  await invokeWorkspace('drop', id, files.map(file => webUtils.getPathForFile(file)));
}
/** @param {string} id @param {File[]} files */
async function pasteImages(id, files) {
  if (!files.length || files.length > 10) throw new Error('Attach up to ten files at a time.');
  for (const file of files) {
    if (file.size > 64 * 1024 * 1024) throw new Error('Choose a picture under 64 MB.');
  }
  const sources = await Promise.all(files.map(async file => {
    const path = webUtils.getPathForFile(file);
    // Screenshots and copied bitmaps are clipboard Files without a filesystem path.
    if (path && /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(path)) return path;
    return new Uint8Array(await file.arrayBuffer());
  }));
  await invokeWorkspace('drop', id, sources);
}
/** @param {(message: unknown) => void} callback */
function onEvent(callback) {
  /** @param {Electron.IpcRendererEvent} _event @param {unknown} message */
  const listener = (_event, message) => callback(message);
  ipcRenderer.on('abimg:event', listener);
  return () => ipcRenderer.removeListener('abimg:event', listener);
}
contextBridge.exposeInMainWorld('abimg', {
  workspace: { ...Object.fromEntries(commands.map(command => [command, invokeWorkspace.bind(null, command)])), drop, pasteImages },
  info: inv('info'),
  reveal: inv('file:reveal'),
  setupStatus: inv('setup:status'),
  setupRun: inv('setup:run'),
  setupCancel: inv('setup:cancel'),
  setupOpenHome: inv('setup:openHome'),
  usage: inv('usage'),
  network: inv('network:get'),
  setVpnOnly: inv('network:vpn-only'),
  storage: inv('storage:get'),
  chooseStorage: inv('storage:choose'),
  theme: inv('theme:get'),
  setTheme: inv('theme:set'),
  notifications: { get: inv('notifications:get'), save: inv('notifications:save'), setEventSound: inv('notifications:event-sound'), test: inv('notifications:test'), settings: inv('notifications:settings'), sample: inv('notifications:sample') },
  onboarding: { status: inv('onboarding:status'), start: inv('onboarding:start'), choose: inv('onboarding:choose'), pause: inv('onboarding:pause'), resume: inv('onboarding:resume') },
  onEvent,
});
