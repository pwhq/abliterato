// ELECTRON_RUN_AS_NODE=1 electron --test test/ : where Abliterato keeps its files, and how a chosen folder is found
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { resolvePaths } = require('../src/setup/paths');

test('a chosen folder is used when it is there; a missing one falls back and is reported', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abl-paths-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appData = path.join(root, 'appdata'), chosen = path.join(root, 'Big Drive', 'Abliterato');
  const paths = (env = {}) => resolvePaths({ packaged: true, resourcesPath: root, appDataDir: appData, env });
  const standard = path.join(appData, 'Abliterato');
  assert.equal(paths().HOME, standard);
  assert.equal(paths().LOCATION, path.join(standard, 'location.json'));
  fs.mkdirSync(chosen, { recursive: true }); fs.mkdirSync(standard, { recursive: true });
  fs.writeFileSync(path.join(standard, 'location.json'), JSON.stringify({ home: chosen }));
  assert.equal(paths().HOME, chosen);
  assert.equal(paths().DATA, path.join(chosen, 'userdata'));
  assert.equal(paths().DEFAULT_HOME, standard);
  // An explicit ABIMG_HOME (tests, the CLI) is not overridden by an installed app's choice.
  assert.equal(paths({ ABIMG_HOME: path.join(root, 'explicit') }).HOME, path.join(root, 'explicit'));
  fs.rmSync(chosen, { recursive: true });
  assert.deepEqual([paths().HOME, paths().LOCATION_MISSING], [standard, chosen]);
  // The preview names its own location file, which then wins over its scratch home.
  const file = path.join(root, 'preview.json'); fs.mkdirSync(chosen, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ home: chosen }));
  assert.equal(paths({ ABIMG_HOME: path.join(root, 'scratch'), ABIMG_LOCATION_FILE: file }).HOME, chosen);
});
