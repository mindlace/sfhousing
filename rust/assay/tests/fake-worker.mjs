// A worker for the tests: it reads and writes the frames of pipeline/assayer/worker.ts, and does
// what the text of a `check` says, a JSON object with any of these, in this order:
//
//   mark    a file to add this process's id to
//   growMb  how much memory to fill
//   spin    true: keep the processor busy until it is stopped
//   hold    a file to wait for
//   exit    the code to end with, with no answer
//   garble  what to answer that cannot be read, and live on: 'json', 'cut' (JSON that breaks off),
//           'id' (another ask's) or 'closed' (nothing, with the output closed)
//   refuse  what to refuse the ask with
//   trap    true: refuse, and end with 70 when the next ask comes, as after a trap of the mesh library
//
// It answers with { ok, lines: [its id] } and the bytes 1, 2, 3.
import { appendFileSync, closeSync, existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

const filled = [];
let isTrapped = false;

function write(message, data = Buffer.alloc(0)) {
  writeJson(JSON.stringify(message), data);
}

function writeJson(text, data) {
  const json = Buffer.from(text);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(json.length, 0);
  head.writeUInt32LE(data.length, 4);
  process.stdout.write(Buffer.concat([head, json, data]));
}

async function answer({ id, ask }) {
  if (isTrapped) process.exit(70);
  const does = JSON.parse(ask.text);
  if (does.mark) appendFileSync(does.mark, `${process.pid}\n`);
  if (does.growMb) filled.push(Buffer.alloc(does.growMb * 1e6, 1));
  // the end is for a test that is killed: nothing else would stop it
  for (const started = Date.now(); does.spin && Date.now() - started < 60_000;);
  while (does.hold && !existsSync(does.hold)) await pause(5);
  if (does.exit !== undefined) process.exit(does.exit);
  const none = Buffer.alloc(0);
  if (does.garble === 'json') return writeJson('out of memory', none);
  if (does.garble === 'cut') return writeJson('{"id":', none);
  if (does.garble === 'closed') return closeSync(1);
  if (does.garble === 'id') id += 1;
  const rssBytes = process.memoryUsage.rss();
  isTrapped = Boolean(does.trap);
  const message = does.trap ? 'the mesh library stopped: unreachable' : does.refuse;
  if (message) return write({ id, refused: { message, code: 1 }, rssBytes });
  write({ id, answer: { ok: true, lines: [`${process.pid}`] }, rssBytes }, Buffer.from([1, 2, 3]));
}

let held = Buffer.alloc(0);
process.stdin.on('data', (part) => {
  held = Buffer.concat([held, part]);
  while (held.length >= 8) {
    const jsonEnd = 8 + held.readUInt32LE(0);
    const end = jsonEnd + held.readUInt32LE(4);
    if (held.length < end) break;
    void answer(JSON.parse(held.toString('utf8', 8, jsonEnd)));
    held = held.subarray(end);
  }
});
// also when it holds: its server has gone
process.stdin.on('end', () => process.exit(0));
