import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
/** More than a pipe holds, which is 64 KiB on macOS and Linux. */
const BYTES = 2_000_000;

/** Node's arguments for a process that ends as `pipeline/cli.ts` does. */
const script = (work: string): string[] => [
  ...['--import', 'tsx', '--input-type=module', '-e'],
  `const { exitWhenWritten } = await import(${JSON.stringify(
    join(REPO_ROOT, 'pipeline/lib/exit-when-written.ts')
  )});
  const long = 'x'.repeat(${BYTES});
  // Left open, as a command may leave a handle: the end does not wait for it.
  setInterval(() => {}, 1e9);
  ${work}`
];
/** Runs such a process, its output going through pipes. */
const ended = (work: string) =>
  spawnSync(process.execPath, script(work), {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    maxBuffer: 10 * BYTES
  });

describe('exitWhenWritten', () => {
  it('ends with the code once a pipe has taken the whole of both outputs', () => {
    const r = ended(`
      console.log(long);
      console.log('the last line');
      console.error(long);
      console.error('the last error');
      exitWhenWritten(Promise.resolve(3));`);
    expect(r.status).toBe(3);
    expect(r.stdout.length).toBe(BYTES + '\nthe last line\n'.length);
    expect(r.stderr.length).toBe(BYTES + '\nthe last error\n'.length);
  });

  it('prints an error whole and ends with 1', () => {
    const r = ended(`
      console.log(long);
      exitWhenWritten(Promise.reject(new Error(long + ' the end')));`);
    expect(r.status).toBe(1);
    expect(r.stdout.length).toBe(BYTES + 1);
    expect(r.stderr).toContain('x the end\n');
  });

  it('lets the work finish when the reader of its output leaves early', async () => {
    const child = spawn(
      process.execPath,
      script(`
      const work = async () => {
        console.log('first');
        // The reader has left once stdin ends.
        for await (const _ of process.stdin);
        // The write fails, and the work still has something to wait for and to do.
        await new Promise((done) => process.stdout.write(long, () => done()));
        await new Promise((done) => setImmediate(done));
        console.log(long);
        console.error('recorded');
        return 4;
      };
      exitWhenWritten(work());`),
      { cwd: REPO_ROOT, stdio: 'pipe' }
    );
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (text: string) => void (errors += text));
    await once(child.stdout, 'data');
    child.stdout.destroy();
    await once(child.stdout, 'close');
    child.stdin.end();
    const [code] = await once(child, 'close');
    expect({ code, errors }).toEqual({ code: 4, errors: 'recorded\n' });
  });

  it.each([
    ['while the work runs', 'fail(); return new Promise(() => {});'],
    ['when the work is done', 'process.nextTick(fail); return 0;']
  ])('does not hide another error of an output %s', (_, body) => {
    const r = ended(`
      const fail = () => {
        const full = Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
        process.nextTick(() => process.stdout.emit('error', full));
      };
      exitWhenWritten((async () => { ${body} })());`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('the disk is full');
  });
});
