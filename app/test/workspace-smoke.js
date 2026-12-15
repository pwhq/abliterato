'use strict';
// Manual, real-model acceptance. Uses installed weights but an isolated library, profile and database.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { execFileSync } = require('node:child_process');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const installed = path.resolve(process.env.ABIMG_HOME || root);
  const exe =
    process.env.ABIMG_TEST_APP || path.join(root, 'app/dist/Abliterato.app/Contents/MacOS/Abliterato');
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'abliterato-chat-smoke-'));
  const env = {
    ...process.env,
    ABIMG_HEADLESS: '1',
    ABIMG_HOME: home,
    ABIMG_USERDATA: path.join(home, 'profile'),
    ABIMG_SOCK: path.join(home, 'smoke.sock')
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ABIMG_OUTPUTS;
  const launch = () => _electron.launch({ executablePath: exe, env, timeout: 30000, chromiumSandbox: true });
  let app;
  try {
    for (const name of ['models', 'loras', '.venv']) {
      await fs.access(path.join(installed, name));
      await fs.symlink(path.join(installed, name), path.join(home, name));
    }
    app = await launch();
    let page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    await page.locator('body.ready').waitFor({ state: 'attached' });
    assert.ok(
      (await page.evaluate(() => window.abimg.setupStatus())).ready,
      'Finish model Setup before this check'
    );
    if (await page.locator('#setup').isVisible())
      await page.getByRole('button', { name: 'Open Abliterato', exact: true }).click();
    const ask = async (text) => {
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.locator('.work-message[data-role=user]').filter({ hasText: text }).waitFor();
    };
    const result = async () => {
      await page
        .locator('#taskCard:is([data-state=done],[data-state=error],[data-state=review])')
        .waitFor({ state: 'attached', timeout: 600000 });
      const { thread } = await page.evaluate(() => window.abimg.workspace.state());
      assert.equal(thread.task.status, 'done', thread.task.activity);
      return thread;
    };
    await ask('Answer with just the word violet.');
    assert.match((await result()).messages.at(-1).text, /violet/i);
    await page.locator('#chatOptions').click();
    await page.locator('#workBackground').check();
    await page.locator('#closeSettings').click();
    await ask('Use the create_image tool to draw a blue ceramic teapot on a white table in soft daylight.');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
      false
    );
    const created = (await result()).messages.findLast((m) => m.tool === 'create_image').files[0];
    await ask(
      'Edit that picture. Make the teapot red instead of blue, keeping the table and the lighting unchanged.'
    );
    const thread = await result(),
      edited = thread.messages.findLast((m) => m.tool === 'edit_image').files[0];
    const metadata = JSON.parse(await fs.readFile(path.join(path.dirname(edited.path), 'run.json'), 'utf8'));
    assert.deepEqual(await Promise.all(metadata.sources.map((p) => fs.realpath(p))), [
      await fs.realpath(created.path)
    ]);
    await page.locator('.work-image').last().click();
    await page.locator('#artifactImage').evaluate((img) => img.decode());
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.locator('body.ready').waitFor({ state: 'attached' });
    const restored = await page.evaluate(() => window.abimg.workspace.state());
    assert.equal(restored.thread.id, thread.id);
    assert.equal(
      restored.thread.messages.findLast((m) => m.tool === 'edit_image').files[0].path,
      edited.path
    );
    const bundle = path.resolve(path.dirname(exe), '../..');
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
    console.log('Real offline chat, background image generation, follow-up edit, preview, restore and post-run signature passed.');
  } finally {
    if (app) await app.close();
    await fs.rm(home, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
