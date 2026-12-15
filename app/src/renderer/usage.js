// The line under the chat's model pickers: memory, processor and disk on this computer, refreshed while it is on screen.
const api = window.abimg;
const GB = 2 ** 30;
const gb = (bytes) => (bytes >= 100 * GB ? Math.round(bytes / GB) : Math.round((bytes / GB) * 10) / 10);

function item(icon, name) {
  const box = document.createElement('span'),
    meter = document.createElement('span'),
    value = document.createElement('span');
  box.className = 'usage-item';
  box.dataset.ico = icon;
  meter.className = 'usage-meter';
  meter.setAttribute('role', 'meter');
  meter.setAttribute('aria-label', name);
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', '100');
  meter.append(document.createElement('i'));
  box.append(name, meter, value);
  return {
    box,
    set(fraction, text) {
      box.hidden = fraction == null;
      if (fraction == null) return;
      meter.firstChild.style.setProperty('--p', String(fraction));
      meter.dataset.level = fraction >= 0.9 ? 'high' : 'ok';
      meter.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
      meter.setAttribute('aria-valuetext', text);
      value.textContent = text;
    }
  };
}

export function initUsage() {
  const strip = document.getElementById('usageStrip');
  if (!api.usage) return;
  const memory = item('memory-stick', 'Memory'),
    processor = item('cpu', 'Processor'),
    disk = item('hard-drive', 'Disk');
  strip.append(memory.box, processor.box, disk.box);
  strip.hidden = false;
  const read = async () => {
    if (document.hidden || !strip.offsetParent) return; // not on screen: leave the computer alone
    const now = await api.usage();
    memory.set(now.memory.used / now.memory.total, `${gb(now.memory.used)} of ${gb(now.memory.total)} GB`);
    processor.set(now.processor, now.processor == null ? '' : `${Math.round(now.processor * 100)}%`);
    disk.set(now.disk && 1 - now.disk.free / now.disk.total, now.disk ? `${gb(now.disk.free)} GB free` : '');
  };
  read().then(() => setTimeout(read, 600));
  setInterval(read, 2000);
  document.addEventListener('visibilitychange', read);
}
