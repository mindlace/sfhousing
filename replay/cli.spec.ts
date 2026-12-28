import { describe, expect, it } from 'vitest';
import { main } from './cli';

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
        'fetch | lots | market | record | measures | selftest | start | start-check | check'
      );
    }
  });

  it('says every committed file is current', async () => {
    expect(await run('check')).toEqual({
      code: 0,
      out: ['replay: every committed file is current'],
      err: []
    });
  });

  it('takes no argument to record, measures, selftest or check', async () => {
    expect((await run('check', 'x')).code).toBe(2);
    expect((await run('record', 'x')).code).toBe(2);
    expect((await run('measures', 'x')).code).toBe(2);
    expect((await run('selftest', 'x')).code).toBe(2);
  });
});
