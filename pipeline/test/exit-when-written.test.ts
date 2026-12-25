import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
/** More than a pipe holds, which is 64 KiB on macOS and Linux. */
const BYTES = 2_000_000;

/** Ends a process as `pipeline/cli.ts` does, its output going through pipes. */
const ended = (work: string) =>
  spawnSync(
    process.execPath,
    [
      ...['--import', 'tsx', '--input-type=module', '-e'],
      `const { exitWhenWritten } = await import(${JSON.stringify(
        join(REPO_ROOT, 'pipeline/lib/exit-when-written.ts')
      )});
      const long = 'x'.repeat(${BYTES});
      // Left open, as a command may leave a handle: the end does not wait for it.
      setInterval(() => {}, 1e9);
      ${work}`
    ],
    { encoding: 'utf8', cwd: REPO_ROOT, maxBuffer: 10 * BYTES }
  );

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
});
