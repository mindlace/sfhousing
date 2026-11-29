// The count-up helper the win beat and the card figures share.
import { describe, expect, it } from 'vitest';
import { countUp } from './motion';

describe('countUp', () => {
  it('reports values that never fall, some strictly between, and the end last', async () => {
    const seen: number[] = [];
    await countUp({ from: 0, to: 16, ms: 200, onvalue: (v) => seen.push(v) });
    expect(seen.at(-1)).toBe(16);
    expect(seen.some((v) => v > 0 && v < 16)).toBe(true);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
  });

  it('with ms 0 reports only the end', async () => {
    const seen: number[] = [];
    await countUp({ from: 0, to: 16, ms: 0, onvalue: (v) => seen.push(v) });
    expect(seen).toEqual([16]);
  });

  it('aborting mid-way reports the end next and resolves', async () => {
    const seen: number[] = [];
    const ctl = new AbortController();
    await countUp({
      from: 0,
      to: 16,
      ms: 5000,
      signal: ctl.signal,
      onvalue: (v) => {
        seen.push(v);
        if (seen.length === 2) ctl.abort();
      }
    });
    expect(seen.at(-1)).toBe(16);
    // let frames run on: nothing may arrive after the end
    for (let i = 0; i < 3; i++) await new Promise((frame) => requestAnimationFrame(frame));
    expect(seen.at(-1)).toBe(16);
    expect(seen.length).toBe(3);
  });
});
