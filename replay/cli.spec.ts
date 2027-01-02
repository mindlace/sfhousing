import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, type Io } from './cli';
import { CHECKS, run as check } from './commands/check';

const selftest = vi.hoisted(() => ({ failed: [] as string[] }));

// The self-test takes most of a minute on the real record; selftest.spec.ts has its checks.
vi.mock('./commands/selftest', async (original) => ({
  ...(await original<typeof import('./commands/selftest')>()),
  selftestProblems: () => selftest.failed
}));

async function told(command: (io: Io) => Promise<number>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await command({ out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err };
}
const run = (...argv: string[]) => told((io) => main(argv, io));

describe("the replay's commands", () => {
  afterEach(() => void (selftest.failed = []));

  it('prints the list for an unknown command, and could not run', async () => {
    for (const argv of [['nonsense'], [], ['toString']]) {
      const got = await run(...argv);
      expect(got.code).toBe(2);
      expect(got.err.join('\n')).toContain(
        'fetch | lots | sales | market | record | measures | selftest | start | start-check | run | check'
      );
    }
  });

  it('says every committed file is current, the start by its key', async () => {
    const checks = { ...CHECKS, isRuntimeOnMain: () => true };
    expect(await told((io) => check([], io, checks))).toEqual({
      code: 0,
      out: ['replay: every committed file is current and the self-test passes'],
      err: []
    });
  });

  it('fails check on a self-test that does not pass', async () => {
    selftest.failed = ['FAIL   record: none'];
    // With no file to hold to its inputs, which the test before this one does.
    const checks = { ...CHECKS, files: [], startByKey: () => [], isRuntimeOnMain: () => true };
    const got = await told((io) => check([], io, checks));
    expect(got).toEqual({ code: 1, out: [], err: ['FAIL   record: none'] });
  });

  it('builds the start again with --full, or where a package is not as on main', async () => {
    const ran: string[] = [];
    const checks = (isRuntimeOnMain: boolean) => ({
      files: [() => (ran.push('files'), [])],
      startByKey: () => (ran.push('key'), []),
      startBuilt: () => (ran.push('built'), ['replay/data/start: differs']),
      isRuntimeOnMain: () => isRuntimeOnMain
    });
    expect((await told((io) => check([], io, checks(true)))).code).toBe(0);
    expect(ran.splice(0)).toEqual(['files', 'key']);
    for (const [args, isOnMain] of [
      [['--full'], true],
      [[], false]
    ] as const) {
      expect(await told((io) => check([...args], io, checks(isOnMain)))).toEqual({
        code: 1,
        out: [],
        err: ['replay/data/start: differs']
      });
      expect(ran.splice(0)).toEqual(['files', 'built']);
    }
  });

  it('takes no argument to record, measures, selftest or check', async () => {
    expect((await run('check', 'x')).code).toBe(2);
    expect((await run('record', 'x')).code).toBe(2);
    expect((await run('measures', 'x')).code).toBe(2);
    expect((await run('selftest', 'x')).code).toBe(2);
  });
});
