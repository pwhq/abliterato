'use strict';

// Use the operating system's name for the recoverable destination, including in approval prompts.
const trashName = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';
const trayLocation = process.platform === 'darwin' ? 'menu bar' : 'system tray';

module.exports = { trashName, trayLocation };
