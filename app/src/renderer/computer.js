const el = id => document.getElementById(id);

export function computerView(api, refresh) {
  const dialog = el('computerView'), screen = el('computerScreen'), error = el('computerError');
  let thread, shown, timer, generation = 0, busy = false;
  function problem(text) {
    error.textContent = text;
    error.hidden = !text;
  }
  function update(chat) {
    thread = chat;
    el('openComputer').hidden = !api['computer-start'] || !!chat.parentId;
    if (!dialog.open) return;
    if (shown !== chat.id) { dialog.close(); return; }
    const connected = !!chat.computer, person = chat.computer?.driver === 'person';
    el('computerSetup').hidden = connected;
    el('startComputer').hidden = connected;
    const drive = el('driveComputer');
    drive.hidden = el('computerFolder').hidden = el('disconnectComputer').hidden = el('zoomComputer').hidden = !connected;
    drive.textContent = person ? 'Hand Back' : 'Take Control';
    drive.dataset.ico = person ? 'arrow-right' : 'play';
    screen.tabIndex = person ? 0 : -1;
    screen.dataset.control = person ? 'person' : 'agent';
    const running = ['working', 'queued', 'review', 'question', 'paused'].includes(chat.task?.status);
    el('stopComputerTask').hidden = !connected || !running;
    el('computerStatus').textContent = connected ? [person ? 'You have control.' : 'Abliterato has control.', running && chat.task.activity].filter(Boolean).join(' ') : 'No computer connected';
  }
  async function frame(token) {
    if (!dialog.open || token !== generation || !thread.computer) return;
    try {
      const result = await api['computer-frame'](shown);
      if (!dialog.open || token !== generation || !thread.computer) return;
      screen.src = `data:image/jpeg;base64,${result.jpeg}`;
      screen.hidden = false;
      const last = thread.messages.findLast(m => m.tool === 'computer_command');
      const output = result.output || last?.text;
      el('computerTerminal').hidden = !output;
      if (output) el('computerTerminal').querySelector('pre').textContent = output;
      timer = setTimeout(() => frame(token), 650);
    } catch (e) { if (token === generation) { problem(e.message); screen.hidden = true; } }
  }
  function restart() {
    clearTimeout(timer);
    screen.hidden = true;
    screen.removeAttribute('src');
    el('computerTerminal').hidden = true;
    frame(++generation);
  }
  function action(id, fn) {
    el(id).onclick = async () => {
      if (busy) return;
      busy = true;
      el(id).disabled = true;
      problem('');
      try { await fn(); await refresh(); }
      catch (e) { problem(e.message); }
      finally { busy = false; el(id).disabled = false; }
      if (dialog.open) restart();
    };
  }
  el('openComputer').onclick = () => {
    shown = thread.id;
    el('computerStage').classList.remove('actual-size');
    el('zoomComputer').setAttribute('aria-pressed', 'false');
    problem('');
    dialog.showModal();
    update(thread);
    restart();
  };
  el('closeComputer').onclick = () => dialog.close();
  el('zoomComputer').onclick = () => {
    const actual = el('computerStage').classList.toggle('actual-size');
    el('zoomComputer').setAttribute('aria-pressed', String(actual));
  };
  dialog.addEventListener('close', () => { ++generation; clearTimeout(timer); screen.removeAttribute('src'); });
  action('startComputer', () => api['computer-start'](shown));
  action('computerRecipe', () => api['computer-setup']());
  action('computerFolder', () => api['computer-folder'](shown));
  action('stopComputerTask', () => api.stop(shown));
  action('disconnectComputer', () => api['computer-disconnect'](shown));
  action('driveComputer', () => api['computer-control'](shown, thread.computer.driver === 'person' ? 'agent' : 'person', thread.computer.revision));
  const input = data => {
    if (!busy && thread.computer?.driver === 'person') api['computer-input'](shown, thread.computer.revision, data).catch(e => problem(e.message));
  };
  screen.onclick = e => {
    const box = screen.getBoundingClientRect();
    screen.focus();
    input({ op: 'pointer', x: Math.floor((e.clientX - box.left) * 960 / box.width), y: Math.floor((e.clientY - box.top) * 640 / box.height) });
  };
  screen.onkeydown = e => {
    // Escape closes the dialog. Shift+Tab always lets keyboard users leave the screen.
    if (thread.computer?.driver !== 'person' || e.key === 'Escape' || e.metaKey || e.ctrlKey || e.altKey || (e.shiftKey && e.key === 'Tab')) return;
    if (e.key.length !== 1 && !['Enter','Tab','Backspace','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    input(e.key.length === 1 ? { op: 'keyboard', text: e.key } : { op: 'keyboard', key: e.key });
  };
  screen.onpaste = e => { e.preventDefault(); input({ op: 'keyboard', text: e.clipboardData.getData('text/plain') }); };
  screen.onwheel = e => { if (thread.computer?.driver === 'person') { e.preventDefault(); input({ op: 'wheel', dy: Math.round(Math.max(-2000, Math.min(2000, e.deltaY))) }); } };
  return { update };
}
