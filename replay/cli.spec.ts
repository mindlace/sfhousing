import { describe, expect, it, vi } from 'vitest';
import { main } from './cli';

const selftest = vi.hoisted(() => ({ failed: [] as string[] }));

// The self-test takes most of a minute on the real record; selftest.spec.ts has its checks.
vi.mock('./commands/selftest', async (original) => ({
  ...(await original<typeof import('./commands/selftest')>()),
  selftestProblems: () => selftest.failed
}));

async function run(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err };
}

describe("the replay's commands", () => {
  it('prints the list for an unknown command, and could not run', async () => {
    for (const argv of [['nonsense'], [], ['toString']]) {
      const got = await run(...argv);
      expect(got.code).toBe(2);
      expect(got.err.join('\n')).toContain(
        'fetch | lots | sales | market | record | measures | selftest | start | start-check | run | check'
      );
    }
  });

  // Each builds the start again, from every size and figure of the record.
  it('says every committed file is current', async () => {
    expect(await run('check')).toEqual({
      code: 0,
      out: ['replay: every committed file is current and the self-test passes'],
      err: []
    });
  }, 60_000);

  it('fails check on a self-test that does not pass', async () => {
    selftest.failed = ['FAIL   record: none'];
    expect(await run('check')).toEqual({ code: 1, out: [], err: ['FAIL   record: none'] });
    selftest.failed = [];
  }, 60_000);

  it('takes no argument to record, measures, selftest or check', async () => {
    expect((await run('check', 'x')).code).toBe(2);
    expect((await run('record', 'x')).code).toBe(2);
    expect((await run('measures', 'x')).code).toBe(2);
    expect((await run('selftest', 'x')).code).toBe(2);
  });
});
