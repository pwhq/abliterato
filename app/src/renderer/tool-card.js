// Presentation only. A call found in model text is never an approval or a tool result.
const tools = {
  ask_user: ['Ask a question', 'message-circle'],
  web_request: ['Web request', 'globe'],
  read_file: ['Read a file', 'files'],
  read_chat_reference: ['Read a referenced chat', 'message-circle'],
  list_files: ['List files', 'folder-open'],
  find_files: ['Find files', 'folder-search'],
  write_file: ['Write a file', 'pencil'],
  copy_file: ['Copy a file', 'copy'],
  move_file: ['Move a file', 'folder-input'],
  trash_file: ['Remove a file', 'trash-2'],
  make_folder: ['Create a folder', 'folder-plus'],
  inspect_app: ['Read app controls', 'eye'],
  press_control: ['Press a control', 'square'],
  set_control: ['Change a field', 'pencil'],
  computer_navigate: ['Open a page', 'eye'],
  computer_snapshot: ['Inspect the page', 'eye'],
  computer_click: ['Click a control', 'square'],
  computer_type: ['Fill a field', 'pencil'],
  computer_key: ['Press a key', 'arrow-right'],
  computer_scroll: ['Scroll the page', 'eye'],
  computer_command: ['Run a command', 'play'],
  computer_read_file: ['Read a computer file', 'files'],
  computer_list_files: ['List computer files', 'folder-open'],
  computer_write_file: ['Save a computer file', 'pencil'],
  computer_request_help: ['Hand over the computer', 'arrow-right'],
  create_image: ['Draw a picture', 'image'],
  edit_image: ['Edit a picture', 'wand-sparkles'],
  create_routine: ['Schedule a routine', 'calendar-clock'],
  schedule_task: ['Schedule a task', 'calendar-clock'],
  stop_routine: ['Stop a routine', 'clock'],
  start_helper: ['Start a helper', 'combine'],
  message_helper: ['Message a helper', 'message-circle'],
  stop_helper: ['Stop a helper', 'square']
};

export function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (className) item.className = className;
  return item;
}

const labels = {
  url: 'Address', method: 'Method', body: 'Request body', path: 'Path', to: 'Destination', prompt: 'Prompt',
  task_id: 'Helper', helper: 'Helper', reference_id: 'Chat reference', offset: 'Offset', title: 'Title', brief: 'Task',
  text: 'Text', query: 'Search', cadence: 'Repeat', first: 'First run', id: 'Control', image_ids: 'Pictures'
};

export function detailFields(entries) {
  const list = node('dl', null, 'tool-fields');
  for (const [label, value] of entries) {
    if (value == null) continue;
    const row = node('div');
    const text = typeof value === 'string' ? value || '(empty)' : JSON.stringify(value, null, 2);
    row.append(node('dt', label), node('dd', text));
    list.append(row);
  }
  return list;
}

export function toolCard(call, status, result) {
  const args = call.arguments || {};
  const [label, icon] = Object.hasOwn(tools, call.name) ? tools[call.name] : [call.name || 'Tool request', 'sliders-horizontal'];
  const detail = node('details', null, 'tool-card');
  const summary = node('summary');
  const title = node('span', label, 'tool-title');
  title.dataset.ico = icon;
  summary.append(title);
  const target = args.url || args.path || args.query || args.cadence || args.title;
  if (typeof target === 'string') summary.append(node('span', target, 'tool-target'));
  summary.append(node('span', status, 'tool-status'));
  detail.append(summary);
  const fields = Object.entries(args).map(([key, value]) => [Object.hasOwn(labels, key) ? labels[key] : key, value]);
  if (fields.length) detail.append(detailFields(fields));
  if (result) {
    const output = node('div', null, 'tool-output');
    output.append(node('h4', status === 'Declined' ? 'Decision' : 'Result'), result);
    detail.append(output);
  }
  if (!fields.length && !result) detail.append(node('p', 'No arguments.', 'tool-empty'));
  return detail;
}

// A Markdown block extension, so quoted examples in code spans and code fences remain ordinary code.
// A partial call gets a quiet placeholder until its complete arguments are known.
export function toolBlocks(streaming) {
  const open = '<tool_call>', close = '</tool_call>';
  return {
    startBlock: [(source) => {
      const start = source.indexOf('\n' + open);
      if (start !== -1 || !streaming) return start;
      const last = source.lastIndexOf('\n<');
      return last !== -1 && open.startsWith(source.slice(last + 1)) ? last : -1;
    }],
    block: [function (source) {
      if (!source.startsWith(open)) {
        if (streaming && open.startsWith(source.trimEnd()) && source.startsWith('<')) return { type: 'pendingCall', raw: source };
        return;
      }
      // End at a closing tag outside a JSON string (a file body may itself contain the literal tag).
      const end = source.search(/<\/tool_call>(?=\s*(?:\n|$))/);
      if (end < 0) return streaming ? { type: 'pendingCall', raw: source } : undefined;
      try {
        const call = JSON.parse(source.slice(open.length, end));
        if (typeof call?.name === 'string' && call.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments)) {
          return { type: 'toolCall', raw: source.slice(0, end + close.length), call, streaming };
        }
      } catch { /* Malformed text isn't a tool call. Keep it readable as Markdown. */ }
    }]
  };
}
