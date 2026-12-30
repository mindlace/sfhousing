import { describe, expect, it } from 'vitest';
import type { DerivedItem } from '../lib/claim';
import { emptySpaceCounts } from './space-items';
import { spaceReportData, spaceSections } from './space-report';
import type { ThingsCounts } from './things';

const BARS = {
  adds_floor_area: 0.5,
  removes_floor_area: 0.6,
  changes_use: 0.65,
  homes_from_garage: 0.75
};
const left = (id: string, figures: Record<string, number>) =>
  ({ about: { type: 'permit', id }, figures }) as unknown as DerivedItem;
const counts = {
  space: emptySpaceCounts(),
  areaWords: { things: 0, numbers: 0, unanswered: 0 }
} as unknown as ThingsCounts;
/** The unsure section's rows, cells apart by a bar. */
const unsureOf = (items: DerivedItem[], whole: boolean): string[] => {
  const table = (headers: string[], rows: string[][]) => [headers, ...rows].map((r) => r.join('|'));
  const sections = spaceSections(counts, spaceReportData([], items, BARS), table, [], whole);
  return sections.find((s) => s.title === 'Unsure')!.body;
};

describe('the unsure permits in the report', () => {
  // 25 of one question, from 0.30 to 0.42, and two of others.
  const many = Array.from({ length: 25 }, (_, i) =>
    left(String(100 + i), { adds_floor_area: (60 + i) / 200 })
  );
  const items = [...many, left('200', { changes_use: 0.64, homes_from_garage: 0.5 })];

  it('are counted by question and band of chance, with the 20 nearest their bar', () => {
    const body = unsureOf(items, false);
    expect(body.slice(0, 5)).toEqual([
      'question|0.3 to 0.4|0.4 to 0.5|0.5 to 0.6|0.6 to 0.7',
      'adds floor area|20|5|0|0',
      'changes use|0|0|0|1',
      'homes from garage|0|0|1|0',
      'The 20 nearest their bar:'
    ]);
    expect(body.slice(5, 9)).toEqual([
      'permit|question|chance|bar',
      'permit:200|changes use|0.64|0.65',
      'permit:124|adds floor area|0.42|0.5',
      'permit:123|adds floor area|0.415|0.5'
    ]);
    expect(body).toHaveLength(5 + 21 + 1);
    expect(body.at(-1)).toContain('reference/data/history/things/unsure/');
    expect(body.at(-1)).toContain('--unsure');
  });

  it('are taken among equals by a hash, and those as near are counted', () => {
    // 60 stand 0.01 under their bar, of two questions, and one is nearer.
    const ties = Array.from({ length: 60 }, (_, i) =>
      left(String(2000 + i), i % 2 ? { changes_use: 0.64 } : { adds_floor_area: 0.49 })
    );
    const all = [...ties, left('3000', { removes_floor_area: 0.595 })];
    const body = unsureOf(all, false);
    const at = body.indexOf(
      'The 20 nearest their bar, 19 of them taken from the 60 at 0.01 under it:'
    );
    expect(at).toBeGreaterThan(0);
    const shown = body.slice(at + 2, at + 22);
    expect(shown[0]).toBe('permit:3000|removes floor area|0.595|0.6');
    const ids = shown.slice(1).map((r) => Number(/\d+/.exec(r)![0]) - 2000);
    // Not the lowest numbers, and from the whole range; the same whatever order they come in.
    expect(Math.min(...ids)).toBeLessThan(20);
    expect(Math.max(...ids)).toBeGreaterThan(40);
    expect(new Set(ids.map((i) => i % 2)).size).toBe(2);
    expect(unsureOf([...all].reverse(), false)).toEqual(body);
    expect(unsureOf(ties, false)).toContain(
      'The 20 nearest their bar, taken from the 60 at 0.01 under it:'
    );
  });

  it('are all listed, by permit, when the whole list is asked for', () => {
    const body = unsureOf(items, true);
    expect(body).toHaveLength(5 - 1 + 1 + 27);
    expect(body.slice(4, 6)).toEqual([
      'permit|question|chance|bar',
      'permit:100|adds floor area|0.3|0.5'
    ]);
    expect(body.at(-1)).toBe('permit:200|homes from garage|0.5|0.75');
  });

  it('are none when there are none', () => {
    expect(unsureOf([], false)).toEqual(['none']);
  });
});
