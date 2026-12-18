const { cpus, availableParallelism, tmpdir } = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { tinyChatModel } = require('./tiny-gguf');
const { systemPrompt } = require('../../src/workspace/tools');

const file = path.join(tmpdir(), 'Timing fixture.gguf');
fs.writeFileSync(file, tinyChatModel());
const system = systemPrompt({ messages: [] }, null, false);
console.log({ available: availableParallelism(), total: cpus().length, promptBytes: Buffer.byteLength(system) });
async function measure(content, countOnly) {
  const input = { id: 1, thread: 'qualification', model: file, countOnly, messages: [{role:'system', content}, {role:'user',content:'Hello from the packaged app'}] };
  const child = spawn(process.env.WORKER, ['--worker'], { stdio: 'pipe' });
  const start = Date.now(); let done = false, reply = '';
  const limit = setTimeout(() => child.kill(), 130000);
  child.stderr.setEncoding('utf8'); child.stderr.on('data', chunk => {for (const l of chunk.split('\n')) if (/n_ctx|n_batch|thread|CPU :/.test(l)) console.log(l.trim());});
  createInterface({input:child.stdout}).on('line', line => {
    const e = JSON.parse(line); if (e.bytes) reply += Buffer.from(e.bytes).toString();
    if (e.phase || e.done || e.error) console.log(Date.now()-start, e);
    if (e.done) {done = true;child.stdin.end();}
  });
  child.stdin.write(JSON.stringify(input)+'\n');
  await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
  clearTimeout(limit); console.log({chars:content.length,countOnly,done,reply,wall:Date.now()-start});
}
(async()=>{ await measure('You are a local assistant.',false); await measure(system,true); await measure(system,false); })().catch(e=>{console.error(e);process.exitCode=1});
