"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { _electron } = require("playwright");
const { makeEntry, manifestFor, startFakeHf } = require("../fake_hf");
const { tinyChatModel } = require("../fixtures/tiny-gguf");

const png = path.resolve(__dirname, "../../../server/tests/fixtures/tiny.png");

async function isolatedHome() {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "abl-e2e-")));
  let hf;
  try {
    const file = makeEntry("weights.bin", 4096);
    const bytes = tinyChatModel();
    const starter = {
      bytes,
      entry: { path: "starter.gguf", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
    };
    hf = await startFakeHf({ files: [file, starter] });
    const catalog = path.join(home, "catalog.json");
    await fs.writeFile(
      catalog,
      JSON.stringify([
        {
          id: "fixture-chat",
          name: "Fixture chat",
          memoryGB: 1,
          repo: "test/chat",
          revision: "a".repeat(40),
          file: starter.entry,
        },
      ]),
    );
    const manifest = path.join(home, "fixture.json");
    await fs.writeFile(manifest, JSON.stringify({ ...manifestFor([file], { hosts: hf.hosts }), minimum_memory_gb: 1 }));
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(ABIMG_|ABLITERATO_|FAKE_ABIMG_|ELECTRON_|NODE_OPTIONS$)/.test(key)) delete env[key];
    }
    Object.assign(env, {
      ABIMG_HEADLESS: "1",
      ABIMG_HOME: home,
      ABIMG_USERDATA: path.join(home, "profile"),
      ABIMG_SOCK: path.join(os.tmpdir(), `abl-${randomUUID().slice(0, 12)}.sock`),
      ABIMG_MODELS_MANIFEST: manifest,
      ABIMG_CHAT_CATALOG: catalog,
      ABIMG_HF_BASE: hf.base,
      ABIMG_TEST_TRASH: path.join(home, "trash"),
      FAKE_ABIMG_FIXTURE: png,
    });
    return {
      home,
      env,
      file,
      hf,
      async close() {
        await hf.close();
        await fs.rm(home, { recursive: true, force: true });
      },
    };
  } catch (err) {
    if (hf) await hf.close();
    await fs.rm(home, { recursive: true, force: true });
    throw err;
  }
}

async function launch(executablePath, env, args = []) {
  const app = await _electron.launch({
    executablePath,
    args,
    env,
    cwd: env.ABIMG_HOME,
    timeout: 45000,
    chromiumSandbox: true,
  });
  try {
    const errors = [];
    const page = await app.firstWindow({ timeout: 30000 });
    page.on("pageerror", (err) => errors.push(err.message));
    page.setDefaultTimeout(15000);
    await page.locator("body.ready").waitFor({ state: "attached" });
    assert.equal(page.url(), "app://ui/index.html");
    assert.deepEqual(
      await app.evaluate(({ BrowserWindow }) => {
        const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
        return [p.sandbox, p.contextIsolation, p.nodeIntegration, p.webSecurity];
      }),
      [true, true, false, true],
    );
    assert.equal(await page.evaluate(() => typeof window.require), "undefined");
    assert.match(
      await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content"),
      /connect-src 'none'/,
    );
    return { app, page, errors };
  } catch (e) {
    await app.close();
    throw e;
  }
}

// Automate only the native file chooser; grant checks, IPC, tools, filesystem and persistence are real.
async function pickFile(app, file) {
  await app.evaluate(({ dialog }, selected) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [selected] };
    };
  }, file);
}

async function send(page, text) {
  const messages = page.locator("#messages [data-role=user]");
  const previous = await messages.count();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await messages.nth(previous).filter({ hasText: text }).waitFor();
}

async function expectTask(page, expected) {
  try {
    await page.locator(`#taskCard[data-state="${expected}"]`).waitFor({ state: "attached", timeout: 30000 });
  } catch (cause) {
    throw new Error(
      `Expected ${expected}, saw ${await page.locator("#taskCard").getAttribute("data-state")}: ${await page.locator("#messages").innerText()}`,
      { cause },
    );
  }
}

// The download screen, from wherever it opens: welcome on a first run, the offer once chat is already here.
async function setup(page, fixture) {
  for (const id of ["#setupBegin", "#setupStart"])
    if (await page.locator(id).isVisible()) await page.locator(id).click();
  await page.locator("#offerYes").click();
  // The picture probe can finish before the starter chat's first reply. Wait for the renderer to offer
  // its next action; fresh installs can advance directly to the ready screen while this check is running.
  await page.locator("#progressDone:visible, #readyGo:visible").click({ timeout: 180000 });
  await page.locator("#readyGo:visible, #setup[hidden]").waitFor({ state: "attached" });
  if (await page.locator("#readyGo").isVisible()) await page.locator("#readyGo").click();
  await page.locator("#setup").waitFor({ state: "hidden" });
  await page.waitForFunction(
    async () => {
      const { running, stages } = await window.abimg.onboarding.status();
      return !running && stages.every((stage) => stage.ready);
    },
    null,
    { timeout: 180000 },
  );
  const status = await page.evaluate(() => window.abimg.setupStatus());
  assert.deepEqual([status.ready, status.runtime, status.models], [true, "ready", "ready"]);
  const state = await page.evaluate(() => window.abimg.onboarding.status());
  assert.deepEqual(
    state.stages.map((stage) => [stage.key, stage.ready]),
    [
      ["starter", true],
      ["pictures", true],
    ],
  );
  assert.deepEqual(await fs.readFile(path.join(fixture.home, "models/test/weights.bin")), fixture.file.bytes);
  assert.ok(fixture.hf.hits.some((hit) => hit.url === "/cdn/weights.bin"));
  assert.ok(fixture.hf.hits.some((hit) => hit.url === "/cdn/starter.gguf"));
}

module.exports = { isolatedHome, launch, pickFile, send, expectTask, setup, png };
