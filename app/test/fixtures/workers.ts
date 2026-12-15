// Only copied into a disposable development app. The signed packages never include this fixture.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const [command] = process.argv.slice(2);
if (command === '--probe-backend') {
  if (process.env.ABIMG_TEST_FAIL_POST_ONCE === '1') {
    const countFile = path.join(process.env.ABIMG_HOME!, '.test-backend-probe-count');
    const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) + 1 : 1;
    fs.writeFileSync(countFile, String(count));
    if (count === 2) {
      console.error('Fixture post-setup probe failed');
      process.exitCode = 1;
    } else console.log('ABLITERATO_PORTABLE_OK');
  } else console.log('ABLITERATO_PORTABLE_OK');
} else if (command === '--worker') {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { id, messages, compactAt, countOnly } = JSON.parse(line);
    const emit = (event: object) => console.log(JSON.stringify({ id, ...event }));
    try {
      // Deterministic tokenizer stand-in. Include the whole rendered request,
      // including system and tool rows, just as the native worker does.
      const prompt = Math.ceil(messages.reduce((n: number, m: {content: string}) => n + Buffer.byteLength(m.content) + 8, 0) / 3);
      if (countOnly) { emit({ done: true, prompt }); continue; }
      if (compactAt && prompt >= compactAt) { emit({ done: true, compact: true, prompt }); continue; }
      if (prompt > 14848) throw new Error('Conversation exceeds the model context.');
      await answer(messages, text => emit({ text }), () => emit({ phase: 'reading' }));
      emit({ done: true, prompt });
    } catch (error) {
      emit({ error: String(error) });
    }
  }
} else if (command === '--chat') {
  const { messages } = await Bun.stdin.json();
  await answer(messages, text => process.stdout.write(text), () => process.stderr.write('abliterato:reading\n'));
} else if (command === undefined) {
  const request = await Bun.stdin.json();
  if (request.operation === 'apps')
    console.log(JSON.stringify([{ name: 'Fixture editor', bundle: 'fixture.editor', pid: 987654 }]));
  else if (request.operation === 'inspect')
    console.log(JSON.stringify({ revision: 'v1', controls: [{ id: 1, role: 'field', name: 'Caption', value: '', set: true }] }));
  else if (request.operation === 'set' && request.revision === 'v1' && request.id === 1) {
    fs.writeFileSync(path.join(process.env.ABIMG_HOME!, 'control-result'), request.text);
    console.log('{"completed":true}');
  } else throw new Error('Unexpected desktop fixture operation');
} else {
  await import('../../../server/tests/fake-abimg.ts');
}

async function answer(rows: { role: string; content: string }[], write: (text: string) => void, reading: () => void) {
  const messages = rows.map(row => ({ ...row, content: row.content.replace(/^\[Local time: [^\n]*\]\n/, '') }));
  const last = messages.at(-1)!.content;
  function call(name: string, args: Record<string, unknown>) {
    write(`<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`);
  }
  if (messages[0]?.content.startsWith('Write a concise handoff summary')) {
    write(last.includes('decided on cobalt') ? 'The person decided on cobalt.' : 'Earlier requests and replies were summarized.');
  } else if (last === 'Complete the offline form') {
    call('computer_navigate', { path: 'step1.html' });
  } else if (last.startsWith('Result of computer_snapshot: Snapshot ')) {
    const snapshot = last.split('\n')[0]!.split(' ').at(-1);
    if (last.includes('Submitted 1')) call('computer_command', { command: "printf 'Submitted once\\n' > receipt.txt" });
    else if (last.includes('needs the person')) call('computer_request_help', { reason: 'Enter the confirmation code in Computer, then hand it back.' });
    else call('computer_click', { snapshot, ref: 'e1' });
  } else if (/^Result of computer_(navigate|click):/.test(last)) {
    call('computer_snapshot', {});
  } else if (last.startsWith('Result of computer_command:')) {
    call('computer_read_file', { path: 'receipt.txt' });
  } else if (last === 'Record the submission once') {
    call('computer_command', { command: "printf 'submitted\\n' >> submissions.txt; exec sleep 300" });
  } else if (last === 'Help organize my field notes') {
    call('ask_user', { questions: [
      { question: 'How should I group the notes?', options: [
        { label: 'By date', description: 'Read the notes as a timeline.' },
        { label: 'By project', description: 'Each filename already contains a project name.', recommended: true },
      ] },
      { question: 'Which details should I keep?', multiple: true, options: [{ label: 'Dates' }, { label: 'Locations' }] },
    ] });
  } else if (last.includes('How should I group the notes?\nBy project') && last.includes('Dates; Locations; Weather')) {
    write('I’ll group the notes by project and keep dates, locations and weather.');
  } else if (last === 'Recall the decision' && messages.some(row => row.content.startsWith('Summary of the earlier conversation') && row.content.includes('decided on cobalt'))) {
    write('The saved decision was cobalt.');
  } else if (last.startsWith('Use the budget from @') && messages[0]?.content.includes('read_chat_reference(')) {
    call('read_chat_reference', { reference_id: /\[reference_id: ([^\]]+)\]/.exec(last)?.[1], query: 'budget was' });
  } else if (last.startsWith('Result of read_chat_reference:') && last.includes('budget was 340 shells')) {
    write('The referenced budget is 340 shells.');
  } else if (messages[0]?.content.startsWith('Extract the requested end results')) {
    let goals = [{ title: 'Answer the request in chat', proof: 'answer' }];
    if (last.includes('caption')) goals = [{ title: 'Save the revised caption in caption.txt', proof: 'saved_file' }];
    else if (last.includes('welcome note')) goals = [{ title: 'Write a welcome note', proof: 'answer' }, { title: 'Save the note in welcome.txt', proof: 'saved_file' }];
    write(JSON.stringify({ goals }));
  } else if (messages[0]?.content.startsWith('You are the independent goal reviewer')) {
    const { records, goals } = JSON.parse(last) as { records: { id: number; tool?: string; text: string }[]; goals: {title: string}[] };
    if (goals[0]?.title.includes('caption')) {
      const saved = records.find(row => row.tool === 'read_file' && row.text === 'The revised caption.');
      write(JSON.stringify({ goals: [{ status: saved ? 'reached' : 'open', note: 'Checked the saved caption.', evidence: saved?.id }], next: '' }));
      return;
    }
    const note = records.find(row => row.text === 'Welcome to the studio.');
    const file = records.find(row => row.tool === 'read_file' && row.text === note?.text);
    write(JSON.stringify({ goals: [
      { status: 'reached', note: 'The welcome note is ready.', evidence: note?.id },
      { status: file ? 'reached' : 'open', note: file ? 'Checked the note in welcome.txt.' : 'The note still needs to be saved.', evidence: file?.id }
    ], next: 'Save the welcome note and check the file.' }));
  } else if (last === 'Write a welcome note and save it' && messages[0]?.content.includes('propose_plan(')) {
    call('propose_plan', { goal: 'Welcome the studio visitors', goals: ['Write a welcome note', 'Save the note in welcome.txt'], steps: ['Draft a greeting', 'Write and check the file'] });
  } else if (messages[1]?.content.startsWith('Approved revision') && messages[1].content.includes('Welcome the studio visitors')) {
    if (messages[1].content.includes('Current step: 1')) {
      if (last.startsWith('Record the outcome')) call('finish_plan_step', { step: 1, status: 'done', summary: 'Drafted the welcome note.' });
      else write('Welcome to the studio.');
    }
    else if (last === 'Result of read_file: Welcome to the studio.') call('finish_plan_step', { step: 2, status: 'done', summary: 'The note is saved.' });
    else call('write_file', { path: 'welcome.txt', text: 'Welcome to the studio.' });
  } else if (last === 'Write a welcome note and save it') write('Welcome to the studio.');
  else if (messages[1]?.content.startsWith('Work toward these outcomes:')) {
    if (last === 'Result of read_file: Welcome to the studio.') write('The welcome note is saved.');
    else if (last.startsWith('Result of write_file:')) call('read_file', { path: 'welcome.txt' });
    else call('write_file', { path: 'welcome.txt', text: 'Welcome to the studio.' });
  } else if (last === 'Plan a caption') call('propose_plan', { goal: 'Save the caption', goals: ['Save the caption in caption.txt'], steps: ['Write the caption to caption.txt'] });
  else if (last === 'Suggest a project plan') call('suggest_plan_mode', { reason: 'This request has several dependent steps, so a reviewed plan may help.' });
  else if (last.startsWith('The person chose Plan mode for the existing request.')) call('propose_plan', { goal: 'Complete the project request', steps: ['Inspect the project', 'Make the requested changes', 'Verify the result'] });
  else if (messages[1]?.content.startsWith('Approved revision') && messages[1].content.includes('Use the revised caption')) {
    if (last.startsWith('Result of read_file:')) call('finish_plan_step', { step: 1, status: 'done', summary: 'Saved the revised caption.' });
    else call('write_file', { path: 'caption.txt', text: 'The revised caption.' });
  }
  else if (last === 'Draw a lighthouse') call('create_image', { prompt: 'A lighthouse at noon' });
  else if (last === 'Make it nighttime') call('edit_image', { prompt: 'Change the lighthouse to nighttime' });
  else if (last.startsWith('Brighten this picture\nPicture ')) call('edit_image', { prompt: 'Brighten the selected picture', image_ids: null });
  else if (last === 'Delegate file change') call('start_helper', { title: 'Update the note', brief: 'Write greeting to note.txt' });
  else if (last === 'Write greeting to note.txt') call('write_file', { path: 'note.txt', text: 'Hello from a helper.' });
  else if (last === 'Delegate app action') call('start_helper', { title: 'Check the connected app', brief: 'Inspect the caption in the connected app and set it to Helper approved.' });
  else if (last === 'Inspect the caption in the connected app and set it to Helper approved.') call('inspect_app', {});
  else if (last === 'Look up the tide times') call('web_request', { url: 'https://tides.example/today?place=Lisbon' });
  else if (last === 'Compare the tide tables') {
    call('web_request', { url: 'https://tides.example/today?place=Lisbon' });
    write('\n');
    call('web_request', { url: 'https://tides.example/lookup', method: 'POST', body: 'place=Porto' });
  }
  else if (last === 'Check in every week') call('create_routine', { prompt: 'Say hello', cadence: 'weekly' });
  else if (last === 'Save my caption') call('write_file', { path: 'caption.txt', text: 'Light on the rocks.' });
  else if (last === 'Read the controls') call('inspect_app', {});
  else if (last.startsWith('Result of inspect_app:')) call('set_control', { id: 1, text: messages.some((message: { content: string }) => message.content === 'Inspect the caption in the connected app and set it to Helper approved.') ? 'Helper approved' : 'Approved text' });
  else if (last === 'Wait for me') {
    write('Waiting for the signal');
    const home = process.env.ABIMG_HOME!;
    await new Promise<void>((resolve) => {
      const check = () => {
        if (fs.existsSync(path.join(home, 'continue'))) {
          watcher.close();
          resolve();
        }
      };
      const watcher = fs.watch(home, check);
      check();
    });
    write(' · finished');
  } else if (last === 'Stream formatted reply') {
    const home = process.env.ABIMG_HOME!;
    const waitFor = (name: string) => new Promise<void>((resolve) => {
      let watcher: fs.FSWatcher;
      const check = () => {
        if (fs.existsSync(path.join(home, name))) { watcher.close(); resolve(); }
      };
      watcher = fs.watch(home, check);
      check();
    });
    reading();
    await waitFor('context-ready');
    write('<think>Checking the two sample items.');
    await waitFor('reasoning-done');
    write('</think>## Live reply\n\n**First paragraph.**');
    await waitFor('markdown-one');
    write('\n\n- `second`');
    await waitFor('markdown-two');
    write('\n\nFinished.');
  } else if (last === 'Save a recovery note') {
    call('write_file', { path: 'recovery.txt', text: 'Saved once.' });
  } else if (last === 'Find my recovery note') {
    call('read_file', { path: 'note-a.txt' });
  } else if (messages.some(row => row.content === 'Find my recovery note') && last.startsWith('Result of read_file: That step did not work:')) {
    call('read_file', { path: 'note-b.txt' });
  } else if (last.includes('List or search the connected folder')) {
    call('list_files', { path: '.' });
  } else if (last.startsWith('Result of list_files:') && last.includes('recovery.txt')) {
    call('read_file', { path: 'recovery.txt' });
  } else if (last === 'Result of read_file: Saved once.') {
    write('I found the recovery note.');
  } else if (last.startsWith('Result of write_file:') && last.includes('recovery.txt')) {
    const pid = path.join(process.env.ABIMG_HOME!, 'interrupt-worker.pid');
    if (!fs.existsSync(pid)) {
      fs.writeFileSync(pid, String(process.pid));
      write('Unfinished fixture reply');
      await new Promise(() => {}); // The test kills this worker during generation.
    } else write('The recovery note was saved.');
  } else if (last === 'Stop during recovery') {
    const marker = path.join(process.env.ABIMG_HOME!, 'retry-started');
    if (!fs.existsSync(marker)) {
      fs.writeFileSync(marker, '1');
      throw new Error('Fixture generation interrupted');
    }
    write('The replacement worker is replying');
    await new Promise(() => {});
  } else if (last === 'Fail this turn') {
    throw new Error('Fixture worker failed');
  } else if (last.startsWith('Result of')) write('Task completed.');
  else write(`Local reply: ${last}`);
}
