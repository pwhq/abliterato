const test = require('node:test');
const assert = require('node:assert/strict');
const { imageLogLines, parseImageStep } = require('../src/image-progress');

test('a completed sampling redraw is delivered once without waiting for the next step', () => {
  for (const line of [' 25%|███         | 1/4 [00:02<00:06, 2.00s/it]', '  |====>          | 1/4 -     2.00s/it - ETA 00:06\x1b[K']) {
    const lines = [];
    const read = imageLogLines(text => lines.push(text));
    for (const char of '\r' + line) read(char);
    assert.deepEqual(lines, [line]);
    assert.deepEqual(parseImageStep(lines[0]), { done: 1, total: 4 });
    read('\r\nSaved\n');
    assert.deepEqual(lines, [line, 'Saved']);
  }
  for (const line of ['  |####     | 123/900 - 12.00MB/s', '[1/1] seed 42: saved', '25%|██| 1/0 [invalid]']) {
    assert.equal(parseImageStep(line), null);
  }
});
