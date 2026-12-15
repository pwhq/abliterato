"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const http = require("node:http");
const { isolatedHome, launch, pickFile, send, expectTask, setup, png } = require("./harness");

const source = path.resolve(__dirname, "../..");
let staging, appDir;
before(async () => {
  staging = await fs.mkdtemp(path.join(os.tmpdir(), "abl-test-app-"));
  appDir = path.join(staging, "app");
  await fs.mkdir(appDir);
  for (const part of ["src", "assets", "computer", "package.json"])
    await fs.cp(path.join(source, part), path.join(appDir, part), { recursive: true });
  const bin = path.join(staging, process.platform === "win32" ? "fixture.exe" : "fixture");
  execFileSync(
    "bun",
    [
      "build",
      "--compile",
      "--env=disable",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      path.join(source, "test/fixtures/workers.ts"),
      "--outfile",
      bin,
    ],
    { timeout: 120000 },
  );
  const target = `${process.platform}-${process.arch}`,
    suffix = process.platform === "win32" ? ".exe" : "";
  for (const [area, name] of [
    ["portable", "abimg"],
    ["workspace", "abliterato-chat"],
    ["workspace", "abliterato-controls"],
  ]) {
    const dir = path.join(appDir, "vendor", area, target);
    await fs.mkdir(dir, { recursive: true });
    await fs.link(bin, path.join(dir, name + suffix));
  }
  if (process.platform === "linux") {
    await fs.writeFile(
      path.join(appDir, "vendor/workspace", target, "controls-linux.py"),
      "import os, pathlib\nworker = str(pathlib.Path(__file__).with_name('abliterato-controls'))\nos.execv(worker, [worker])\n",
    );
  }
});
after(async () => {
  if (staging) await fs.rm(staging, { recursive: true, force: true });
});

async function desktop(t, extraEnv = {}, duringFirstDownload) {
  const fixture = await isolatedHome();
  const env = { ...fixture.env, ABIMG_BACKEND: "portable", ABIMG_ROOT: staging, ...extraEnv };
  const exe = process.versions.electron ? process.execPath : require("electron");
  let session;
  const close = async () => {
    if (!session) return;
    const { app, errors } = session;
    session = null;
    await app.close();
    assert.deepEqual(errors, []);
  };
  t.after(async () => {
    try {
      await close();
    } finally {
      await fixture.close();
    }
  });
  const open = async () => (session = await launch(exe, env, [appDir]));
  const first = await open();
  // Even an older installation that previously skipped setup must stay here until chat can reply.
  await first.page.evaluate(() => localStorage.setItem("abliterato.setupLater", "1"));
  await first.page.reload();
  await first.page.getByRole("button", { name: "Get Started", exact: true }).click();
  await first.page.keyboard.press("Escape");
  assert.equal(await first.page.locator("#workspace").isVisible(), false);
  assert.equal(await first.page.getByRole("button", { name: "Not Now", exact: true }).count(), 0);
  assert.equal(fixture.hf.hits.length, 0);
  await first.page.locator("#setupStart").click();
  if (duringFirstDownload) await duringFirstDownload(first.page);
  await first.page.locator("#progressDone").click();
  await first.page.locator("#readyGo").click();
  await first.page.locator("#chatInput").fill("Hello");
  await first.page.locator("#sendChat").click();
  await first.page
    .locator("[data-role=assistant]")
    .filter({ hasText: "Local reply: Hello" })
    .waitFor({ timeout: 30000 });
  assert.ok(fixture.hf.hits.some((hit) => hit.url === "/cdn/starter.gguf"));
  assert.equal(await first.page.locator("#laterList > *").count(), 0);
  // Start the journeys below from an empty chat.
  await first.app.evaluate(({ dialog }) => {
    const ask = dialog.showMessageBox;
    dialog.showMessageBox = async () => {
      dialog.showMessageBox = ask;
      return { response: 1, checkboxChecked: false };
    };
  });
  await first.page.locator(".thread-row.current").hover();
  await first.page.getByRole("button", { name: "Options for Hello", exact: true }).click();
  await first.page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await first.page.locator("#chatWelcome").waitFor();
  await first.page.locator("#chatOptions").click();
  await first.page.locator("#imageSetup").click();
  await setup(first.page, fixture);
  const gguf = path.join(fixture.home, "Local fixture.gguf");
  await fs.writeFile(gguf, "GGUFfixture");
  await pickFile(first.app, gguf);
  await first.page.locator("#chatOptions").click();
  await first.page.getByText("Advanced", { exact: true }).click();
  await first.page.locator("#importChat").click();
  await first.page.waitForFunction(
    () => document.querySelector("#chatModel").selectedOptions[0]?.textContent === "Local fixture",
  );
  await first.page.locator("#closeSettings").click();
  return {
    ...first,
    ...fixture,
    crashReopen: async () => {
      const child = session.app.process(), exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      session = null;
      return open();
    },
    reopen: async () => {
      await close();
      return open();
    },
  };
}

test('private computer completes a multi-page form across background work and human handoff; a crash never resubmits',
  { skip: !process.env.ABLITERATO_TEST_COMPUTER && 'Requires the optional local Docker computer image' }, async t => {
    const d = await desktop(t), { page } = d;
    await page.locator('#openComputer').click();
    await page.locator('#startComputer').click();
    await page.locator('#computerScreen').waitFor();
    const id = await page.evaluate(async () => (await window.abimg.workspace.state()).thread.id);
    const dir = path.join(d.home, 'workspace-data', 'computers', id, 'files');
    for (let step = 1; step < 8; step++) await fs.writeFile(path.join(dir, `step${step}.html`),
      `<h1>Step ${step}</h1><a href="step${step + 1}.html">Next</a>`);
    await fs.writeFile(path.join(dir, 'step8.html'), `<label>Confirmation code<input type="password" autofocus></label><script>
      document.querySelector('input').onkeydown = e => { if (e.key === 'Enter' && e.target.value.length === 6) {
        localStorage.count = Number(localStorage.count || 0) + 1; location.href = 'receipt.html'; } };</script>`);
    await fs.writeFile(path.join(dir, 'receipt.html'), '<p></p><script>document.querySelector("p").textContent = "Submitted " + localStorage.count</script>');
    await page.locator('#closeComputer').click();
    await send(page, 'Complete the offline form');
    await expectTask(page, 'review');
    await page.evaluate(() => window.abimg.workspace.background(true));
    const approve = page.getByRole('button', { name: 'Approve This Step', exact: true });
    await approve.click();
    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await expectTask(page, 'review');
    await page.reload();
    for (let step = 1; step < 8; ++step) {
      await page.getByRole('heading', { name: /Computer: click.*Next/ }).waitFor();
      await approve.click();
    }
    await expectTask(page, 'paused');
    await page.locator('#openComputer').click();
    await page.locator('#computerScreen').waitFor();
    assert.equal(await page.locator('#driveComputer').textContent(), 'Hand Back');
    for (const width of [1040, 390]) {
      await page.setViewportSize({ width, height: 820 });
      const frame = await page.locator('#computerScreen').boundingBox();
      assert.ok(frame.width > width * .7 && frame.width <= width);
      assert.ok(Math.abs(frame.width / frame.height - 1.5) < .01);
      if (process.env.ABLITERATO_COMPUTER_SHOTS) await page.screenshot({ path: path.join(process.env.ABLITERATO_COMPUTER_SHOTS, `computer-${width}.png`) });
    }
    await page.locator('#computerScreen').focus();
    await page.keyboard.type('Q87521');
    await page.keyboard.press('Enter');
    await page.locator('#driveComputer').click();
    await page.locator('#closeComputer').click();
    await page.getByRole('heading', { name: 'Run a command in the private computer' }).waitFor();
    await approve.click();
    await expectTask(page, 'done');
    assert.equal(await fs.readFile(path.join(dir, 'receipt.txt'), 'utf8'), 'Submitted once\n');
    const messages = await page.evaluate(async () => (await window.abimg.workspace.state()).thread.messages);
    assert.equal(messages.filter(m => m.tool === 'computer_click').length, 7);
    assert.ok(messages.some(m => m.tool === 'computer_read_file' && m.text === 'Submitted once\n'));
    assert.ok(!JSON.stringify(messages).includes('Q87521'));
    await send(page, 'Record the submission once');
    await expectTask(page, 'review');
    const written = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { watcher.close(); reject(new Error('No submission')); }, 15000);
      const watcher = fsSync.watch(dir, (_, file) => {
        if (file === 'submissions.txt') { clearTimeout(timer); watcher.close(); resolve(); }
      });
    });
    await approve.click();
    await written;
    const reopened = await d.crashReopen();
    await expectTask(reopened.page, 'error');
    assert.match(await reopened.page.locator('#messages').innerText(), /cannot confirm whether it happened/);
    await reopened.page.locator('#openComputer').click();
    await reopened.page.locator('#computerScreen').waitFor();
    assert.equal(await fs.readFile(path.join(dir, 'submissions.txt'), 'utf8'), 'submitted\n');
  });

test('notification sounds preview locally, follow task completion and remember Off', async (t) => {
  const { app, page } = await desktop(t, {}, async first => {
    const offer = first.locator('#notificationOffer');
    await offer.getByRole('button', { name: 'Not Now' }).click();
    await offer.waitFor({ state: 'hidden' });
    assert.equal(await first.evaluate(async () => (await window.abimg.notifications.get()).desktop), false);
  });
  // The test window is intentionally hidden and muted. Model focus independently of native delivery.
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getFocusedWindow = () => BrowserWindow.getAllWindows()[0]; });
  await page.evaluate(() => {
    window.plays = [];
    window.AudioContext = class extends AudioContext {
      constructor() { super(); window.plays.push(this); }
    };
  });
  await page.locator('#chatOptions').click();
  const sound = page.getByRole('combobox', { name: 'General sound', exact: true });
  const preview = page.getByRole('button', { name: 'Preview Sound', exact: true });
  const desktopAlerts = page.locator('#desktopNotifications');
  assert.equal(await desktopAlerts.isChecked(), false);
  await desktopAlerts.check();
  await page.getByRole('button', { name: 'Send Test Notification' }).click();
  await page.getByText('Desktop notifications are unavailable. Check your notification settings.').waitFor();
  assert.equal(await sound.inputValue(), 'Ghost Tiptoe');
  assert.ok(await preview.isEnabled());
  const names = await sound.locator('option').allTextContents();
  assert.equal(new Set(names.slice(1)).size, 6);
  for (const [index, name] of names.slice(1).entries()) {
    await sound.selectOption({ label: name });
    await preview.press('Enter');
    await page.waitForFunction(i => window.plays[i]?.state === 'closed', index);
  }
  await page.locator('#closeSettings').click();
  await send(page, 'Hello again');
  await expectTask(page, 'done');
  await page.waitForFunction(() => window.plays[6]?.state === 'closed');
  assert.equal(await page.evaluate(() => window.plays.length), 7);

  await page.reload();
  await page.locator('#chatOptions').click();
  assert.ok(await desktopAlerts.isChecked());
  assert.equal(await sound.inputValue(), names.at(-1));
  await page.getByText('Sounds by event', { exact: true }).press('Enter');
  assert.deepEqual(await page.locator('#eventSoundRows select').evaluateAll(selects => selects.map(select => select.value)),
    ['Phantom Doorbell', 'Curious Boo', 'Lost Little Ghost', 'Haunted Portrait', 'Ghost Post', 'Fading Footsteps']);
  const question = page.getByRole('combobox', { name: 'Question waiting' });
  const previewQuestion = page.getByRole('button', { name: 'Preview sound: Question waiting' });
  assert.deepEqual(await question.locator('option').allTextContents(), ['Use general sound', 'Curious Boo', 'Attic Echo', 'Spirit Flute', 'Off']);
  await question.selectOption('Spirit Flute');
  await previewQuestion.press('Enter');
  await page.locator('#closeSettings').click();
  await page.evaluate(() => { window.abimg.onEvent(e => { if (e.type === 'notification') window.heard = e.sound; }); });
  await send(page, 'Help organize my field notes');
  await expectTask(page, 'question');
  await page.waitForFunction(() => window.heard === 'Spirit Flute');
  await page.locator('#chatOptions').click();
  await sound.selectOption({ label: 'Off' });
  assert.ok(await preview.isDisabled());
  assert.ok(await previewQuestion.isDisabled());
  await page.reload();
  await page.locator('#chatOptions').click();
  assert.equal(await sound.inputValue(), '');
  assert.ok(await preview.isDisabled());
  await page.getByText('Sounds by event', { exact: true }).press('Enter');
  assert.equal(await question.inputValue(), 'Spirit Flute');
  assert.ok(await previewQuestion.isDisabled());
});

test('recommended questions remain open after relaunch and accept keyboard, multiple and written answers', async t => {
  const d = await desktop(t);
  await send(d.page, 'Help organize my field notes');
  await expectTask(d.page, 'question');
  const task = (await d.page.evaluate(() => window.abimg.workspace.state())).thread.task;
  const desktopForm = d.page.getByRole('form', { name: 'Questions from Abliterato' });
  const first = desktopForm.getByRole('radio').first();
  assert.match(await first.getAttribute('aria-describedby'), /reason$/);
  assert.equal(await desktopForm.locator('input:checked').count(), 0);
  assert.ok(await desktopForm.getByRole('button', {name: 'Submit Answers'}).isDisabled());
  assert.ok(await desktopForm.getByText('Each filename already contains a project name.').isVisible());
  const { page, app } = await d.reopen();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(390, 650));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expectTask(page, 'question');
  const form = page.getByRole('form', { name: 'Questions from Abliterato' });
  const bounds = await form.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.width > 280, JSON.stringify(bounds));
  assert.equal(await form.locator('input:checked').count(), 0);
  const recommended = form.getByRole('radio', {name: /By project.*Recommended/});
  await recommended.focus();
  await page.keyboard.press('Space');
  await form.getByRole('checkbox', {name: 'Dates', exact: true}).check();
  await form.getByRole('checkbox', {name: 'Locations', exact: true}).check();
  await form.getByRole('checkbox', {name: 'Write my own answer'}).check();
  const submit = form.getByRole('button', {name: 'Submit Answers'});
  assert.ok(await submit.isDisabled());
  await form.getByRole('textbox', {name: /Which details/}).fill('Weather');
  await submit.scrollIntoViewIfNeeded();
  assert.ok(await submit.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }));
  await submit.press('Enter');
  await expectTask(page, 'done');
  await page.getByText('I’ll group the notes by project and keep dates, locations and weather.', { exact: true }).waitFor();
  const { thread } = await page.evaluate(() => window.abimg.workspace.state());
  assert.equal(thread.task.id, task.id);
  assert.equal(thread.messages.filter(m => m.questionAnswer === task.question.ticket).length, 1);
  assert.ok(await page.locator(`#message-${task.question.ticket}`).isVisible());
  await send(page, 'Help organize my field notes');
  await expectTask(page, 'question');
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep everything in chronological order');
  await page.locator('#chatInput').press('Enter');
  await expectTask(page, 'done');
  await page.getByText('Local reply: Keep everything in chronological order', { exact: true }).waitFor();
});

test('composer hints select commands and reference an older chat across rename and restart', async (t) => {
  const d = await desktop(t), { page } = d;
  const input = page.locator('#chatInput'), list = page.getByRole('listbox', { name: 'Reference a chat' });
  await send(page, 'The budget was 340 shells');
  await expectTask(page, 'done');
  const source = await page.evaluate(async () => {
    const api = window.abimg.workspace, id = (await api.state()).thread.id;
    await api.rename(id, 'Launch planning');
    return id;
  });
  await send(page, 'Later notes: ' + 'detail '.repeat(1600));
  await expectTask(page, 'done');
  await input.fill('/');
  const command = page.getByRole('option', { name: /\/compact/ });
  await command.waitFor();
  await input.press('Enter');
  assert.equal((await input.inputValue()).trim(), '/compact');
  await input.press('Enter');
  await page.getByText('Chat compacted. Earlier messages are still here.', { exact: true }).waitFor();
  await page.locator('#newChat').click();
  await page.locator('#chatWelcome').waitFor();
  await input.fill('example@host');
  assert.ok(!await list.isVisible());
  await input.fill('/usr/local');
  assert.ok(!await command.isVisible());
  await input.fill('Use the budget from @Launch');
  await list.waitFor();
  await input.press('Escape');
  assert.ok(!await list.isVisible());
  await input.press('Space');
  await page.getByRole('option', { name: /Launch planning/ }).waitFor();
  const composer = await page.locator('#composer').boundingBox(), popover = await page.locator('#composerHints').boundingBox();
  assert.ok(popover.y + popover.height <= composer.y + 1, JSON.stringify({composer, popover}));
  await input.press('Tab');
  assert.equal(await input.inputValue(), 'Use the budget from @Launch planning ');
  await page.evaluate(id => window.abimg.workspace.rename(id, 'Renamed budget'), source);
  await input.press('Enter');
  await page.getByText('The referenced budget is 340 shells.', { exact: true }).waitFor();
  const { page: next, app } = await d.reopen();
  await next.getByRole('button', { name: '@Launch planning', exact: true }).click();
  await next.getByRole('heading', {name: 'Renamed budget', exact: true}).waitFor();
  await next.locator('#newChat').click();
  await next.locator('#chatWelcome').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(390, 650));
  await next.emulateMedia({ reducedMotion: 'reduce' });
  const draft = next.locator('#chatInput');
  await draft.fill('Compare @Ren');
  const choice = next.getByRole('option', { name: /Renamed budget/ });
  await choice.waitFor();
  const small = await next.locator('#composerHints').boundingBox();
  assert.ok(small.y >= 0 && small.x >= 0 && small.x + small.width <= 390, JSON.stringify(small));
  await choice.click();
  await next.keyboard.insertText('with @Ren');
  await draft.press('Tab');
  await draft.evaluate(field => field.setSelectionRange(10, 11));
  await next.keyboard.insertText('X');
  await draft.press('Escape');
  await draft.press('Enter');
  await expectTask(next, 'done');
  const sent = await next.evaluate(() => window.abimg.workspace.state(localStorage.getItem('abliterato.chat')).then(s => s.thread.messages.find(m => m.role === 'user')));
  assert.equal(sent.mentions.length, 1);
  assert.equal(sent.text.indexOf('@Renamed budget'), sent.mentions[0].start);
  assert.equal(sent.mentions[0].id, source);
});

test('Compact Chat and /compact keep a local decision across reopening with automatic summaries off', async (t) => {
  const d = await desktop(t), { page } = d;
  await page.locator('#chatOptions').click();
  const setting = page.getByRole('checkbox', { name: 'Automatically summarize long chats' });
  if (!await setting.isVisible()) await page.locator('summary').filter({ hasText: 'Advanced' }).click();
  assert.ok(await setting.isChecked());
  await setting.uncheck();
  await page.waitForFunction(async () => !(await window.abimg.workspace.state()).autoCompact);
  await page.locator('#closeSettings').click();
  await send(page, 'We decided on cobalt.');
  await expectTask(page, 'done');
  await page.locator('.thread-row.current').hover();
  await page.getByRole('button', { name: 'Options for We decided on cobalt.' }).click();
  await page.keyboard.press('ArrowDown');
  assert.ok(await page.getByRole('menuitem', { name: 'Compact Chat' }).evaluate(b => b === document.activeElement));
  await page.keyboard.press('Enter');
  const marker = page.getByText('Chat compacted. Earlier messages are still here.', { exact: true });
  await marker.waitFor();
  await send(page, 'Keep that decision for later.');
  await expectTask(page, 'done');
  await page.locator('#chatInput').fill('/compact');
  await page.locator('#chatInput').press('Enter');
  await marker.nth(1).waitFor();
  const reopened = (await d.reopen()).page;
  await send(reopened, 'Recall the decision');
  await reopened.getByText('The saved decision was cobalt.', { exact: true }).waitFor();
  assert.equal(await reopened.locator('[data-role=user]').count(), 3);
  assert.ok(await reopened.locator('[data-role=user]').filter({ hasText: 'We decided on cobalt.' }).isVisible());
});

test('a long chat compacts automatically and answers the pending request', async (t) => {
  const { page, app } = await desktop(t);
  await send(page, 'We decided on cobalt.');
  await expectTask(page, 'done');
  // The fixture echoes this message. Together the request and reply take the
  // next prompt past the worker threshold, even with fewer than 32 messages.
  await send(page, 'Background detail: ' + 'λ'.repeat(10000));
  await expectTask(page, 'done');
  await send(page, 'Recall the decision');
  await page.getByText('The saved decision was cobalt.', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-role=user]').count(), 3);
  await page.getByText('Chat compacted. Earlier messages are still here.', { exact: true }).waitFor();

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(390, 650));
  await page.locator('#toggleRail').click();
  await page.getByRole('button', { name: 'Options for We decided on cobalt.' }).focus();
  await page.keyboard.press('Enter');
  const item = page.getByRole('menuitem', { name: 'Compact Chat' });
  await item.waitFor();
  const bounds = await item.boundingBox();
  assert.ok(bounds && bounds.width > 0 && bounds.x >= 0 && bounds.x + bounds.width <= 390, JSON.stringify(bounds));
  await page.keyboard.press('Escape');
  assert.ok(!await item.isVisible());
});

test("one conversation draws, edits and hands a picture back to the composer", async (t) => {
  const d = await desktop(t, { FAKE_ABIMG_LOAD_MS: '500', FAKE_ABIMG_DELAY_MS: '1600' }),
    { page } = d;
  await page.locator('#chatOptions').click();
  assert.equal(await page.locator('#workQuality').inputValue(), 'fast');
  await page.locator('#workQuality').selectOption('draft');
  await page.waitForFunction(async () => (await window.abimg.workspace.state()).thread.quality === 'draft');
  await page.locator('#closeSettings').click();
  await send(page, "Draw a lighthouse");
  const bar = page.getByRole('progressbar', { name: 'Image generation progress' });
  await page.locator('.work-pending progress:indeterminate').waitFor();
  await page.waitForFunction(() => {
    const progress = document.querySelector('.work-pending progress');
    return progress?.max === 4 && progress.value > 0 && progress.value < progress.max;
  });
  const bounds = await bar.evaluate(el => {
    const rect = el.getBoundingClientRect(), frame = el.parentElement;
    return { width: rect.width, frameWidth: frame.clientWidth, height: rect.height, bottomInset: frame.getBoundingClientRect().bottom - rect.bottom };
  });
  assert.equal(bounds.width, bounds.frameWidth);
  assert.equal(bounds.height, 6);
  assert.equal(bounds.bottomInset, 1);
  const progress = await page.evaluate(async () => (await window.abimg.workspace.state()).thread.task.imageProgress);
  assert.equal(progress.total, 4);
  assert.ok(progress.done > 0);
  await expectTask(page, "done");
  assert.equal(await bar.count(), 0);
  await send(page, "Make it nighttime");
  await page.locator('.work-pending progress:indeterminate').waitFor();
  await page.locator('.work-pending progress[value]').waitFor();
  await expectTask(page, "done");
  const pictures = page.locator(".work-image");
  assert.equal(await pictures.count(), 2);
  const { thread } = await page.evaluate(() => window.abimg.workspace.state());
  const [original, edit] = thread.messages.filter((m) => m.files?.length).map((m) => m.files[0].path);
  assert.notEqual(original, edit);
  assert.deepEqual(await fs.readFile(edit), await fs.readFile(png));
  const metadata = JSON.parse(await fs.readFile(path.join(path.dirname(edit), "run.json"), "utf8"));
  const generated = JSON.parse(await fs.readFile(path.join(path.dirname(original), 'run.json'), 'utf8'));
  assert.equal(generated.command[generated.command.indexOf('--size') + 1], '768x768');
  assert.equal(metadata.settings.res, 768);
  assert.equal(metadata.settings.steps, 4);
  assert.deepEqual(metadata.sources, [original]);
  assert.equal(metadata.prompt, "Change the lighthouse to nighttime");
  await pictures.last().click();
  await page.locator("#artifactImage").evaluate((im) => im.decode());
  await page.keyboard.press("Escape");
  assert.ok(await pictures.last().evaluate((b) => b === document.activeElement));
  await pictures.first().click();
  await page.getByRole("button", { name: "Edit This Image", exact: true }).click();
  await page.locator("#draftFiles button").waitFor();
  assert.equal(await page.locator("#chatInput").getAttribute("placeholder"), "What should change in this picture?");
  const next = await d.reopen();
  assert.equal(await next.page.locator(".work-image").count(), 2);
  assert.equal((await next.page.evaluate(() => window.abimg.workspace.state())).thread.id, thread.id);
  const selected = await next.page.evaluate(async () => (await window.abimg.workspace.state()).thread.attachments[0].path);
  await send(next.page, 'Brighten this picture');
  await expectTask(next.page, 'done');
  const messages = await next.page.evaluate(async () => (await window.abimg.workspace.state()).thread.messages);
  const edits = messages.filter(message => message.tool === 'edit_image');
  assert.equal(edits.length, 2);
  const run = JSON.parse(await fs.readFile(path.join(path.dirname(edits[1].files[0].path), 'run.json'), 'utf8'));
  assert.deepEqual(run.sources, [selected]);
  assert.equal(run.prompt, 'Brighten the selected picture');
  const deleteThroughMenu = async response => {
    await next.app.evaluate(({ dialog }, answer) => {
      dialog.showMessageBox = async () => ({ response: answer, checkboxChecked: false });
    }, response);
    await next.page.locator('.thread-row.current').hover();
    await next.page.locator('.thread-row.current .thread-more').click();
    await next.page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  };
  await deleteThroughMenu(0);
  assert.deepEqual(await fs.readFile(original), await fs.readFile(png));
  await deleteThroughMenu(1);
  await next.page.locator('#chatWelcome').waitFor();
  for (const file of [original, edit, edits[1].files[0].path, selected]) {
    await assert.rejects(fs.stat(path.dirname(file)), { code: 'ENOENT' });
  }
});

test('Delete Chat lists newly created connected-folder files before moving them to Trash', async t => {
  const { home, app, page } = await desktop(t);
  const folder = path.join(home, 'Writing'), trash = path.join(home, 'test-trash');
  await fs.mkdir(folder); await fs.mkdir(trash);
  await page.locator('#chatOptions').click();
  await pickFile(app, folder);
  await page.locator('#chooseFolder').click();
  await page.locator('#folderName').filter({ hasText: 'Writing' }).waitFor();
  await page.locator('#closeSettings').click();
  await send(page, 'Save my caption');
  await page.getByRole('button', { name: 'Approve This Step' }).click();
  await expectTask(page, 'done');
  const file = path.join(folder, 'caption.txt');
  await app.evaluate(({ dialog, shell }, { file, trash }) => {
    const destination = process.getBuiltinModule('node:path').join(trash, 'caption.txt');
    shell.trashItem = async selected => {
      if (selected !== file) throw new Error('Unexpected Trash item');
      await process.getBuiltinModule('node:fs/promises').rename(selected, destination);
    };
    dialog.showMessageBox = async options => {
      if (!options.detail.includes(file)) throw new Error('The confirmation did not show the file');
      return { response: 1, checkboxChecked: false };
    };
  }, { file, trash });
  await page.locator('.thread-row.current').hover();
  await page.locator('.thread-row.current .thread-more').click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.locator('#chatWelcome').waitFor();
  assert.equal(await fs.readFile(path.join(trash, 'caption.txt'), 'utf8'), 'Light on the rocks.');
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});

test('chat gallery navigates, goes fullscreen, previews text and exports original files', async t => {
  const d = await desktop(t), { page, app } = d;
  const text = path.join(d.home, 'notes.md');
  await fs.writeFile(text, 'Draft <b>markup</b> · café');
  await pickFile(app, text);
  await page.locator('#chatAttach').click();
  await page.locator('#draftFiles button').waitFor();
  await send(page, 'Keep these notes'); await expectTask(page, 'done');
  await send(page, 'Draw a lighthouse'); await expectTask(page, 'done');
  await page.locator('#openGallery').click();
  await page.locator('.gallery-photo img').evaluate(im => im.decode());
  assert.equal(await page.locator('#galleryItems [data-item]').count(), 2);
  await page.getByRole('button', {name:'Files',exact:true}).click();
  assert.equal(await page.locator('.gallery-photo').count(), 0);
  await page.locator('.gallery-file').click();
  assert.equal(await page.locator('#artifactText').innerText(), 'Draft <b>markup</b> · café');
  await page.locator('#galleryBack').click();
  await page.getByRole('button', {name:'All',exact:true}).click();
  await page.locator('.gallery-photo').click();
  await page.locator('#artifactImage').evaluate(im => im.decode());
  await page.locator('#fullscreenArtifact').click();
  await page.locator('#artifactPane.expanded').waitFor();
  await page.locator('#zoomArtifact').click();
  assert.equal(await page.locator('#zoomArtifact').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('ArrowRight');
  await page.locator('#artifactText').waitFor();
  assert.equal(await page.locator('#galleryCounter').innerText(),'2 of 2');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('#artifactPane').classList.contains('expanded'));
  const saved = path.join(d.home, 'saved.md');
  await app.evaluate(({dialog},filePath)=>{
    const original=dialog.showSaveDialog; dialog.showSaveDialog=async()=>{ dialog.showSaveDialog=original; return {filePath,canceled:false}; };
  },saved);
  await page.locator('#saveArtifact').click();
  await page.getByText('File saved.',{exact:true}).waitFor();
  assert.deepEqual(await fs.readFile(saved),await fs.readFile(text));
  await page.locator('#galleryJump').click();
  assert.equal(await page.locator('#artifactPane').isHidden(),true);
  assert.ok(await page.evaluate(()=>document.activeElement.textContent.includes('Keep these notes')));
  await page.setViewportSize({width:390,height:650});
  await page.locator('#openGallery').click(); await page.locator('.gallery-photo').waitFor();
  assert.equal(await page.locator('#artifactPane').getAttribute('aria-modal'),'true');
  await page.locator('#gallerySelect').click();
  await page.locator('.gallery-photo').click(); await page.locator('.gallery-file').click();
  const directory=path.join(d.home,'export'); await fs.mkdir(directory); await pickFile(app,directory);
  await page.locator('#gallerySaveSelected').click();
  await page.getByText('2 files saved.',{exact:true}).waitFor();
  const names=await fs.readdir(directory);
  assert.equal(names.length,2);
  assert.deepEqual(await fs.readFile(path.join(directory,names.find(n=>n.endsWith('.png')))),await fs.readFile(png));
  assert.deepEqual(await fs.readFile(path.join(directory,'notes.md')),await fs.readFile(text));
  if (process.env.ABLITERATO_GALLERY_SHOTS) {
    await fs.mkdir(process.env.ABLITERATO_GALLERY_SHOTS,{recursive:true});
    await page.locator('#gallerySelect').click();
    await page.screenshot({path:path.join(process.env.ABLITERATO_GALLERY_SHOTS,'narrow.png')});
    await page.setViewportSize({width:1320,height:860});
    await page.screenshot({path:path.join(process.env.ABLITERATO_GALLERY_SHOTS,'desktop.png')});
  }
  await page.keyboard.press('Escape');
  const reopened=await d.reopen(); await reopened.page.locator('#openGallery').click();
  await reopened.page.locator('.gallery-file').waitFor();
  assert.equal(await reopened.page.locator('#galleryItems [data-item]').count(),2);
});

test("composer arrows recall sent messages in this chat and return to the unsent draft", async (t) => {
  const { page } = await desktop(t);
  const input = page.locator('#chatInput');
  const first = 'First request', second = 'Second request\non two lines', draft = 'My unsent draft';
  await send(page, first);
  await expectTask(page, 'done');
  await input.fill(second);
  await input.press('Enter');
  await page.locator('#messages [data-role=user]').nth(1).waitFor();
  await expectTask(page, 'done');
  const arrow = async (key, text) => {
    await input.press(key);
    assert.equal(await input.inputValue(), text);
  };

  await input.fill('Line one\nLine two');
  await arrow('ArrowUp', 'Line one\nLine two');
  assert.ok(await input.evaluate(field => field.selectionStart <= 'Line one'.length));
  await input.fill(draft);
  await input.evaluate(field => field.setSelectionRange(3, 3));
  await arrow('ArrowUp', second);
  await arrow('ArrowUp', first);
  await arrow('ArrowUp', first);
  await input.press('End');
  await input.press('!');
  await arrow('ArrowDown', second);
  await arrow('ArrowUp', first + '!');

  await page.locator('#newChat').click();
  await page.locator('#chatWelcome').waitFor();
  await arrow('ArrowUp', '');
  await page.locator('.thread-open').filter({ hasText: first }).click();
  await page.waitForFunction(text => document.querySelector('#chatInput').value === text, first + '!');
  await page.setViewportSize({ width: 390, height: 844 });
  await arrow('ArrowDown', second);
  await arrow('ArrowDown', draft);
  assert.equal(await input.evaluate(field => field.selectionStart), 3);
  assert.equal(await page.locator('#messages [data-role=user]').count(), 2);

  await arrow('Shift+ArrowUp', draft);
  await input.evaluate(field => field.setSelectionRange(0, 0));

  await arrow('ArrowUp', second);
  await input.fill('A new request');
  await input.press('Enter');
  await page.locator('#messages [data-role=user]').filter({ hasText: 'A new request' }).waitFor();
  await expectTask(page, 'done');
  await arrow('ArrowUp', 'A new request');
  await arrow('ArrowUp', second);
  await arrow('ArrowUp', first);
});

test("pasting a clipboard image attaches it to the draft and an immediate send includes it", async (t) => {
  const { page } = await desktop(t);
  const bytes = await fs.readFile(png);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Look at this picture");
  const paste = (sendImmediately) => input.evaluate((field, { image, sendImmediately }) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(image)], "image.png", { type: "image/png" }));
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    if (sendImmediately) field.form.requestSubmit();
    return event.defaultPrevented;
  }, { image: [...bytes], sendImmediately });
  assert.equal(await paste(false), true);
  const chip = page.getByRole("button", { name: "Remove Pasted image.png" });
  await chip.waitFor();
  assert.equal(await input.inputValue(), "Look at this picture");
  await chip.click();
  await chip.waitFor({ state: "hidden" });
  assert.equal(await paste(true), true);
  await expectTask(page, "done");
  const { thread } = await page.evaluate(() => window.abimg.workspace.state());
  const message = thread.messages.findLast((m) => m.role === "user");
  assert.equal(message.text, "Look at this picture");
  assert.equal(message.files.length, 1);
  assert.equal(message.files[0].kind, "image");
  assert.deepEqual(await fs.readFile(message.files[0].path), bytes);
  assert.equal(await input.evaluate((field) => {
    const data = new DataTransfer();
    data.setData("text/plain", "normal text");
    return field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }), true);
});

test("a complete picture download can be submitted again after setup fails", async (t) => {
  const fixture = await isolatedHome();
  let session;
  t.after(async () => {
    try {
      if (session) {
        await session.app.close();
        assert.deepEqual(session.errors, []);
      }
    } finally {
      await fixture.close();
    }
  });
  const exe = process.versions.electron ? process.execPath : require("electron");
  session = await launch(
    exe,
    { ...fixture.env, ABIMG_BACKEND: "portable", ABIMG_ROOT: staging, ABIMG_TEST_FAIL_POST_ONCE: "1" },
    [appDir],
  );
  const { page } = session;
  await page.locator("#setupBegin").click();
  await page.locator("#setupStart").click();
  await page.waitForFunction(async () => (await window.abimg.onboarding.status()).chatReady, null, { timeout: 90000 });
  await page.locator("#offerYes").click();
  await page.locator("#progressProblem").filter({ hasText: "Pictures could not finish" }).waitFor({ timeout: 90000 });
  assert.equal(await page.locator("#offerRows .offer-size").textContent(), "100%");
  await page.locator("#offerNo").click();
  const confirm = page.locator("#offerYes");
  assert.equal(await confirm.isDisabled(), false);
  assert.equal((await confirm.innerText()).trim(), "Finish Setup in Background");
  await confirm.click();
  await page.waitForFunction(async () => (await window.abimg.setupStatus()).ready, null, { timeout: 180000 });
  await page.locator("#progressProblem").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#progressProblem").isVisible(), false);
});

async function checkApprovalButtons(page, all, once, width) {
  await page.waitForFunction(expected => innerWidth === expected, width);
  // Read both buttons in the same layout frame after resizing the Electron window.
  const [left, right] = await all.or(once).evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()));
  assert.ok(left.width > 0 && right.width > 0 && left.y === right.y && left.right <= right.x && right.right <= width,
    JSON.stringify({ width, left, right }));
}

test("the file approval shown in chat controls the exact write, denial and restart", async (t) => {
  const d = await desktop(t),
    { app, page } = d;
  const dir = path.join(d.home, "My notes");
  await fs.mkdir(dir);
  const file = path.join(dir, "caption.txt");
  await fs.writeFile(file, "Original text");
  await pickFile(app, dir);
  await page.locator("#chatOptions").click();
  await page.locator("#chooseFolder").click();
  await page.locator("#folderName").filter({ hasText: "My notes" }).waitFor();
  await page.locator("#closeSettings").click();
  const propose = async () => {
    await send(page, "Save my caption");
    await expectTask(page, "review");
  };
  await propose();
  await page.locator("#taskCard .mascot[data-state=waiting]").waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve All', exact: true }).count(), 0);
  assert.deepEqual(await page.locator(".review-copy").allTextContents(), ["Original text", "Light on the rocks."]);
  await page.getByRole("button", { name: "Decline", exact: true }).click();
  await expectTask(page, "stopped");
  assert.equal(await fs.readFile(file, "utf8"), "Original text");
  await propose();
  await fs.writeFile(file, "Edited outside the chat");
  assert.equal(await page.getByRole('button', { name: 'Approve All', exact: true }).count(), 0);
  await page.getByRole("button", { name: "Approve This Step", exact: true }).click();
  await expectTask(page, "done");
  assert.match(
    (await page.evaluate(() => window.abimg.workspace.state())).thread.messages.map((m) => m.text).join("\n"),
    /file changed since review/i,
  );
  assert.equal(await fs.readFile(file, "utf8"), "Edited outside the chat");
  await propose();
  await page.getByRole("button", { name: "Approve This Step", exact: true }).click();
  await expectTask(page, "done");
  assert.equal(await fs.readFile(file, "utf8"), "Light on the rocks.");
  await page.locator("#messages summary").filter({ hasText: "Approved · finished" }).click();
  assert.match(await page.locator("#messages details[open]").innerText(), /caption\.txt/);
  const userMessages = page.locator("#messages [data-role=user]"), lastCaption = await userMessages.count() - 1;
  await send(page, 'Wait for me');
  await page.locator('#partialReply').filter({ hasText: 'Waiting for the signal' }).waitFor();
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (options) => {
      const first = !globalThis.__undoDialog;
      globalThis.__undoDialog = options;
      return { response: first ? 0 : 1 };
    };
  });
  await userMessages.nth(lastCaption).locator(".message-more").click();
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expectTask(page, 'working');
  assert.equal(await fs.readFile(file, 'utf8'), 'Light on the rocks.');
  await userMessages.nth(lastCaption).locator('.message-more').click();
  await page.getByRole('menuitem', { name: 'Undo', exact: true }).click();
  await page.waitForFunction((count) => document.querySelectorAll('#messages [data-role="user"]').length === count, lastCaption);
  await page.waitForFunction(() => document.querySelector("#chatInput").value === "Save my caption");
  assert.equal(await fs.readFile(file, "utf8"), "Edited outside the chat");
  const undoDialog = await app.evaluate(() => globalThis.__undoDialog);
  assert.equal(undoDialog.message, 'Undo back to this message?');
  assert.deepEqual(undoDialog.buttons, ['Cancel', 'Undo']);
  assert.match(undoDialog.detail, /stops work in this chat/i);
  assert.match(undoDialog.detail, /3 messages after it and returns its text and attachments/i);
  assert.equal((await page.evaluate(() => window.abimg.workspace.state())).thread.task, null);
  await propose();
  const next = await d.reopen();
  await expectTask(next.page, "review");
  const once = next.page.getByRole('button', { name: 'Approve This Step', exact: true });
  const all = next.page.getByRole('button', { name: 'Approve All', exact: true });
  assert.equal(await all.getAttribute('data-ico'), 'check-check');
  for (const width of [1024, 390]) {
    await next.page.setViewportSize({ width, height: 740 });
    await checkApprovalButtons(next.page, all, once, width);
    if (process.env.ABLITERATO_APPROVAL_SHOTS) await next.page.screenshot({ path: path.join(process.env.ABLITERATO_APPROVAL_SHOTS, `approve-all-${width}.png`) });
  }
  await all.press('Enter');
  await expectTask(next.page, 'done');
  await fs.writeFile(file, 'Another draft');
  await send(next.page, 'Save my caption');
  await expectTask(next.page, 'done');
  assert.equal(await fs.readFile(file, 'utf8'), 'Light on the rocks.');
  await next.page.locator('#messages .tool-status').filter({ hasText: 'Ran without asking' }).waitFor();
});

test("user messages and local replies keep rich Markdown across restart without loading embedded content", async (t) => {
  const d = await desktop(t),
    { page } = d;
  const source = [
    "# Notes",
    "",
    "- **First**",
    "- `second`",
    "",
    "| A | B |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "```html",
    "<example>",
    "```",
    "",
    '<img src="https://example.com/image">',
    "",
    "[Link](https://example.com/image) ![Remote image](https://example.com/image)",
  ].join("\n");
  await page.locator("#chatInput").fill(source);
  await page.locator("#sendChat").click();
  await expectTask(page, "done");
  async function check(view) {
    for (const role of ["user", "assistant"]) {
      const body = view.locator(`[data-role=${role}] .markdown`);
      assert.equal(await body.locator("li strong").innerText(), "First");
      assert.equal(await body.locator("tbody td").last().innerText(), "2");
      assert.equal(await body.locator("pre code").innerText(), "<example>");
      assert.equal(await body.locator("img").count(), 0);
      assert.equal(await body.locator("a").count(), 0);
      assert.equal(await body.locator("button.markdown-link").count(), 2);
    }
  }
  await check(page);
  await check((await d.reopen()).page);
});

test("streamed replies format Markdown as they arrive and preserve unchanged blocks", async (t) => {
  const d = await desktop(t),
    { page } = d;
  await send(page, "Stream formatted reply");
  const thoughts = page.locator('#taskCard .reply-thoughts');
  await thoughts.locator('p').filter({ hasText: 'Reading the conversation.' }).waitFor({ state: 'attached' });
  assert.equal(await thoughts.locator('summary').textContent(), 'Details');
  await fs.writeFile(path.join(d.home, 'context-ready'), '');
  await thoughts.locator('p').filter({ hasText: 'Checking the two sample items.' }).waitFor({ state: 'attached' });
  assert.equal(await thoughts.evaluate((el) => el.open), false);
  assert.equal(await page.locator('#partialReply').textContent(), '');
  const header = page.locator('#taskCard .work-turn header');
  await header.locator('.mascot[data-state="thinking"]').waitFor();
  const [row, character, label, dots, summary] = await header.evaluate(el =>
    [el.parentElement, el.querySelector('.mascot-svg'), el.querySelector('h3'), el.querySelector('.typing-dots'),
      el.parentElement.querySelector('summary')].map(item => item.getBoundingClientRect().toJSON())
  );
  assert.equal(character.left, row.left);
  assert.equal(summary.right, row.right);
  assert.ok(summary.left > dots.right);
  for (const item of [label, dots, summary]) {
    assert.ok(Math.abs(item.top + item.height / 2 - (character.top + character.height / 2)) <= 1);
  }
  await thoughts.locator('summary').press('Enter');
  await thoughts.locator('p').waitFor();
  const body = await thoughts.locator('p').boundingBox();
  assert.equal(body.x, row.left);
  assert.equal(body.width, row.width);
  await fs.writeFile(path.join(d.home, 'reasoning-done'), '');
  await page
    .waitForFunction(() => document.querySelector("#partialReply")?.textContent.includes("First paragraph."), null, {
      timeout: 15000,
    })
    .catch(async (cause) => {
      const observed = await page.evaluate(() => ({
        task: document.querySelector("#taskCard")?.innerText,
        partial: document.querySelector("#partialReply")?.innerHTML,
        messages: document.querySelector("#messages")?.innerText,
      }));
      throw new Error(`The helper did not stream formatted text: ${JSON.stringify(observed)}`, { cause });
    });
  const live = page.locator("#partialReply"),
    paragraph = live.locator("p").last();
  const original = await paragraph.elementHandle();
  assert.equal(await thoughts.evaluate((el) => el.open), true);
  assert.doesNotMatch(await live.textContent(), /Checking|<think>/);
  await fs.writeFile(path.join(d.home, "markdown-one"), "");
  await live.locator("li code").filter({ hasText: "second" }).waitFor();
  assert.equal(await paragraph.evaluate((element, initial) => element === initial, original), true);
  await fs.writeFile(path.join(d.home, "markdown-two"), "");
  await expectTask(page, "done");
  assert.equal(await page.locator("[data-role=assistant] .markdown li code").innerText(), "second");
  const reopened = (await d.reopen()).page;
  const saved = reopened.locator('[data-role=assistant] .reply-thoughts');
  await saved.locator('summary').waitFor();
  assert.equal(await saved.evaluate((el) => el.open), false);
  await saved.locator('summary').click();
  assert.equal(await saved.locator('p').innerText(), 'Checking the two sample items.');
});

test("helpers yield to the person, inherit the chosen folder, and bring approvals and results to the main chat", async (t) => {
  const d = await desktop(t),
    { app, page } = d,
    rootId = await page.evaluate(async () => {
      const state = await window.abimg.workspace.state();
      return state.thread.parentId || state.thread.id;
    });
  await page.locator("#chatOptions").click();
  await pickFile(app, d.home);
  await page.locator("#chooseFolder").click();
  await page.locator("#folderName").filter({ hasText: "abl-e2e-" }).waitFor();
  await page.locator("#closeSettings").click();
  const target = path.join(d.home, "note.txt");
  await assert.rejects(fs.stat(target), { code: "ENOENT" });
  const previous = await page.locator("[data-role=assistant]").count();
  await send(page, "Delegate file change");
  await expectTask(page, "done");
  await page.locator('.helper-card[data-state="review"]').waitFor();
  assert.equal(
    await page
      .locator(".helper-card")
      .innerText()
      .then((text) => /Update the note/.test(text)),
    true,
  );
  await assert.rejects(fs.stat(target), { code: "ENOENT" });
  await page.locator(".helper-card button").filter({ hasText: "Open" }).click();
  await page.getByRole("heading", { name: "Needs your approval in the main chat" }).waitFor();
  assert.equal(await page.locator("#composer").isHidden(), true);
  assert.equal(await page.getByRole("button", { name: "Approve This Step" }).count(), 0);
  await page.locator("#backToParent").click();
  await page.locator(".helper-card button").filter({ hasText: "Approve This Step" }).click();
  await page.waitForFunction(
    async ({ count, rootId }) => {
      const state = await window.abimg.workspace.state(rootId);
      return (
        state.helpers[0]?.status === "done" &&
        state.thread.messages.filter((m) => m.role === "assistant").length > count
      );
    },
    { count: previous, rootId },
  );
  assert.equal(await fs.readFile(target, "utf8"), "Hello from a helper.");
  await page.locator('.helper-card[data-state="done"]').waitFor();
  assert.match(await page.locator(".helper-card").innerText(), /Task completed/);
  if (process.env.ABLITERATO_HELPER_SHOTS) {
    await fs.mkdir(process.env.ABLITERATO_HELPER_SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.ABLITERATO_HELPER_SHOTS, "helpers-desktop.png") });
    await page.setViewportSize({ width: 390, height: 520 });
    await page.screenshot({ path: path.join(process.env.ABLITERATO_HELPER_SHOTS, "helpers-phone.png") });
  }

  await page.locator("#chatOptions").click();
  await page.locator("#listApps").click();
  await page.getByLabel("Running app", { exact: true }).selectOption({ label: "Fixture editor" });
  await page.locator("#appName").filter({ hasText: "Fixture editor" }).waitFor();
  await page.locator("#closeSettings").click();
  await send(page, "Delegate app action");
  const appHelper = page.locator(".helper-card").filter({ hasText: "Check the connected app" });
  await appHelper.locator(".helper-review").waitFor();
  assert.match(await appHelper.innerText(), /Set text in Caption in Fixture editor/);
  const controlResult = path.join(d.home, "control-result");
  await assert.rejects(fs.stat(controlResult), { code: "ENOENT" });
  await appHelper.getByRole("button", { name: "Approve This Step" }).click();
  await new Promise((resolve, reject) => {
    const watcher = fsSync.watch(d.home, () => check()),
      timer = setTimeout(() => {
        watcher.close();
        reject(new Error("The approved app action did not write its result."));
      }, 15000);
    const check = () =>
      fs.stat(controlResult).then(
        () => {
          clearTimeout(timer);
          watcher.close();
          resolve();
        },
        () => {},
      );
    check();
  });
  await page.locator('.helper-card[data-state="done"]').filter({ hasText: "Check the connected app" }).waitFor();
  assert.equal(await fs.readFile(controlResult, "utf8"), "Helper approved");
});

test("tool syntax in an assistant reply is a read-only disclosure, including after reopening the chat", async (t) => {
  const d = await desktop(t);
  const address = "https://example.test/";
  const call = `<tool_call>{"name":"web_request","arguments":{"url":"${address}"}}\n</tool_call>`;
  // The fixture echoes the user's message as prose, so this call was printed but never run.
  await d.page.locator("#chatInput").fill(`Example:\n${call}\n\nAs code:\n\`\`\`xml\n${call}\n\`\`\``);
  await d.page.locator("#sendChat").click();
  await expectTask(d.page, "done");
  async function check(view) {
    const reply = view.locator("#messages [data-role=assistant]").last();
    const card = reply.locator("details.tool-card");
    assert.match(await card.locator("summary").innerText(), /Web request/);
    assert.match(await card.locator("summary").innerText(), /Not run/);
    await card.locator("summary").press("Space");
    assert.equal(await card.locator("dd").innerText(), address);
    assert.equal(await reply.locator("pre code").innerText(), call);
    assert.equal(await view.locator("[data-role=user] .tool-card, #taskCard .work-review").count(), 0);
  }
  await check(d.page);
  await check((await d.reopen()).page);
});

test("background work survives window close; Stop cancels a running worker and chat recovers", async (t) => {
  const d = await desktop(t),
    { app, page } = d;
  await page.locator("#chatOptions").click();
  await page.locator("#workBackground").check();
  await page.locator("#closeSettings").click();
  await send(page, "Wait for me");
  await page.locator("#partialReply").filter({ hasText: "Waiting for the signal" }).waitFor();
  await page.locator("#taskCard .mascot[data-state=talking]").waitFor();
  const controls = page.getByRole("group", { name: "Task controls" });
  const pause = controls.getByRole("button", { name: "Pause", exact: true });
  const stop = controls.getByRole("button", { name: "Stop", exact: true });
  assert.equal(await page.locator("#sendChat").isVisible(), false);
  assert.equal(await page.locator("#sendLater").isVisible(), false);
  const [left, right] = await controls.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().toJSON()),
  );
  assert.equal(left.right, right.left);
  assert.equal(left.top, right.top);
  await pause.hover();
  await page.getByRole("tooltip").filter({ hasText: "Pause after the current step" }).waitFor();
  await stop.focus();
  await page.getByRole("tooltip").filter({ hasText: "Stop this task" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("tooltip").waitFor({ state: "hidden" });
  await page.locator("#chatInput").fill("Follow-up");
  assert.equal(await page.locator("#sendChat").isVisible(), true);
  assert.equal(await page.locator("#sendLater").isVisible(), true);
  await page.locator("#chatInput").fill("");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible())), [
    false,
  ]);
  await fs.writeFile(path.join(d.home, "continue"), "");
  await expectTask(page, "done");
  assert.match(await page.locator("#messages").innerText(), /Waiting for the signal · finished/);
  await page.locator("[data-role=assistant] .mascot[data-state=happy]").waitFor();
  await fs.unlink(path.join(d.home, "continue"));
  await send(page, "Wait for me");
  await page.locator("#partialReply").filter({ hasText: "Waiting for the signal" }).waitFor();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expectTask(page, "stopped");
  const requests = page.locator('#messages [data-role="user"]').filter({ hasText: "Wait for me" });
  const previous = await requests.count();
  await page.getByRole("button", { name: "Use Last Request" }).click();
  await page.locator("#partialReply").filter({ hasText: "Waiting for the signal" }).waitFor();
  assert.equal(await requests.count(), previous + 1);
  assert.equal(await page.locator("#chatInput").inputValue(), "");
  await fs.writeFile(path.join(d.home, "continue"), "");
  await expectTask(page, "done");
  await send(page, "Fail this turn");
  await expectTask(page, "paused");
  await page.getByRole('button', { name: 'Resume', exact: true }).waitFor();
  assert.match(await page.locator("#taskCard").innerText(), /Fixture worker failed/);
  await send(page, "Hello again");
  await expectTask(page, "done");
  assert.match(await page.locator("#messages").innerText(), /Local reply: Hello again/);
});

test('killing the worker mid-reply keeps the approved write and recovers in the same chat', async t => {
  const d = await desktop(t), { page } = d;
  const dir = path.join(d.home, 'Recovery notes');
  await fs.mkdir(dir);
  await pickFile(d.app, dir);
  await page.locator('#chatOptions').click();
  await page.locator('#chooseFolder').click();
  await page.locator('#folderName').filter({ hasText: 'Recovery notes' }).waitFor();
  await page.locator('#closeSettings').click();
  await send(page, 'Save a recovery note');
  await expectTask(page, 'review');
  const thread = page => page.evaluate(async () => (await window.abimg.workspace.state()).thread);
  const started = await thread(page);
  await page.getByRole('button', { name: 'Approve This Step', exact: true }).click();
  await page.locator('#partialReply').filter({ hasText: 'Unfinished fixture reply' }).waitFor();
  const file = path.join(dir, 'recovery.txt'), written = await fs.stat(file);
  process.kill(Number(await fs.readFile(path.join(d.home, 'interrupt-worker.pid'), 'utf8')), 'SIGKILL');
  await expectTask(page, 'done');
  const reopened = (await d.reopen()).page;
  await expectTask(reopened, 'done');
  const result = await thread(reopened);
  assert.equal(result.id, started.id);
  assert.equal(result.task.id, started.task.id);
  assert.deepEqual(result.messages.filter(m => m.tool === 'write_file').map(m => m.decision), ['approved']);
  assert.deepEqual(result.messages.filter(m => m.role === 'assistant').map(m => m.text), ['The recovery note was saved.']);
  assert.equal((await fs.stat(file)).ino, written.ino);
  assert.equal(await fs.readFile(file, 'utf8'), 'Saved once.');

  await send(reopened, 'Find my recovery note');
  await expectTask(reopened, 'done');
  const found = await thread(reopened);
  assert.equal(found.messages.at(-1).text, 'I found the recovery note.');
  assert.deepEqual(found.messages.filter(m => m.goalFailed).map(m => m.call.arguments.path), ['note-a.txt', 'note-b.txt']);
  assert.equal(await reopened.locator('#messages .tool-status').filter({hasText: 'Did not finish'}).count(), 2);

  await send(reopened, 'Stop during recovery');
  await reopened.locator('#partialReply').filter({ hasText: 'The replacement worker is replying' }).waitFor();
  await reopened.getByRole('button', { name: 'Stop', exact: true }).click();
  await expectTask(reopened, 'stopped');
  await send(reopened, 'Hello after stopping');
  await expectTask(reopened, 'done');
  assert.equal((await thread(reopened)).messages.at(-1).text, 'Local reply: Hello after stopping');
});

test("app actions need a connected app and approval; grants expire on relaunch", async (t) => {
  const d = await desktop(t),
    { page } = d;
  await send(page, "Read the controls");
  await expectTask(page, "done");
  assert.match(
    (await page.evaluate(() => window.abimg.workspace.state())).thread.messages.map((m) => m.text).join("\n"),
    /No app is connected to this chat/,
  );
  await page.locator("#chatOptions").click();
  await page.locator("#listApps").click();
  await page.getByLabel("Running app", { exact: true }).selectOption({ label: "Fixture editor" });
  await page.locator("#appName").filter({ hasText: "Fixture editor" }).waitFor();
  await page.locator("#closeSettings").click();
  await send(page, "Read the controls");
  await expectTask(page, "review");
  assert.match(await page.locator("#taskCard").innerText(), /Set text in Caption in Fixture editor/);
  const file = path.join(d.home, "control-result");
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
  await page.getByRole("button", { name: "Approve This Step", exact: true }).click();
  await expectTask(page, "done");
  assert.equal(await fs.readFile(file, "utf8"), "Approved text");
  const next = await d.reopen();
  await next.page.locator("#chatOptions").click();
  assert.equal(await next.page.locator("#appName").innerText(), "No app connected.");
});

test("going online is one request the person sees and decides; declining sends nothing", async (t) => {
  const d = await desktop(t),
    { page } = d;
  await send(page, "Look up the tide times");
  await expectTask(page, "review");
  const approval = page.getByRole("region", { name: "Allow this web request?" });
  assert.deepEqual(await approval.locator("dd").allTextContents(), ["GET", "https://tides.example/today?place=Lisbon"]);
  await approval.getByRole("button", { name: "Decline", exact: true }).press("Enter");
  await expectTask(page, "stopped");
  const declined = page.locator("#messages summary").filter({ hasText: "Declined" });
  await declined.press("Enter");
  assert.equal(
    await page.locator("#messages details[open] dd").innerText(),
    "https://tides.example/today?place=Lisbon",
  );
  const { thread } = await page.evaluate(() => window.abimg.workspace.state());
  assert.equal(thread.messages.at(-1).text, "Change declined.");
  assert.equal(
    thread.messages.some((m) => m.tool === "web_request"),
    false,
  );
  // The VPN option is a plain switch that reports what it finds.
  await page.locator("#chatOptions").click();
  await page.locator("#vpnOnly").check();
  await page
    .locator("#vpnStatus")
    .filter({ hasText: /VPN is connected/ })
    .waitFor();
  assert.equal((await page.evaluate(() => window.abimg.network())).vpnOnly, true);
});

test(
  "a source edit during grouped web approval waits for both requests and the reply before restarting",
  { timeout: 45000 },
  async (t) => {
    const d = await desktop(t, { ABIMG_DEV: "1" });
    const hits = [];
    const site = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      hits.push([req.method, req.url, Buffer.concat(chunks).toString()]);
      if (req.url.startsWith('/today?')) {
        res.writeHead(302, { location: 'https://ports.example/forecast' });
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<p>High tide at noon.</p>");
    });
    await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
    t.after(() => site.close());
    // In this disposable Electron process only, serve the fixture host from the local test server.
    // The approval, main-process response handling, next model turn and SQLite writes are real.
    const connectFixture = app => app.evaluate((_, port) => {
      const dns = process.getBuiltinModule("dns"),
        https = process.getBuiltinModule("https");
      const lookup = dns.lookup,
        request = https.request;
      const fixtureHost = host => host === 'tides.example' || host === 'ports.example';
      dns.lookup = (host, options, cb) =>
        fixtureHost(host)
          ? process.nextTick(cb, null, [{ address: "203.0.113.12", family: 4 }])
          : lookup(host, options, cb);
      https.request = (url, options, cb) =>
        fixtureHost(url.hostname)
          ? process.getBuiltinModule("http").request(`http://127.0.0.1:${port}${url.pathname}${url.search}`, options, cb)
          : request(url, options, cb);
    }, site.address().port);
    await connectFixture(d.app);
    await send(d.page, "Compare the tide tables");
    await expectTask(d.page, "review");
    const approval = d.page.getByRole("region", { name: "Allow these 2 web requests?" });
    assert.equal(await approval.getByRole("button", { name: "Approve All", exact: true }).count(), 0);
    for (const width of [1150, 390]) {
      await d.page.setViewportSize({ width, height: 800 });
      assert.deepEqual(await approval.locator("dd").allTextContents(), ["GET", "https://tides.example/today?place=Lisbon", "POST", "https://tides.example/lookup", "place=Porto"]);
      assert.equal(await approval.getByRole("button", { name: "Always Allow This Site" }).count(), 0);
      assert.ok(await approval.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    const deferred = d.app.waitForEvent("console", (msg) => msg.text().includes("waiting for the current work"));
    await fs.utimes(path.join(appDir, "src/workspace/web.js"), new Date(), new Date());
    await deferred;
    assert.deepEqual(hits, []);
    const exit = once(d.app.process(), "exit");
    await approval.getByRole("button", { name: "Approve 2 Requests", exact: true }).press("Enter");
    assert.deepEqual(await exit, [75, null]);
    const { app, page } = await d.reopen();
    const { thread } = await page.evaluate(() => window.abimg.workspace.state());
    assert.equal(thread.task.status, "done");
    assert.match(thread.messages.findLast((m) => m.tool === "web_request").text, /Status 200[\s\S]*High tide at noon/);
    assert.equal(thread.messages.at(-1).role, "assistant");
    const pair = [["GET", "/today?place=Lisbon", ""], ["POST", "/lookup", "place=Porto"]];
    assert.deepEqual(hits, pair);

    await connectFixture(app);
    await send(page, "Compare the tide tables");
    await expectTask(page, "review");
    const repeat = page.getByRole("region", { name: "Allow these 2 web requests?" });
    const all = repeat.getByRole("button", { name: "Approve All", exact: true });
    for (const width of [1150, 390]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await repeat.getByText(/send data to any public site/).isVisible());
      await checkApprovalButtons(page, all, repeat.getByRole("button", { name: "Approve 2 Requests" }), width);
      assert.ok(await repeat.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    assert.deepEqual(hits, pair);
    await all.press("Enter");
    await expectTask(page, "done");
    await send(page, "Compare the tide tables");
    await expectTask(page, "done");
    const withRedirect = [pair[0], ["GET", "/forecast", ""], pair[1]];
    assert.deepEqual(hits, [...pair, ...withRedirect, ...withRedirect]);
    const decisions = await page.evaluate(async () => (await window.abimg.workspace.state()).thread.messages.filter(m => m.tool === "web_request").map(m => m.decision));
    assert.deepEqual(decisions, ["approved", "approved", "approved", "approved", "automatic", "automatic"]);
  },
);

test("a routine the assistant proposes and a chat name survive restart; deleting a chat removes its copies but keeps the original", async (t) => {
  const d = await desktop(t),
    { app, page } = d;
  const original = path.join(d.home, "notes.txt");
  await fs.writeFile(original, "Local attachment");
  await pickFile(app, original);
  await page.locator("#chatAttach").click();
  await page.locator("#draftFiles button").waitFor();
  await send(page, "Read my note");
  await expectTask(page, "done");
  assert.match(await page.locator("[data-role=assistant]").innerText(), /Local attachment/);
  const { thread } = await page.evaluate(() => window.abimg.workspace.state());
  const copy = thread.messages[0].files[0].path;
  assert.notEqual(copy, original);
  assert.equal(await fs.readFile(copy, "utf8"), "Local attachment");
  // Nobody fills in a schedule: asking is enough, and one approval starts the routine and background work.
  await send(page, "Check in every week");
  await expectTask(page, "review");
  await page.getByText("What it will do", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Approve This Step", exact: true }).click();
  await expectTask(page, "done");
  await page.locator("#chatOptions").click();
  await page
    .locator("#nextRoutine")
    .filter({ hasText: /^Every week, next on .+: “Say hello”$/ })
    .waitFor();
  assert.equal(await page.locator("#workBackground").isChecked(), true);
  await page.locator("#closeSettings").click();
  await page.locator(".thread-row.current").hover();
  await page.locator(".thread-row.current .thread-more").click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page.getByRole("textbox", { name: "Chat name", exact: true }).fill("Studio notes");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Studio notes", exact: true }).waitFor();
  const next = await d.reopen();
  await next.page.getByRole("heading", { name: "Studio notes", exact: true }).waitFor();
  await next.page.locator("#chatOptions").click();
  await next.page.locator("#nextRoutine").filter({ hasText: "Every week" }).waitFor();
  assert.equal(await next.page.locator("#stopRoutine").isVisible(), true);
  await next.page.locator("#closeSettings").click();
  await next.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  // The user-message menu forks at that message with its own attached copies, then deletes the branch.
  const options = (title) => next.page.getByRole("button", { name: `Options for ${title}`, exact: true });
  await next.page.locator(".thread-row", { hasText: "Studio notes" }).hover();
  await options("Studio notes").click();
  await next.page.locator("#messages [data-role=user]").filter({ hasText: "Read my note" }).locator(".message-more").click();
  await next.page.getByRole("menuitem", { name: "Fork from Here", exact: true }).click();
  await next.page.getByRole("heading", { name: "Studio notes branch", exact: true }).waitFor();
  const duplicate = (await next.page.evaluate(() => window.abimg.workspace.state())).thread;
  const duplicateCopy = duplicate.messages.find((message) => message.files?.length)?.files[0].path;
  assert.equal(duplicate.routine, null);
  const source = (await next.page.evaluate((id) => window.abimg.workspace.state(id), thread.id)).thread;
  assert.deepEqual(
    duplicate.messages.slice(1).map((m) => m.text),
    ["Read my note"],
  );
  assert.notEqual(duplicateCopy, copy);
  assert.equal(await fs.readFile(duplicateCopy, "utf8"), "Local attachment");
  await next.page.locator(".thread-row", { hasText: "Studio notes branch" }).hover();
  await options("Studio notes branch").click();
  await next.page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await next.page.getByRole("heading", { name: "Studio notes", exact: true }).waitFor();
  await assert.rejects(fs.stat(duplicateCopy), { code: "ENOENT" });
  assert.equal(await fs.readFile(copy, "utf8"), "Local attachment");
  await next.page.locator(".thread-row.current").hover();
  await options("Studio notes").click();
  await next.page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await next.page.locator("#chatWelcome").waitFor();
  await assert.rejects(fs.stat(copy), { code: "ENOENT" });
  assert.equal(await fs.readFile(original, "utf8"), "Local attachment");
  assert.equal((await next.page.evaluate(() => window.abimg.workspace.state())).thread.routine, null);
});
test('Plan drafts survive restart and only the selected revision starts a separately approved file edit', async (t) => {
  const d = await desktop(t);
  const dir = path.join(d.home, 'Plan notes');
  await fs.mkdir(dir);
  const file = path.join(dir, 'caption.txt');
  await fs.writeFile(file, 'Original');
  await pickFile(d.app, dir);
  await d.page.locator('#chatOptions').click();
  await d.page.locator('#chooseFolder').click();
  await d.page.locator('#folderName').filter({ hasText: 'Plan notes' }).waitFor();
  await d.page.locator('#closeSettings').click();
  await d.page.getByRole('button', { name: 'Plan mode' }).click();
  await send(d.page, 'Plan a caption');
  await d.page.getByRole('button', { name: 'Edit Plan' }).click();
  await d.page.getByLabel('Goals, one per line').fill('Save the revised caption in caption.txt');
  await d.page.getByLabel('Numbered steps').fill('Use the revised caption in caption.txt');
  await d.page.getByRole('button', { name: 'Save Revision' }).press('Enter');
  await d.page.getByText('Plan · Revision 2', { exact: true }).waitFor();
  const { page } = await d.reopen();
  assert.equal(await page.getByRole('button', { name: 'Plan mode' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('button', { name: 'Start This Plan' }).count(), 1);
  await page.getByRole('button', { name: 'Start This Plan' }).press('Enter');
  await expectTask(page, 'review');
  assert.equal(await fs.readFile(file, 'utf8'), 'Original');
  await page.getByRole('button', { name: 'Approve This Step' }).click();
  await expectTask(page, 'done');
  assert.equal(await fs.readFile(file, 'utf8'), 'The revised caption.');
  await page.locator('#goalProgress summary').press('Enter');
  await page.locator('#goalProgress').getByText('Save the revised caption in caption.txt', { exact: true }).waitFor();
  assert.match(await page.locator('.plan-card').last().innerText(), /Done: Saved the revised caption/);
});

test('the assistant offers Plan mode through a tool and starts planning only when chosen', async (t) => {
  const d = await desktop(t), { page } = d;
  await send(page, 'Suggest a project plan');
  await expectTask(page, 'done');
  const card = page.locator('.plan-suggestion');
  await card.getByRole('heading', { name: 'Plan mode may help' }).waitFor();
  assert.match(await card.innerText(), /several dependent steps/);
  await page.setViewportSize({ width: 640, height: 900 });
  const box = await card.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 640);
  await card.getByRole('button', { name: 'Plan This Request' }).click();
  await expectTask(page, 'done');
  await page.getByText('Plan · Revision 1', { exact: true }).waitFor();
  const { thread } = await page.evaluate(() => window.abimg.workspace.state());
  assert.equal(thread.chatMode, 'plan');
  assert.equal(thread.messages.filter((item) => item.role === 'user').length, 1);
  assert.equal(await page.getByRole('button', { name: 'Plan mode' }).getAttribute('aria-pressed'), 'true');
});

for (const planned of [false, true]) test(`automatic goals in ${planned ? 'a reviewed plan' : 'ordinary chat'} show progress and the checked result after restart`, async (t) => {
  const d = await desktop(t), page = d.page;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const dir = path.join(d.home, 'Studio notes');
  await fs.mkdir(dir);
  await pickFile(d.app, dir);
  await page.locator('#chatOptions').click();
  await page.locator('#chooseFolder').click();
  await page.locator('#folderName').filter({ hasText: 'Studio notes' }).waitFor();
  await page.locator('#closeSettings').click();
  assert.equal(await page.getByRole('button', { name: 'Goal Mode', exact: true }).count(), 0);
  if (planned) await page.getByRole('button', { name: 'Plan mode' }).press('Enter');
  await send(page, 'Write a welcome note and save it');
  if (planned) {
    const draft = page.locator('.plan-card');
    await draft.getByRole('heading', { name: 'Goals' }).waitFor();
    assert.deepEqual(await draft.locator('ul li').allTextContents(), ['Write a welcome note', 'Save the note in welcome.txt']);
    if (process.env.ABLITERATO_GOAL_SHOTS) await page.screenshot({ path: path.join(process.env.ABLITERATO_GOAL_SHOTS, 'goals-plan-draft.png') });
    assert.equal(await page.locator('#goalProgress').isVisible(), false);
    assert.equal(fsSync.existsSync(path.join(dir, 'welcome.txt')), false);
    await draft.getByRole('button', { name: 'Start This Plan' }).click();
  }
  await expectTask(page, 'review');
  const card = page.locator('#goalProgress');
  await card.getByText('1 of 2 reached').waitFor();
  const edit = card.getByRole('button', { name: 'Edit Goals' });
  await edit.press('Enter');
  assert.match(await page.getByLabel('One goal per line').inputValue(), /Write a welcome note\nSave the note/);
  await page.keyboard.press('Escape');
  assert.equal(await card.locator('details').evaluate(details => details.open), false);
  assert.equal(await edit.evaluate(button => document.activeElement === button), true);
  await card.locator('summary').press('Enter');
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: width > 800 ? 768 : 650 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: width > 800 ? 'light' : 'dark' });
    await page.waitForFunction(expected => innerWidth === expected, width);
    // Resizing can scroll the composer between protocol calls. Compare all three boxes from the same layout.
    const { bar, label, button } = await card.evaluate((element, wide) => ({
      bar: element.querySelector('progress').getBoundingClientRect().toJSON(),
      label: element.querySelector(wide ? '.goal-count' : '.goal-heading').getBoundingClientRect().toJSON(),
      button: [...element.querySelectorAll('button')].find(item => item.textContent.trim() === 'Edit Goals').getBoundingClientRect().toJSON(),
    }), width > 480);
    if (process.env.ABLITERATO_GOAL_SHOTS) await page.screenshot({ path: path.join(process.env.ABLITERATO_GOAL_SHOTS, `goals-${width}.png`) });
    assert.ok(label.x + label.width <= button.x && button.y <= label.y && button.y + button.height >= label.y + label.height, JSON.stringify({ width, label, button, bar }));
    assert.ok(button.x + button.width <= bar.x + bar.width);
    assert.ok(bar.width > 180 && bar.x >= 0 && bar.x + bar.width <= width && bar.height === 4, JSON.stringify({ width, bar }));
  }
  const reopened = (await d.reopen()).page;
  await reopened.locator('#goalProgress').getByText('1 of 2 reached').waitFor();
  assert.equal(fsSync.existsSync(path.join(dir, 'welcome.txt')), false);
  await reopened.getByRole('button', { name: 'Approve This Step' }).click();
  await expectTask(reopened, 'done');
  const finished = reopened.locator('#goalProgress');
  await finished.getByText('2 of 2 reached').waitFor();
  assert.equal(await finished.getByRole('button', { name: 'Edit Goals' }).count(), 0);
  await finished.locator('summary').press('Enter');
  await finished.getByRole('button', { name: 'View Result' }).last().click();
  assert.match(await reopened.locator('article:focus details[open] .tool-output').innerText(), /Welcome to the studio\./);
  assert.equal(await fs.readFile(path.join(dir, 'welcome.txt'), 'utf8'), 'Welcome to the studio.');
});
