// The assayer's Node worker: one process that answers one ask after another until its input ends.
//
//   tsx pipeline/assayer/worker.ts --options <json>
//
// Standard input and output carry frames: the length of the JSON and of the data (two little-endian
// u32), the JSON, the data. A request is { id, ask }; its answer is { id, answer, rssBytes } or
// { id, refused: { message, code }, rssBytes }. Whatever anything prints goes to standard error.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { openCity, smallFits } from '../steps/towers-building.js';
import { answer, type Ask, type WorkerOptions } from './asks.js';
import { Refused } from './buildings.js';

const HEAD_BYTES = 8;
/** The exit code after a trap of the mesh library, which does not work on after one. */
const TRAPPED = 70;
const LOOK_EVERY_MS = 1000;

/** Every frame of the stream in turn; throws when it ends inside one. */
export async function* readFrames(
  stream: AsyncIterable<Buffer> | Iterable<Buffer>
): AsyncGenerator<{ message: unknown; data: Buffer }> {
  let parts: Buffer[] = [];
  let held = 0;
  let wanted = HEAD_BYTES;
  for await (const part of stream) {
    parts.push(part);
    held += part.length;
    while (held >= wanted) {
      const bytes = Buffer.concat(parts);
      parts = [bytes];
      const jsonEnd = HEAD_BYTES + bytes.readUInt32LE(0);
      wanted = jsonEnd + bytes.readUInt32LE(4);
      if (held < wanted) break;
      const message: unknown = JSON.parse(bytes.toString('utf8', HEAD_BYTES, jsonEnd));
      const data = bytes.subarray(jsonEnd, wanted);
      parts = [bytes.subarray(wanted)];
      held -= wanted;
      wanted = HEAD_BYTES;
      yield { message, data };
    }
  }
  if (held) throw new Error('the input ended in the middle of a frame');
}

/** Resolves once the stream has taken the frame. */
export function writeFrame(
  stream: Pick<NodeJS.WritableStream, 'write'>,
  message: unknown,
  data: Buffer = Buffer.alloc(0)
): Promise<void> {
  const json = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(HEAD_BYTES);
  head.writeUInt32LE(json.length, 0);
  head.writeUInt32LE(data.length, 4);
  return new Promise((done, fail) => {
    stream.write(Buffer.concat([head, json, data]), (error) => (error ? fail(error) : done()));
  });
}

/** Standard output for frames alone; everything else written to it goes to standard error. */
function claimOutput(): Pick<NodeJS.WritableStream, 'write'> {
  const write = process.stdout.write.bind(process.stdout) as NodeJS.WritableStream['write'];
  process.stdout.write = process.stderr.write.bind(process.stderr);
  return { write };
}

/**
 * Kills this process soon after `parent` is gone. An idle worker sees its input end, but one that
 * loops in an ask sees nothing, so a thread looks: a process whose parent ended gets another one.
 */
function endWith(parent: number): void {
  const look = `
    const { workerData: parent } = require('node:worker_threads');
    setInterval(() => {
      if (process.ppid !== parent) process.kill(process.pid, 'SIGKILL');
    }, ${LOOK_EVERY_MS});`;
  // without the arguments of this process, which would load tsx in the thread too
  new Worker(look, { eval: true, execArgv: [], workerData: parent }).unref();
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { options: { type: 'string' } } });
  if (!values.options) throw new Error('usage: worker.ts --options <json>');
  const given = JSON.parse(values.options) as WorkerOptions;
  const o: WorkerOptions = { ...given, roofFitsFile: await smallFits(given, given.cityDir) };
  endWith(o.startedBy ?? process.ppid);
  const out = claimOutput();
  const db = await openCity({ ...o, fixture: o.byName, err: console.error }, o.cityDir);
  await db.run("SET memory_limit = '256MB'");
  await db.run('SET threads = 1');
  for await (const { message } of readFrames(process.stdin)) {
    const { id, ask } = message as { id: number; ask: Ask };
    try {
      const { answer: given, data } = await answer(o, db, ask);
      await writeFrame(out, { id, answer: given, rssBytes: process.memoryUsage.rss() }, data);
    } catch (error) {
      const trapped = error instanceof WebAssembly.RuntimeError;
      const said = error instanceof Error ? error.message : String(error);
      const refused = {
        message: trapped ? `the mesh library stopped: ${said}` : said,
        code: error instanceof Refused ? error.code : 1
      };
      await writeFrame(out, { id, refused, rssBytes: process.memoryUsage.rss() });
      if (trapped) process.exit(TRAPPED);
    }
  }
  db.close();
}

// a module's address has no links in it, and the path it was started by may
const [, startedBy] = process.argv;
if (startedBy && import.meta.url === pathToFileURL(realpathSync(startedBy)).href) await main();
