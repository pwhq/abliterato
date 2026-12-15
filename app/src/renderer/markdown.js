// Marked's GFM lexer, vendored from the website's locked version so the desktop can run offline.
// Build only known elements. Message HTML stays literal; image and link destinations never load.
import { lexer } from './vendor/marked.js';
import { toast } from './toast.js';
import { node, toolBlocks, toolCard } from './tool-card.js';

const element = (tag) => document.createElement(tag);
const entity = element('textarea');
function decode(text) {
  return text.replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/gi, (match) => {
    entity.innerHTML = match;
    return entity.value;
  });
}

function children(parent, tokens) {
  for (const token of tokens) parent.append(render(token));
  return parent;
}

function table(token) {
  const scroller = element('div');
  scroller.className = 'markdown-table';
  const grid = scroller.appendChild(element('table'));
  function row(parent, cells, tag) {
    const tr = parent.insertRow();
    for (const cell of cells) {
      const td = tr.appendChild(children(element(tag), cell.tokens));
      if (cell.align) td.style.textAlign = cell.align;
    }
  }
  row(grid.createTHead(), token.header, 'th');
  const body = grid.createTBody();
  for (const cells of token.rows) row(body, cells, 'td');
  return scroller;
}

function reference(token) {
  const address = decode(token.href);
  if (!URL.canParse(address) || !/^https?:\/\//i.test(address)) return token.raw;
  const button = element('button');
  button.type = 'button';
  button.className = 'markdown-link';
  if (token.type === 'link' && token.tokens?.length) children(button, token.tokens);
  else button.textContent = decode(token.text || address);
  button.title = `Copy link: ${address}`;
  button.setAttribute('aria-label', `Copy link: ${button.textContent}, ${address}`);
  button.onclick = async () => {
    try { await navigator.clipboard.writeText(address); toast('Link copied', 'success'); }
    catch { button.replaceWith(document.createTextNode(address)); }
  };
  return button;
}

function render(token) {
  switch (token.type) {
    case 'pendingCall': return node('p', 'Preparing a tool request…', 'tool-pending');
    case 'toolCall': return toolCard(token.call, token.streaming ? 'Preparing' : 'Not run');
    case 'heading': return children(element(`h${token.depth}`), token.tokens);
    case 'paragraph': return children(element('p'), token.tokens);
    case 'blockquote': case 'strong': case 'em': case 'del':
      return children(element(token.type), token.tokens);
    case 'list': {
      const list = element(token.ordered ? 'ol' : 'ul');
      if (token.ordered) list.start = token.start;
      return children(list, token.items);
    }
    case 'list_item': return children(element('li'), token.tokens);
    case 'checkbox': {
      const box = element('input');
      box.type = 'checkbox'; box.disabled = true; box.checked = token.checked;
      return box;
    }
    case 'table': return table(token);
    case 'codespan': case 'code': {
      const code = element('code');
      code.textContent = token.text;
      if (token.type === 'codespan') return code;
      const pre = element('pre');
      pre.append(code);
      return pre;
    }
    case 'hr': case 'br': return element(token.type);
    case 'space': case 'def': return '';
    case 'text': return token.tokens ? children(document.createDocumentFragment(), token.tokens) : decode(token.text);
    case 'escape': return token.text;
    case 'link': case 'image': return reference(token);
    default: return token.raw;
  }
}

// Keep unchanged blocks in the DOM while the last paragraph, list or code fence is still arriving.
const previous = new WeakMap();
export function setMarkdown(container, source, streaming = false, assistant = false) {
  const before = previous.get(container);
  if (before?.source === source) return;
  container.classList.add('markdown');
  const keys = [];
  try {
    const tokens = lexer(source, { gfm: true, breaks: true, extensions: assistant ? toolBlocks(streaming) : undefined });
    if (!streaming) {
      children(container, tokens);
      return;
    }
    for (const token of tokens) {
      if (token.type === 'space' || token.type === 'def') continue;
      const key = JSON.stringify(token), at = keys.length;
      keys.push(key);
      if (key === before?.keys[at]) continue;
      const part = render(token);
      if (container.childNodes[at]) container.childNodes[at].replaceWith(part);
      else container.append(part);
    }
    while (container.childNodes.length > keys.length) container.lastChild.remove();
    previous.set(container, { source, keys });
  } catch {
    container.textContent = source;
    previous.delete(container);
  }
}
