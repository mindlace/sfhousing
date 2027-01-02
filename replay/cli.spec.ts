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

  // Builds the start again, from every size and figure of the record.
  it('says every committed file is current', async () => {
    // Main is taken to differ, so that the start is built whatever the branch holds.
    const got = await told((io) => check([], io, { ...CHECKS, isStartAsOnMain: () => false }));
    expect(got).toEqual({
      code: 0,
      out: ['replay: every committed file is current and the self-test passes'],
      err: []
    });
  }, 60_000);

  it('fails check on a self-test that does not pass', async () => {
    selftest.failed = ['FAIL   record: none'];
    // With no file to hold to its inputs, which the test before this one does.
    const checks = { files: [], start: () => [], isStartAsOnMain: () => false };
    const got = await told((io) => check([], io, checks));
    expect(got).toEqual({ code: 1, out: [], err: ['FAIL   record: none'] });
  });

  it('leaves out the start, and no other check, when nothing it reads differs from main', async () => {
    const ran: string[] = [];
    const checks = (isAsOnMain: boolean, stale: string[] = []) => ({
      files: [() => (ran.push('files'), stale)],
      start: () => (ran.push('start'), ['replay/data/start: stale']),
      isStartAsOnMain: () => isAsOnMain
    });
    const current = 'replay: every committed file is current and the self-test passes';
    const leftOut = 'start: nothing it reads differs from origin/main, whose signoff checked it';
    expect(await told((io) => check([], io, checks(true)))).toEqual({
      code: 0,
      out: [leftOut, current],
      err: []
    });
    expect(ran).toEqual(['files']);

    expect(await told((io) => check([], io, checks(true, ['lots: stale'])))).toEqual({
      code: 1,
      out: [leftOut],
      err: ['lots: stale']
    });
    selftest.failed = ['FAIL   record: none'];
    expect((await told((io) => check([], io, checks(true)))).code).toBe(1);
    selftest.failed = [];

    ran.length = 0;
    expect(await told((io) => check([], io, checks(false)))).toEqual({
      code: 1,
      out: [],
      err: ['replay/data/start: stale']
    });
    expect(ran).toEqual(['files', 'start']);
  });

  it('takes no argument to record, measures, selftest or check', async () => {
    expect((await run('check', 'x')).code).toBe(2);
    expect((await run('record', 'x')).code).toBe(2);
    expect((await run('measures', 'x')).code).toBe(2);
    expect((await run('selftest', 'x')).code).toBe(2);
  });
});
