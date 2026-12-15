// Toasts, after shadcn/ui's Sonner: short messages that rise in the bottom right corner and leave by themselves.
// Problems are announced at once (role="alert") and stay a little longer; confirmations are polite. A toast never
// takes focus, waits while the pointer or keyboard is on it, and can be closed.
const LIFE = { error: 7000, success: 4000, info: 4000 };
const ICON = { error: 'circle-alert', success: 'circle-check', info: 'info' };
const MOST = 3;

export function toast(message, kind = 'info') {
  if (!message) return;
  const host = document.getElementById('toasts');
  for (const old of host.children) if (old.dataset.message === message) old.remove(); // say a repeated thing once
  const item = document.createElement('li'),
    text = document.createElement('span'),
    close = document.createElement('button');
  item.className = 'toast-item';
  item.dataset.kind = kind;
  item.dataset.ico = ICON[kind];
  item.dataset.message = message;
  item.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  text.textContent = message;
  close.type = 'button';
  close.dataset.ico = 'x';
  close.setAttribute('aria-label', 'Close');
  item.append(text, close);
  let timer;
  const leave = () => {
    clearTimeout(timer);
    item.remove();
    if (!host.children.length) host.hidePopover();
  };
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(leave, LIFE[kind]);
  };
  close.onclick = leave;
  item.onpointerenter = item.onfocusin = () => clearTimeout(timer);
  item.onpointerleave = item.onfocusout = wait;
  host.append(item);
  while (host.children.length > MOST) host.firstElementChild.remove();
  // Showing it again puts it above a dialog that opened in the meantime.
  if (host.matches(':popover-open')) host.hidePopover();
  host.showPopover();
  wait();
}
