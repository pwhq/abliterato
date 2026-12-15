import { node } from './tool-card.js';
import { setMarkdown } from './markdown.js';

const mentionEnd = ref => ref.start + ref.label.length + 1;

// Lex Markdown once, with each selected range represented by a private marker.
// Restore only those ranges as buttons; identical unselected text stays text.
export function renderMentionMessage(body, message, open) {
  const marker = '\uE000' + crypto.randomUUID() + '\uE001';
  let source = message.text;
  for (let i = message.mentions.length - 1; i >= 0; i--) {
    const ref = message.mentions[i];
    source = source.slice(0, ref.start) + marker + i + marker + source.slice(mentionEnd(ref));
  }
  setMarkdown(body, source);
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT), nodes = [];
  while (walker.nextNode()) if (walker.currentNode.data.includes(marker)) nodes.push(walker.currentNode);
  for (const text of nodes) {
    const parts = text.data.split(marker).map((part, i) => {
      if (i % 2 === 0) return part;
      const ref = message.mentions[Number(part)];
      if (!ref) return part;
      const link = node('button', '@' + ref.label, 'chat-reference');
      link.type = 'button';
      link.dataset.chatId = ref.id;
      link.onclick = () => open(ref.id);
      return link;
    });
    text.replaceWith(...parts);
  }
}

// Keep a selection attached to its original text. Editing inside a mention
// turns it back into plain text, including when two chats have the same name.
function moveMentions(mentions, start, end, delta) {
  const kept = [];
  for (const ref of mentions) {
    if (mentionEnd(ref) <= start) kept.push(ref);
    else if (ref.start >= end) kept.push({ ...ref, start: ref.start + delta });
  }
  return kept;
}

export function composerHints(input, popup, choicesForChat, hasCompact) {
  const choices = popup.querySelector('[role=listbox]'), heading = popup.querySelector('.hint-heading'), empty = popup.querySelector('[role=status]');
  let text = input.value, mentions = [], trigger, options = [], active = 0, dismissed, editRange, composing = false;
  input.setAttribute('aria-controls', choices.id);
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-haspopup', 'listbox');

  function close() {
    popup.hidden = true;
    input.removeAttribute('aria-activedescendant');
    trigger = null;
  }
  function reconcile() {
    const next = input.value;
    if (next !== text || (editRange && editRange.end > editRange.start)) {
      let start = 0, end = text.length, nextEnd = next.length;
      const before = Math.min(editRange?.start ?? end, end, nextEnd);
      while (start < before && text[start] === next[start]) start++;
      const after = Math.max(start, editRange?.end ?? start);
      while (end > after && nextEnd > start && text[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
      mentions = moveMentions(mentions, start, end, next.length - text.length);
      text = next;
    }
    editRange = undefined;
  }
  function atCaret() {
    if (composing || document.activeElement !== input || input.selectionStart !== input.selectionEnd) return;
    const end = input.selectionEnd, before = text.slice(0, end);
    if (hasCompact && /^\s*\/[\w-]*$/.test(before) && !text.slice(end).trim()) {
      const start = before.indexOf('/');
      return { start, end, kind: '/', query: before.slice(start + 1) };
    }
    const match = /(?:^|\s)@([^@/\\\n]*)$/u.exec(before);
    if (match) {
      const start = end - match[1].length - 1;
      if (!mentions.some(ref => start >= ref.start && start < mentionEnd(ref))) return { start, end, kind: '@', query: match[1] };
    }
  }
  function highlight(index, scroll = false) {
    choices.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const row = choices.children[index];
    if (!row) { input.removeAttribute('aria-activedescendant'); return; }
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }
  function update() {
    reconcile();
    const next = atCaret();
    if (!next || dismissed === `${next.start}:${next.end}:${text}`) return close();
    const query = next.query.toLocaleLowerCase();
    const chats = choicesForChat();
    const items = next.kind === '/' ? [{ label: '/compact', detail: 'Summarize earlier messages' }].filter(o => o.label.startsWith('/' + query))
      : chats.filter(c => c.title.toLocaleLowerCase().includes(query)).sort((a, b) => b.referenceTime - a.referenceTime).map(c => ({
        id: c.id, label: c.title, detail: new Date(c.referenceTime).toLocaleDateString()
      }));
    // Slash-prefixed paths and unknown commands remain ordinary text.
    if (next.kind === '/' && !items.length) return close();
    const same = trigger?.start === next.start && trigger?.query === next.query && trigger?.kind === next.kind;
    const prior = same && options[active];
    trigger = next;
    options = items;
    heading.textContent = next.kind === '@' ? 'Reference a chat' : 'Commands';
    const labels = new Set(), duplicates = new Set();
    for (const item of items) { if (labels.has(item.label)) duplicates.add(item.label); labels.add(item.label); }
    choices.replaceChildren(...items.map((item, index) => {
      const row = node('div');
      row.id = `composer-choice-${index}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.dataset.ico = item.id ? 'message-circle' : 'minimize-2';
      row.title = item.label;
      const detail = duplicates.has(item.label) ? `${item.detail} · ${item.id.slice(0, 6)}` : item.detail;
      row.append(node('span', item.label, 'hint-name'), node('small', detail, 'hint-detail'));
      row.onpointermove = () => highlight(index);
      row.onmousedown = e => e.preventDefault(); // keep the textarea's caret and selection
      row.onclick = () => accept(index);
      return row;
    }));
    empty.hidden = !!items.length;
    empty.textContent = items.length ? '' : chats.length ? 'No matching chats.' : 'No other chats to reference yet.';
    popup.hidden = false;
    highlight(Math.max(0, prior ? items.findIndex(o => o.id === prior.id) : 0));
  }
  function accept(index) {
    const item = options[index];
    if (!trigger || !item) return;
    const { start, end } = trigger;
    const insert = (item.id ? '@' : '') + item.label + ' ';
    mentions = moveMentions(mentions, start, end, insert.length - (end - start));
    if (item.id) mentions = [...mentions, { id: item.id, label: item.label, start }].sort((a, b) => a.start - b.start);
    input.setRangeText(insert, start, end, 'end');
    text = input.value;
    close();
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  input.addEventListener('beforeinput', () => { editRange = { start: input.selectionStart, end: input.selectionEnd }; });
  input.addEventListener('input', () => { dismissed = null; update(); });
  input.addEventListener('selectionchange', update);
  input.addEventListener('compositionstart', () => { composing = true; close(); });
  input.addEventListener('compositionend', () => { composing = false; update(); });
  input.addEventListener('focus', update);
  input.addEventListener('blur', close);
  return {
    draft() { reconcile(); return { text, mentions }; },
    restore(value, refs = []) { input.value = text = value; mentions = refs; dismissed = null; close(); },
    refresh() { if (!popup.hidden) update(); },
    key(e) {
      if (!trigger || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
      if (e.key === 'Escape') { dismissed = `${trigger.start}:${trigger.end}:${text}`; close(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (options.length) highlight((active + (e.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length, true);
      }
      else if (options.length && ['Tab', 'Enter'].includes(e.key)) {
        if (e.key === 'Enter' && trigger.kind === '/' && text.trim() === options[active].label) return false;
        accept(active);
      } else return false;
      e.preventDefault(); e.stopPropagation();
      return true;
    }
  };
}
