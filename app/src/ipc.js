// @ts-check
'use strict';
const { ipcMain } = require('electron');

/** @param {Electron.IpcMainInvokeEvent} event */
function assertWorkspaceWindow(event) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || frame.url !== 'app://ui/index.html') {
    throw new Error('Unknown workspace window.');
  }
}

/**
 * @template {unknown[]} Args
 * @param {string} channel
 * @param {(event: Electron.IpcMainInvokeEvent, ...args: Args) => unknown} action
 */
function handle(channel, action) {
  ipcMain.handle(channel, (event, ...args) => {
    assertWorkspaceWindow(event);
    return action(event, .../** @type {Args} */ (args));
  });
}

module.exports = { assertWorkspaceWindow, handle };
