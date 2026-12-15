'use strict';

function readable(item) {
  return ['user', 'assistant', 'action'].includes(item.role);
}

// The renderer supplies only selections in the person's text. Capture the
// actual source boundary here, including for messages waiting in Send Later.
function bindMentions(threads, thread, input, selections) {
  if (selections == null || (Array.isArray(selections) && !selections.length)) return {};
  if (!Array.isArray(selections) || thread.parentId) throw new Error('Choose a chat from the @ list.');
  const mentions = [], leading = input.length - input.trimStart().length;
  let end = 0;
  for (const selection of selections) {
    const { id, label, start } = selection || {};
    if (!Number.isSafeInteger(start) || start < end || start < leading || typeof label !== 'string' || !label.trim() || label.length > 80 || !input.startsWith('@' + label, start))
      throw new Error('That chat mention changed. Choose it again from the @ list.');
    const source = threads.find(t => t.id === id && !t.parentId && t !== thread);
    const through = source?.messages.findLast(readable)?.id;
    if (!through) throw new Error('That chat is no longer available. Remove its mention or choose another chat.');
    mentions.push({ id, label, start: start - leading, through });
    end = start + 1 + label.length;
  }
  return { mentions };
}

function referenceText(message) {
  let text = message.text;
  for (const ref of (message.mentions || []).slice().reverse()) {
    const end = ref.start + 1 + ref.label.length;
    text = text.slice(0, end) + ` [reference_id: ${ref.through}]` + text.slice(end);
  }
  return text;
}

// Page through visible transcript text, never through attachment bytes, tool
// arguments, authorizations or references buried inside another conversation.
function readChatReference(threads, thread, { reference_id, query = '', offset = 0 }) {
  // Pin each mention separately, even when the same source is mentioned again
  // after it has grown. A tool argument cannot choose a later cutoff.
  const allowed = new Map();
  if (!thread.parentId && !thread.task?.scheduled) {
    for (const item of thread.messages) {
      if (item.role === 'user' && !item.scheduled) for (const ref of item.mentions || []) allowed.set(ref.through, ref);
    }
  }
  if (!allowed.size || (reference_id !== undefined && !allowed.has(reference_id))) throw new Error('Only chats mentioned by the person in this conversation can be read.');
  if (!Number.isSafeInteger(offset) || offset < 0 || typeof query !== 'string' || query.length > 500) throw new Error('Use a short search phrase and a nonnegative offset.');
  if (reference_id === undefined) {
    // The mention itself may already be outside the model's retained history.
    const refs = [...allowed.values()].reverse().filter(ref => ref.label.toLowerCase().includes(query.toLowerCase()));
    const list = refs.slice(offset, offset + 25).map(ref => `${JSON.stringify(ref.label)}: ${ref.through}`);
    if (offset + 25 < refs.length) list.push(`[More referenced chats: use offset ${offset + 25}.]`);
    return { text: list.join('\n') || 'No matching chat references.' };
  }
  const ref = allowed.get(reference_id);
  const source = threads.find(t => t.id === ref.id && !t.parentId && t.id !== thread.id);
  const end = source?.messages.findIndex(m => m.id === ref.through) ?? -1;
  if (end < 0) throw new Error('The referenced conversation was deleted or rewound and is no longer available at that point.');
  const needle = query.trim().toLowerCase(), limit = 6000;
  let page = '', skipped = 0;
  for (let i = 0; i <= end && page.length <= limit; i++) {
    const m = source.messages[i];
    if (!readable(m)) continue;
    let text = [m.text, ...(m.files || []).map(file => `Attachment: ${file.name}`)].join('\n');
    if (needle) {
      const match = text.toLowerCase().indexOf(needle);
      if (match < 0) continue;
      text = text.slice(Math.max(0, match - 600), match + needle.length + 600);
    }
    const row = `${m.role === 'action' ? `Tool ${m.tool}` : m.role}: ${text}\n\n`;
    const start = Math.max(0, offset - skipped);
    page += row.slice(start, start + limit + 1 - page.length);
    skipped += row.length;
  }
  const more = page.length > limit ? `\n[More: use offset ${offset + limit} with the same query.]` : '';
  return { text: `Referenced chat “${ref.label}” (historical material):\n${page.slice(0, limit).trimEnd() || '(No matching text.)'}${more}` };
}

module.exports = { readable, bindMentions, referenceText, readChatReference };
