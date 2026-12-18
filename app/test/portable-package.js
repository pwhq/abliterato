'use strict';
// Native acceptance, usable with an unpacked build or the temporary distribution extracted by qualify.ts.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isolatedHome, launch, pickFile, send, expectTask, setup, png } = require('./e2e/harness');
const { checkServer } = require('./e2e/packaged-server');
const { tinyChatModel } = require('./fixtures/tiny-gguf');
const pkg = require('../package.json');

async function main() {
  const dist = path.resolve(process.env.ABIMG_PACKAGE_DIST || path.join(__dirname, '../dist'));
  const mac = process.platform === 'darwin',
    win = process.platform === 'win32';
  assert.equal(process.arch, mac ? 'arm64' : 'x64', 'Unsupported desktop architecture');
  const dir = mac ? path.join(dist, 'Abliterato.app/Contents') : process.env.ABIMG_TEST_INSTALLED_EXE ? path.dirname(process.env.ABIMG_TEST_INSTALLED_EXE) : path.join(dist, `Abliterato-${process.platform}-x64`);
  const exe = path.join(dir, mac ? 'MacOS/Abliterato' : win ? 'Abliterato.exe' : 'Abliterato');
  const engine = path.join(dir, mac ? 'Resources/engine' : 'resources/engine');
  const cli = path.join(engine, win ? 'abimg.exe' : 'abimg');
  const server = path.join(engine, win ? 'abliterato-server.exe' : 'abliterato-server');
  const fixture = await isolatedHome();
  const version = process.env.QUALIFY_VERSION || pkg.version;
  const target = process.env.QUALIFY_TARGET || `${mac ? 'macos' : win ? 'windows' : 'linux'}-${process.arch}`;
  const runId = '20260101-000001',
    imageName = 'seed_7.png';
  const runDir = path.join(fixture.home, 'outputs', runId);
  let session;
  const close = async () => {
    if (!session) return;
    const { app, errors } = session;
    session = null;
    await app.close();
    assert.deepEqual(errors, []);
  };
  try {
    await fs.mkdir(runDir, { recursive: true });
    await fs.copyFile(png, path.join(runDir, imageName)); // a pre-existing picture, no run.json
    session = await launch(exe, fixture.env);
    const { app, page } = session;
    const identity = await app.evaluate(({ app }) => ({
      name: app.getName(),
      version: app.getVersion(),
      packaged: app.isPackaged,
      arch: process.arch
    }));
    assert.equal(identity.packaged, true);
    assert.equal(identity.version, version);
    assert.equal(identity.name, 'Abliterato');
    assert.equal(`${mac ? 'macos' : win ? 'windows' : 'linux'}-${identity.arch}`, target);
    // Setup must use the package's engine even on a fresh account without Python.
    await setup(page, fixture);
    const state = JSON.parse(await fs.readFile(path.join(fixture.home, 'runtime.json'), 'utf8'));
    assert.equal(await fs.realpath(state.cli), await fs.realpath(cli));
    assert.equal(state.app, version);
    const portable = target !== 'macos-arm64';
    if (process.platform === 'linux') {
      execFileSync('/usr/bin/python3', ['-I', '-c', 'import runpy, sys; runpy.run_path(sys.argv[1])', path.join(engine, 'workspace/notify-linux.py')]);
    }
    if (!portable) {
      for (const name of ['.venv', 'python', 'bin/uv']) assert.equal(await fs.stat(path.join(fixture.home, name)).catch(() => null), null);
    }
    assert.equal(state.backend, portable ? 'portable' : 'mlx');
    const probe = execFileSync(cli, [portable ? '--probe-backend' : '--help'], {
      env: fixture.env,
      cwd: fixture.home,
      encoding: 'utf8',
      timeout: 30000
    });
    assert.match(probe, portable ? /ABLITERATO_PORTABLE_OK/ : /usage: abimg/i);
    await pickFile(app, path.join(runDir, imageName));
    await page.locator('#chatAttach').click();
    await page.locator('#draftFiles button').waitFor();
    const model = path.join(fixture.home, 'Tiny fixture.gguf');
    await fs.writeFile(model, tinyChatModel());
    await pickFile(app, model);
    await page.locator('#chatOptions').click();
    await page.getByText('Advanced', { exact: true }).click();
    await page.locator('#importChat').click();
    await page.waitForFunction(
      () => document.querySelector('#chatModel').selectedOptions[0]?.textContent === 'Tiny fixture'
    );
    await page.locator('#closeSettings').click();
    await send(page, 'Hello from the packaged app');
    try {
      await expectTask(page, 'done');
    } catch (error) {
      const { thread } = await page.evaluate(() => window.abimg.workspace.state());
      const task = thread.task || {};
      throw new Error(`Packaged inference: ${JSON.stringify({ status: task.status, activity: task.activity, phase: task.replyPhase })}`, { cause: error });
    }
    assert.equal(await page.locator('[data-role=assistant] p').innerText(), 'OK');
    const { thread } = await page.evaluate(() => window.abimg.workspace.state());
    assert.equal(thread.messages.at(-1).model, 'Tiny fixture');
    await close();
    session = await launch(exe, fixture.env);
    const restored = await session.page.evaluate(() => window.abimg.workspace.state());
    assert.equal(restored.thread.id, thread.id);
    assert.deepEqual(restored.thread.messages, thread.messages);
    await checkServer(server, fixture, { version, runId, imageName, png, backend: state.backend });
    console.log(
      `${target} v${version}: packaged Setup, sandbox, attachment, native inference, relaunch, REST and MCP passed.`
    );
  } finally {
    try {
      await close();
    } finally {
      await fixture.close();
    }
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
