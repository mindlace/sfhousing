import { describe, expect, it } from 'vitest';
import { fitPartRanges } from './ranges';
import type { PartRecord } from './types';

const record = (buildingId: string, kind: PartRecord['kind'], widthM: number): PartRecord => ({
  buildingId,
  band: 0,
  kind,
  widthM,
  depthM: widthM * 2,
  stories: widthM / 5,
  change: 'kept'
});

describe('fitPartRanges', () => {
  it('fits part ranges on the library and records what it was fitted on', () => {
    // 21 street bars of width 0, 1, ..., 20 m: p5 is 1, p95 is 19
    const bars = Array.from({ length: 21 }, (_, k) => record(`b${k}`, 'street-bar', k));
    const towers = [record('b0', 'tower', 20), record('b1', 'tower', 30)];
    const ranges = fitPartRanges([...bars, ...towers]);
    expect(ranges.byKind['street-bar'].widthM).toEqual([1, 19]);
    expect(ranges.byKind['street-bar'].depthM).toEqual([2, 38]);
    expect(ranges.byKind['street-bar'].stories[0]).toBeCloseTo(0.2, 10);
    expect(ranges.byKind['street-bar'].stories[1]).toBeCloseTo(3.8, 10);
    expect(ranges.byKind.tower.widthM[0]).toBeCloseTo(20.5, 10);
    expect(ranges.byKind.tower.widthM[1]).toBeCloseTo(29.5, 10);
    // a kind the library never shows has the empty range, never NaN
    expect(ranges.byKind.court).toEqual({ widthM: [0, 0], depthM: [0, 0], stories: [0, 0] });
    expect(ranges.byKind['deep-block']).toEqual({
      widthM: [0, 0],
      depthM: [0, 0],
      stories: [0, 0]
    });
    expect([...ranges.fittedOn].sort()).toEqual(bars.map((b) => b.buildingId).sort());
    expect(Object.keys(ranges.byKind).sort()).toEqual([
      'base',
      'court',
      'deep-block',
      'other',
      'rear-bar',
      'rear-yard',
      'side-wing',
      'stepped-top',
      'street-bar',
      'tower'
    ]);
  });

  it('reads only the records it is given', () => {
    const a = fitPartRanges([record('x', 'side-wing', 8)]);
    const b = fitPartRanges([record('x', 'side-wing', 8), record('y', 'side-wing', 14)]);
    expect(a.byKind['side-wing'].widthM).toEqual([8, 8]);
    expect(b.byKind['side-wing'].widthM[1]).toBeCloseTo(13.7, 10);
    expect([...b.fittedOn].sort()).toEqual(['x', 'y']);
  });
});
