import { node } from './tool-card.js';
import { toast } from './toast.js';

const el = id => document.getElementById(id);
const compact = matchMedia('(max-width: 800px)');
const api = window.abimg.workspace;
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function metadata(item, includeDate = true) {
  const type = /\.([^.]+)$/.exec(item.name)?.[1]?.toUpperCase() || (item.kind === 'image' ? 'Image' : 'File');
  let size;
  if (item.size != null) size = item.size < 1024 ? `${item.size} B` : item.size < 1024 ** 2 ? `${Math.ceil(item.size / 1024)} KB` : `${(item.size / 1024 ** 2).toFixed(1)} MB`;
  return [type, size, includeDate && item.time && date.format(item.time), item.unavailable && 'Unavailable'].filter(Boolean).join(' · ');
}

function imageSrc(chat, item, width = 0) {
  return item.url || `img://gallery/?${new URLSearchParams({ chat, item: item.id, w: String(width), v: item.version || '' })}`;
}

export function createGallery({ getThread, isBusy, jump, handle }) {
  const pane = el('artifactPane'), stage = el('galleryStage'), image = el('artifactImage');
  let chat = null, items = [], active = null, filter = 'all', selecting = false, expanded = false;
  let opener, fromList = false, listPosition = 0, load = 0, preview = 0, signature = '', pointer;
  const selected = new Set();
  const visible = () => items.filter(item => filter === 'all' || (filter === 'image') === (item.kind === 'image'));
  const current = () => items.find(item => item.id === active);
  const modal = () => chat !== null && (compact.matches || expanded);

  function layout() {
    pane.classList.toggle('expanded', expanded);
    pane.setAttribute('role', modal() ? 'dialog' : 'complementary');
    if (modal()) pane.setAttribute('aria-modal', 'true'); else pane.removeAttribute('aria-modal');
    for (const control of [el('chatRail'), document.querySelector('.chat-header'), el('threadScroll'), el('composer'), el('welcomeChips'), el('composerHints')]) control.inert = modal();
    el('openGallery').setAttribute('aria-expanded', String(chat !== null));
    const full = el('fullscreenArtifact');
    full.textContent = expanded ? 'Exit Full Screen' : 'Full Screen';
    full.dataset.ico = expanded ? 'minimize-2' : 'maximize-2';
    full.setAttribute('aria-pressed', String(expanded));
  }

  function fullscreen(value, native = true) {
    if (expanded === value) return;
    expanded = value;
    if (native && api['gallery-fullscreen']) Promise.resolve(api['gallery-fullscreen'](chat, value)).catch(e => toast(e.message, 'error'));
    layout();
  }

  function close(restore = true) {
    if (!chat) return;
    fullscreen(false);
    chat = active = null;
    ++load; ++preview;
    pane.hidden = true;
    image.onload = image.onerror = null;
    image.removeAttribute('src');
    el('artifactText').textContent = '';
    el('galleryItems').replaceChildren();
    items = []; selected.clear(); signature = ''; pointer = null;
    layout();
    if (restore) (opener?.isConnected ? opener : el('openGallery')).focus();
    opener = null;
  }

  function selectionBar() {
    el('gallerySelect').textContent = selecting ? 'Done' : 'Select';
    el('gallerySelect').setAttribute('aria-pressed', String(selecting));
    el('gallerySelection').hidden = !selecting;
    el('gallerySelectedCount').textContent = `${selected.size} selected`;
    el('gallerySaveSelected').disabled = !selected.size;
  }

  function renderList() {
    const list = el('galleryItems'), prior = list.scrollTop;
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.item : null;
    const contents = document.createDocumentFragment();
    let section, group;
    for (const item of visible()) {
      const day = item.time ? date.format(item.time) : 'Earlier';
      if (group !== day) {
        contents.append(node('h3', day, 'gallery-date'));
        section = node('div', null, 'gallery-grid'); contents.append(section); group = day;
      }
      const b = node('button', null, item.kind === 'image' ? 'gallery-photo' : 'gallery-file');
      b.type = 'button'; b.dataset.item = item.id;
      b.setAttribute('aria-label', `${selecting ? 'Select' : 'Preview'} ${item.name}`);
      b.title = item.name;
      if (selecting) { b.setAttribute('aria-pressed', String(selected.has(item.id))); b.disabled = !!item.unavailable; }
      if (item.kind === 'image' && !item.unavailable) {
        const im = node('img'); im.alt = ''; im.loading = 'lazy'; im.decoding = 'async';
        im.onerror = () => { im.remove(); b.classList.add('missing-thumb'); };
        im.src = imageSrc(chat, item, 320); b.append(im);
      } else {
        const icon = node('span', null, 'gallery-file-icon'); icon.dataset.ico = item.kind === 'image' ? 'image' : 'files';
        b.append(icon);
      }
      const caption = node('span', null, 'gallery-tile-caption');
      caption.append(node('strong', item.name), node('small', metadata(item, item.kind !== 'image')));
      b.append(caption); section.append(b);
    }
    list.replaceChildren(contents); list.scrollTop = prior;
    if (focused) list.querySelector(`[data-item="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    if (focused && !list.contains(document.activeElement)) el('galleryFilters').querySelector('[aria-pressed="true"]')?.focus();
    const empty = !visible().length;
    const notice = el('galleryEmpty'); notice.hidden = !empty;
    notice.textContent = !items.length ? 'Images and files shared in this chat will appear here.' : filter === 'file' ? 'No files in this chat.' : 'No images in this chat.';
    el('gallerySelect').hidden = !api['gallery-save'] || !items.length;
    for (const b of el('galleryFilters').children) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
    selectionBar();
  }

  function browse(focusId) {
    fullscreen(false); ++preview; active = null;
    image.onload = image.onerror = null; image.removeAttribute('src');
    el('artifactText').textContent = '';
    el('galleryDetail').hidden = true; el('galleryBrowse').hidden = false;
    renderList(); el('galleryItems').scrollTop = listPosition;
    const tile = focusId && el('galleryItems').querySelector(`[data-item="${CSS.escape(focusId)}"]`);
    (tile || el('galleryFilters').querySelector('[aria-pressed="true"]')).focus({ preventScroll: true });
  }

  function zoom(value) {
    stage.classList.toggle('actual-size', value);
    el('zoomArtifact').textContent = value ? 'Fit to View' : 'Actual Size';
    el('zoomArtifact').setAttribute('aria-pressed', String(value));
    stage.scrollTo(0, 0);
  }

  function detail(id, focus = true) {
    const item = items.find(f => f.id === id);
    if (!item) { browse(); return; }
    active = id;
    const token = ++preview, sourceChat = chat;
    const rows = visible(), at = rows.findIndex(f => f.id === id);
    el('galleryBrowse').hidden = true; el('galleryDetail').hidden = false;
    el('galleryCounter').textContent = `${at + 1} of ${rows.length}`;
    el('galleryPrev').disabled = at <= 0; el('galleryNext').disabled = at >= rows.length - 1;
    el('artifactName').textContent = item.name; el('artifactMeta').textContent = metadata(item);
    el('useArtifact').hidden = item.kind !== 'image';
    el('useArtifact').disabled = !!item.unavailable || isBusy() || !!getThread().parentId;
    el('galleryJump').hidden = !item.messageId;
    el('saveArtifact').hidden = !api['gallery-save'];
    el('saveArtifact').disabled = el('revealArtifact').disabled = !!item.unavailable;
    const status = el('artifactStatus'), text = el('artifactText');
    status.hidden = false; status.textContent = item.unavailable || 'Loading preview…';
    image.onload = image.onerror = null;
    image.hidden = text.hidden = true; image.removeAttribute('src'); text.textContent = ''; zoom(false);
    el('zoomArtifact').hidden = true;
    if (!item.unavailable && item.kind === 'image') {
      image.alt = item.description || item.name;
      image.onload = () => {
        if (token !== preview) return;
        status.hidden = true; image.hidden = false; el('zoomArtifact').hidden = false;
      };
      image.onerror = () => { if (token === preview) status.textContent = 'This image could not be previewed.'; };
      image.src = imageSrc(chat, item);
    } else if (!item.unavailable) {
      Promise.resolve(api['gallery-text'](sourceChat, item.id)).then(result => {
        if (preview !== token) return;
        if (result.unsupported) { status.textContent = 'No preview available for this file.'; return; }
        text.textContent = result.text; text.hidden = false;
        status.hidden = !result.truncated && !!result.text;
        status.textContent = result.truncated ? 'Showing the first 48 KB.' : 'This file is empty.';
      }).catch(e => { if (preview === token) status.textContent = e.message; });
    }
    if (focus) el('closeArtifact').focus({ preventScroll: true });
  }

  async function reload(wanted, focus = false) {
    const token = ++load;
    const rows = await api.gallery(chat);
    if (token !== load) return;
    const old = current(), oldIndex = visible().findIndex(item => item.id === active);
    items = rows;
    const available = new Set(rows.filter(f => !f.unavailable).map(f => f.id));
    for (const id of selected) if (!available.has(id)) selected.delete(id);
    el('gallerySubtitle').textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'} · ${getThread().title}`;
    renderList();
    if (wanted) detail(wanted, focus);
    else if (active) {
      if (!current()) detail(visible()[Math.max(0, Math.min(oldIndex, visible().length - 1))]?.id);
      else if (old?.version !== current().version || old?.unavailable !== current().unavailable) detail(active, false);
      else {
        const filtered = visible(), index = filtered.findIndex(f => f.id === active);
        el('galleryCounter').textContent = `${index + 1} of ${filtered.length}`;
        el('galleryPrev').disabled = index <= 0; el('galleryNext').disabled = index >= filtered.length - 1;
      }
    }
  }

  function contentKey(thread) {
    return JSON.stringify([thread.folder, thread.messages.length, thread.messages.at(-1)?.id, thread.title]);
  }
  async function open(id, trigger) {
    const thread = getThread();
    if (!thread) return;
    chat = thread.id; signature = contentKey(thread); opener = trigger; fromList = false;
    active = id; selected.clear(); selecting = false; filter = 'all'; listPosition = 0;
    pane.hidden = false; el('galleryDetail').hidden = true; el('galleryBrowse').hidden = false;
    el('galleryEmpty').textContent = 'Loading gallery…'; el('galleryEmpty').hidden = false;
    el('stopArtifact').hidden = !isBusy();
    layout(); el('closeArtifact').focus();
    try { await reload(id, true); }
    catch (error) {
      if (chat === thread.id) el('galleryEmpty').textContent = 'Could not load this gallery.';
      throw error;
    }
  }
  function step(n) {
    const rows = visible(), next = rows[rows.findIndex(f => f.id === active) + n];
    if (next) {
      const control = document.activeElement;
      detail(next.id, false);
      if (control.disabled || control.hidden) el('galleryCounter').focus();
    }
  }
  async function save(multiple) {
    const ids = multiple ? [...selected] : [active];
    const result = await api['gallery-save'](chat, ids, multiple);
    if (!result?.canceled && result?.saved) toast(result.saved === 1 ? 'File saved.' : `${result.saved} files saved.`, 'success');
  }
  function back() {
    if (expanded) { fullscreen(false); el('fullscreenArtifact').focus(); }
    else if (active && fromList) browse(active);
    else close();
  }
  el('openGallery').onclick = handle(() => pane.hidden ? open(null, el('openGallery')) : close());
  el('closeArtifact').onclick = () => close();
  el('galleryBack').onclick = () => browse(active);
  el('galleryPrev').onclick = () => step(-1); el('galleryNext').onclick = () => step(1);
  el('galleryFilters').onclick = e => {
    const b = e.target.closest('[data-filter]'); if (!b) return;
    filter = b.dataset.filter; renderList(); el('galleryItems').scrollTop = 0;
  };
  el('gallerySelect').onclick = () => { selecting = !selecting; selected.clear(); renderList(); };
  el('galleryItems').onclick = e => {
    const b = e.target.closest('[data-item]'); if (!b) return;
    const id = b.dataset.item;
    if (selecting) {
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      b.setAttribute('aria-pressed', String(selected.has(id))); selectionBar();
    } else { fromList = true; listPosition = el('galleryItems').scrollTop; detail(id); }
  };
  el('saveArtifact').onclick = handle(() => save(false));
  el('gallerySaveSelected').onclick = handle(() => save(true));
  el('revealArtifact').onclick = handle(() => api['gallery-reveal'](chat, active));
  el('fullscreenArtifact').onclick = () => fullscreen(!expanded);
  el('zoomArtifact').onclick = image.ondblclick = () => zoom(!stage.classList.contains('actual-size'));
  el('galleryJump').onclick = () => { const id = current().messageId; close(false); jump(id); };
  el('useArtifact').onclick = handle(async () => {
    const id = chat; await api['use-image'](id, active);
    if (id === chat) { close(false); el('chatInput').focus(); }
  });
  el('stopArtifact').onclick = handle(() => api.stop(chat));

  stage.onpointerdown = e => {
    if (!current() || !e.isPrimary || e.button !== 0 || (image.hidden && e.pointerType !== 'touch')) return;
    pointer = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop, id: e.pointerId };
    stage.setPointerCapture(e.pointerId);
  };
  stage.onpointermove = e => {
    if (pointer?.id === e.pointerId && stage.classList.contains('actual-size')) stage.scrollTo(pointer.left + pointer.x - e.clientX, pointer.top + pointer.y - e.clientY);
  };
  stage.onpointercancel = () => { pointer = null; };
  stage.onpointerup = e => {
    if (pointer?.id !== e.pointerId) return;
    const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y; pointer = null;
    if (!stage.classList.contains('actual-size') && Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
  };
  compact.addEventListener('change', () => { if (chat) { layout(); if (modal()) el('closeArtifact').focus(); } });

  return {
    open, close,
    leftFullscreen() { fullscreen(false, false); },
    update(thread) {
      if (thread.id !== chat) { close(false); return; }
      el('stopArtifact').hidden = !isBusy();
      if (active) el('useArtifact').disabled = !!current()?.unavailable || isBusy() || !!thread.parentId;
      const key = contentKey(thread);
      if (key !== signature) { signature = key; reload().catch(e => toast(e.message, 'error')); }
    },
    key(e) {
      if (!chat || e.defaultPrevented || document.querySelector('dialog[open]')) return false;
      if (e.key === 'Escape') back();
      else if (e.key === 'Tab' && modal()) {
        const controls = [...pane.querySelectorAll('button:not(:disabled), [tabindex="0"]')].filter(b => b.checkVisibility());
        const i = controls.indexOf(document.activeElement);
        controls[(i + (e.shiftKey ? controls.length - 1 : 1)) % controls.length]?.focus();
      } else if (active && pane.contains(document.activeElement) && ['ArrowLeft','ArrowRight'].includes(e.key) && !(document.activeElement === stage && stage.classList.contains('actual-size'))) step(e.key === 'ArrowRight' ? 1 : -1);
      else return false;
      e.preventDefault(); return true;
    }
  };
}
