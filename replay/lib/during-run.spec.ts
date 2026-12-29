import { describe, expect, it } from 'vitest';
import { duringRun, refuseDuringRun } from './during-run';

const REFUSED = 'the record: an engine may not read this as it runs';

describe('what is refused while an engine runs', () => {
  it('refuses until the engine returns, and gives what it returned', () => {
    expect(() => duringRun(() => refuseDuringRun('the record'))).toThrow(REFUSED);
    expect(duringRun(() => 7)).toBe(7);
    expect(() => refuseDuringRun('the record')).not.toThrow();
  });

  it('refuses no more once the engine has thrown', () => {
    expect(() =>
      duringRun(() => {
        throw new Error('broke');
      })
    ).toThrow('broke');
    expect(() => refuseDuringRun('the record')).not.toThrow();
  });

  it('goes on refusing after a run inside a run', () => {
    const outer = () => {
      duringRun(() => 7);
      refuseDuringRun('the record');
    };
    expect(() => duringRun(outer)).toThrow(REFUSED);
  });
});
