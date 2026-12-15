// ELECTRON_RUN_AS_NODE=1 electron --test test/ : reading memory in use from each system's own report
const test = require('node:test');
const assert = require('node:assert');
const { parseVmStat, parseMeminfo, readUsage } = require('../src/usage');

test('macOS memory in use is app memory, wired and compressed', () => {
  const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            900000.
Pages inactive:                          800000.
Pages wired down:                        200000.
Pages purgeable:                          50000.
Anonymous pages:                        1000000.
Pages occupied by compressor:            100000.
`;
  assert.equal(parseVmStat(text), (1000000 - 50000 + 200000 + 100000) * 16384);
  assert.equal(parseVmStat('unexpected output'), null);
});

test('Linux memory in use is total minus available', () => {
  assert.equal(parseMeminfo('MemTotal:       32000000 kB\nMemFree:         1000000 kB\nMemAvailable:   20000000 kB\n'), 12000000 * 1024);
  assert.equal(parseMeminfo('MemTotal: 1 kB\n'), null);
});

test('a reading stays within the machine and reports load only after a second look', async () => {
  const first = await readUsage(__dirname);
  assert.ok(first.memory.used > 0 && first.memory.used <= first.memory.total);
  assert.ok(first.disk.free <= first.disk.total);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const second = await readUsage(__dirname);
  assert.ok(second.processor >= 0 && second.processor <= 1);
});
