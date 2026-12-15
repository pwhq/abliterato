'use strict';
// Development only (`bun run dev:app`, never loaded when packaged). Styles can change during a turn; anything
// that replaces a window or process waits for the workspace to be idle, including outstanding approvals.
const fs = require('node:fs');
const path = require('node:path');

const RESTYLE = `for (const old of document.querySelectorAll('link[rel=stylesheet]')) {
  const next = old.cloneNode(); const url = new URL(old.href); url.searchParams.set('dev', Date.now()); next.href = url;
  next.onload = next.onerror = () => old.remove(); old.after(next);
}`;

function createDev({ src, assets, boundsFile, windows, busy, restart }) {
  let timer, pendingRestart, reload = false;
  const flush = () => {
    timer = undefined;
    if ((pendingRestart || reload) && busy()) {
      console.log('[dev] waiting for the current work to finish before reloading');
      return;
    }
    if (pendingRestart) {
      console.log(`[dev] ${pendingRestart} changed; restarting the idle app`);
      pendingRestart = undefined;
      reload = false;
      restart();
      return;
    }
    const full = reload; reload = false;
    for (const win of windows()) {
      if (win.webContents.isDestroyed()) continue;
      if (full) win.webContents.reloadIgnoringCache();
      else win.webContents.executeJavaScript(RESTYLE).catch(() => {});
    }
    console.log(`[dev] ${full ? 'reloaded' : 'restyled'} window`);
  };
  for (const dir of [src, assets]) {
    fs.watch(dir, { recursive: true }, (_event, file) => {
      if (!file || path.basename(file).startsWith('.')) return;
      if (dir === src && !file.startsWith('renderer' + path.sep)) pendingRestart = file;
      else if (path.extname(file) !== '.css') reload = true;
      clearTimeout(timer); timer = setTimeout(flush, 150);
    });
  }
  return {
    workspaceChanged() {
      if ((pendingRestart || reload) && !timer && !busy()) timer = setTimeout(flush, 150);
    },
    restarted: !!process.env.ABIMG_DEV_RESTART,
    bounds() { try { const b = JSON.parse(fs.readFileSync(boundsFile, 'utf8')); return { x: b.x, y: b.y, width: b.width, height: b.height }; } catch { return {}; } },
    track(win) {
      const save = () => { try { fs.writeFileSync(boundsFile, JSON.stringify(win.getNormalBounds())); } catch {} };
      win.on('moved', save); win.on('resized', save);
    },
  };
}

module.exports = { createDev };
