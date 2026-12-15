'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { folderGrant, stamp } = require('../src/workspace/files');
const { entries, resolveItem, galleryList, textPreview, exportItem } = require('../src/workspace/gallery');

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abl-gallery-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const P = { HOME: home, OUT: path.join(home, 'outputs') };
  const work = path.join(home, 'project'), dir = path.join(home, 'workspace-data/attachments/a');
  for (const d of [dir, work, P.OUT]) fs.mkdirSync(d, { recursive: true });
  const attachment = path.join(dir, 'f.txt'), output = path.join(work, 'sample.md');
  fs.writeFileSync(attachment, '<script>literal text & λ</script>'); fs.writeFileSync(output, 'new file');
  const messages = [
    { id: 'm1', time: 1, files: [{ id: 'f', name: 'sample.md', kind: 'text', path: attachment }] },
    { id: 'm2', time: 2, role: 'action', undo: { state: 'available', kind: 'write_file', root: work, path: 'sample.md', afterStamp: stamp(fs.statSync(output)) } },
    { id: 'm3', time: 3, role: 'assistant', text: output }
  ];
  return { P, work, attachment, output, thread: { id: 'a', folder: folderGrant(work), messages } };
}

test('gallery derives items from saved results and rechecks current ownership and folder identity', async t => {
  const { P, thread, attachment, output, work } = fixture(t);
  const list = () => galleryList(P, thread);
  assert.deepEqual(list().map(r => r.messageId), ['m2','m1']);
  const records = entries(thread);
  assert.equal((await textPreview(resolveItem(P, thread, records.get('f')))).text, fs.readFileSync(attachment, 'utf8'));
  thread.folder = null;
  assert.match(list()[0].unavailable, /Reconnect/);
  thread.folder = folderGrant(work); fs.writeFileSync(output, 'different contents');
  assert.match(list()[0].unavailable, /changed/);
  assert.throws(() => resolveItem(P, thread, records.get('other')), /no longer/);
  thread.id = 'b'; assert.match(list()[1].unavailable, /outside/); thread.id = 'a';
  fs.unlinkSync(attachment); fs.symlinkSync(output, attachment);
  assert.match(list()[1].unavailable, /original location/);
});

test('single and multiple exports preserve original bytes and never overwrite a batch collision', async t => {
  const { P, thread, work, attachment } = fixture(t);
  const source = resolveItem(P, thread, entries(thread).get('f'));
  const dest = path.join(work,'saved.md'), bytes = fs.readFileSync(attachment);
  await exportItem(source, dest);
  assert.deepEqual(fs.readFileSync(dest), bytes);
  await Promise.all([exportItem(source, work, 'sample.md'), exportItem(source, work, 'sample.md')]);
  for (const name of ['sample (1).md','sample (2).md']) assert.deepEqual(fs.readFileSync(path.join(work,name)), bytes);
  assert.equal(fs.readFileSync(path.join(work,'sample.md'),'utf8'), 'new file');
  await assert.rejects(exportItem(source, attachment), /different location/);
});
