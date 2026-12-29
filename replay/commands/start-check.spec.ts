import { describe, expect, it, vi } from 'vitest';
import type { Comparison } from '../start/compare';
import { run } from './start-check';

const made = vi.hoisted(() => ({ gap: 0 }));

// Only the comparison's gap matters here; nothing committed is read.
vi.mock('../lib/files', () => ({ readData: () => [] }));
vi.mock('../record/sites', () => ({ theRecord: () => ({ history: null }) }));
vi.mock('./start', () => ({ stateOf: () => null }));
vi.mock('../start/compare', async (original) => ({
  ...(await original<typeof import('../start/compare')>()),
  compareWithRoll: (): Comparison => {
    const change = { lots: 0, rollChange: 0, historyChange: 0, gap: made.gap };
    const lost = { lots: 0, homes: 0 };
    return {
      ...change,
      causes: [],
      differences: [],
      outside: [],
      leftOut: { works: 0, added: 0, removed: 0 },
      withoutFigure: 0,
      zeroed: change,
      city: change,
      tooSmall: { earlier: lost, later: lost }
    };
  }
}));

async function checked(gap: number) {
  made.gap = gap;
  const out: string[] = [];
  const code = await run([], { out: (l) => out.push(l), err: (l) => out.push(l) });
  return { code, out };
}

describe('start-check', () => {
  it('passes a gap of exactly the bar', async () => {
    const got = await checked(0.1);
    expect(got.code).toBe(0);
    expect(got.out).toContain('bar 0.1: met');
  });

  it('exits 1 past the bar', async () => {
    const got = await checked(0.1001);
    expect(got.code).toBe(1);
    expect(got.out).toContain('bar 0.1: missed');
  });

  it('takes nothing', async () => {
    expect(await run(['2007'], { out: () => {}, err: () => {} })).toBe(2);
  });
});
