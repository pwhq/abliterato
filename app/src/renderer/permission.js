// The guide for letting Abliterato use other apps (macOS Accessibility). It says why, opens the right place, watches
// for the switch by itself and offers a way out of each known snag. Other systems need no permission and never see it.
import { preferences } from './host.js';

const api = window.abimg.workspace;
const el = (id) => document.getElementById(id);
const RESUME = 'abliterato.permissionGuide';

export async function permissionStatus(front = false) {
  try {
    return await api['accessibility-status'](front);
  } catch {
    return { needed: false, trusted: true };
  }
}

/** Resolves true once access is on. Shows nothing when access is already on, unless `always` is set. */
export async function permissionGuide({ always = false } = {}) {
  const guide = el('permissionGuide');
  let status = await permissionStatus();
  if (!status.needed || (status.trusted && !always)) return true;
  if (guide.open) return false;
  let opened = 0;
  const paint = () => {
    guide.dataset.state = status.trusted ? 'granted' : 'waiting';
    for (const name of guide.querySelectorAll('[data-app-name]')) name.textContent = status.appName;
    el('guidePath').textContent =
      status.macos >= 27 ? 'Privacy & Security, in the list of apps allowed to control this Mac' : 'Privacy & Security › Accessibility';
    el('guideStatus').textContent = status.trusted
      ? 'Access is on. Abliterato can work in the apps you choose.'
      : opened
        ? 'Waiting for the switch. This updates by itself.'
        : '';
    el('guideMove').hidden = !status.movable || status.trusted;
    el('guideHelp').hidden = status.trusted;
    el('guideOpen').hidden = status.trusted;
    el('guideLater').textContent = status.trusted ? 'Done' : 'Do This Later';
    el('guideLater').dataset.ico = status.trusted ? 'check' : 'clock';
    if (opened && !status.trusted && Date.now() - opened > 20000) el('guideHelp').open = true;
  };
  const check = async () => {
    if (document.hidden && !opened) return;
    const before = status.trusted;
    status = await permissionStatus(!!opened && !before);
    paint();
    if (status.trusted && !before) el('guideLater').focus();
  };
  el('guideHelp').open = false;
  paint();
  guide.showModal();
  (status.trusted ? el('guideLater') : el('guideOpen')).focus();
  const timer = setInterval(check, 1000);
  window.addEventListener('focus', check);
  el('guideOpen').onclick = async () => {
    opened = Date.now();
    paint();
    await api['accessibility-open']().catch(() => {});
  };
  el('guideReveal').onclick = () => api['accessibility-reveal']().catch(() => {});
  el('guideMoveGo').onclick = () => api['accessibility-move']().catch(() => {});
  el('guideRestart').onclick = () => {
    preferences.setItem(RESUME, '1');
    api.relaunch().catch(() => {});
  };
  el('guideLater').onclick = () => guide.close();
  return new Promise((resolve) => {
    guide.onclose = () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
      resolve(status.trusted);
    };
  });
}

/** After "Restart Abliterato" in the guide, come back to it. */
export function resumePermissionGuide() {
  if (!preferences.getItem(RESUME)) return;
  preferences.removeItem(RESUME);
  permissionGuide({ always: true });
}
