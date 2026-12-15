import { initBackdrop } from './backdrop.js';
import { icons } from './icons.js';
import { initNotificationSounds } from './notification-sounds.js';
import { toast } from './toast.js';
import { initOnboarding, showOnboarding } from './onboarding.js';
import { resumePermissionGuide } from './permission.js';
import { initUsage } from './usage.js';
import { greet, initWorkspace } from './workspace.js';

const api = window.abimg;

async function init() {
  for (const el of document.querySelectorAll('[data-icon]')) if (!el.firstChild) el.innerHTML = icons[el.dataset.icon] || '';
  const info = await api.info();
  if (api.notifications) await initNotificationSounds(info).catch(() => toast('Notification settings could not be loaded.', 'error'));
  document.documentElement.dataset.platform = info.platform;
  document.getElementById('backgroundHint').textContent = `Reopen Abliterato from the ${info.trayLocation}. Routines run while the computer is awake and Abliterato is running.`;
  initBackdrop();
  initUsage();
  // A click on the dimmed area around a dialog closes it; a drag that merely ends there does not.
  for (const dialog of document.querySelectorAll('dialog')) {
    const outside = (e) => { const r = dialog.getBoundingClientRect(); return e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
    let pressed = false;
    dialog.addEventListener('pointerdown', (e) => { pressed = outside(e); });
    dialog.addEventListener('click', (e) => { if (pressed && outside(e)) dialog.close(); pressed = false; });
  }
  for (const opener of document.querySelectorAll('[data-open]')) opener.onclick = () => document.getElementById(opener.dataset.open).showModal();
  document.getElementById('localGuideDone').onclick = () => document.getElementById('localGuide').close();
  // Info buttons: the one place for extra detail. Shown on hover, keyboard focus or a click.
  const tip = document.getElementById('infoTip');
  const showTip = (e) => {
    const from = e.target.closest?.('[data-info]');
    if (!from) return;
    tip.textContent = from.dataset.info;
    tip.showPopover();
    const box = from.getBoundingClientRect();
    tip.style.setProperty('left', `${Math.max(8, Math.min(box.left + box.width / 2 - tip.offsetWidth / 2, innerWidth - tip.offsetWidth - 8))}px`);
    tip.style.setProperty('top', `${box.bottom + 6 + tip.offsetHeight > innerHeight ? box.top - tip.offsetHeight - 6 : box.bottom + 6}px`);
  };
  const hideTip = (e) => { if (e.target.closest?.('[data-info]')) tip.hidePopover(); };
  for (const type of ['pointerover', 'focusin']) document.addEventListener(type, showTip);
  document.addEventListener('click', (e) => e.target.closest?.('.info') ? showTip(e) : hideTip(e));
  for (const type of ['pointerout', 'focusout']) document.addEventListener(type, hideTip);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') tip.hidePopover(); });
  await initWorkspace(showOnboarding);
  await initOnboarding({
    announce: (text) => { document.getElementById('sr').textContent = text; },
    onClose: greet,
    onPictures: () => window.dispatchEvent(new Event('workspace-models-changed')),
  });
  resumePermissionGuide();
  document.body.classList.add('ready');
}

init();
