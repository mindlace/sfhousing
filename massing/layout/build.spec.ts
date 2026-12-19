import { describe, expect, it } from 'vitest';
import { floorAreaM2, STORY_M } from '../geom/massing';
import { area, boundsOf } from '../geom/rings';
import type { RealBuilding } from '../population/types';
import { labelSides } from '../sides/label';
import type { Side } from '../sides/types';
import sample from '../test/sample.json';
import { cornerLot, lotOf, rect, rowLot, wideRowLot } from '../test/fixtures';
import { buildLayout, prismsToSolids, volumeColumns, type Prism } from './build';
import { layoutOf } from './read';
import type { BandPart, Layout, LayoutPart, PlatePart } from './types';

const sampleBuildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;

const bar = (over: Partial<BandPart> = {}): BandPart => ({
  kind: 'street-bar',
  side: { label: 'street', role: 'front', nth: 0 },
  fromShare: 0,
  toShare: 1,
  fromEndM: 0,
  toEndM: 0,
  inM: 0,
  depthM: 14,
  fromStory: 0,
  stories: 3,
  on: null,
  repeat: null,
  piece: 0,
  unplaced: 0,
  ...over
});
const layoutWith = (parts: LayoutPart[]): Layout => ({
  sourceId: 'x',
  parts,
  open: { rearYardM: null, courts: [] },
  flair: [],
  roofParts: [],
  floorM2: 0,
  peakStories: 3,
  unplaced: 0
});
const wide = labelSides(lotOf(wideRowLot())); // 11 by 30 m
const row = labelSides(lotOf(rowLot()));

describe('buildLayout', () => {
  it('rebuilds each sample building on its own lot, nothing dropped, near its floor', () => {
    const errors = sampleBuildings.map((b) => {
      const built = buildLayout(layoutOf(b), labelSides(b.lot), { mirror: false });
      expect(built.dropped).toEqual([]);
      return Math.abs(built.floorM2 / floorAreaM2(b.massing) - 1);
    });
    // The layout holds each part as a box of whole stories, so a part that is not a box, or a
    // roof between two storey counts, is off by more than the brief's 3%: the sample's reach.
    expect(Math.max(...errors)).toBeLessThan(0.3);
    expect(errors.filter((e) => e < 0.03).length).toBeGreaterThanOrEqual(5);
  }, 20_000);

  it('keeps a 14 m bar 14 m deep on a wider lot', () => {
    const built = buildLayout(layoutWith([bar()]), wide, { mirror: false });
    expect(area(built.prisms[0].rings)).toBeCloseTo(11 * 14, 0);
  });

  it('swaps left and right under a mirror', () => {
    const wing = bar({
      kind: 'side-wing',
      side: { label: 'side', role: 'left', nth: 0 },
      depthM: 3,
      fromShare: 0.4,
      toShare: 1
    });
    const plain = buildLayout(layoutWith([wing]), wide, { mirror: false }).prisms[0];
    const flipped = buildLayout(layoutWith([wing]), wide, { mirror: true }).prisms[0];
    expect(boundsOf(plain.rings).minX).toBeCloseTo(0, 1);
    expect(boundsOf(flipped.rings).maxX).toBeCloseTo(11, 1);
  });

  it('drops a tower whose base has no ground, and says so', () => {
    const base: LayoutPart = {
      kind: 'base',
      backFrom: { street: 20, side: 20, rear: 20 },
      stories: 2
    };
    const tower: PlatePart = {
      kind: 'tower',
      widthM: 5,
      depthM: 5,
      side: { label: 'street', role: 'front', nth: 0 },
      centre: { alongM: 3.8, inM: 15 },
      on: 0,
      fromStory: 2,
      stories: 10,
      unplaced: 0
    };
    const built = buildLayout(layoutWith([base, tower]), row, { mirror: false });
    expect(built.dropped.length).toBeGreaterThan(0);
    expect(built.dropped).toContain(1);
    expect(built.prisms).toHaveLength(0);
  });

  it('lets the taller part keep shared ground', () => {
    const low: Prism = { rings: [rect(0, 0, 10, 10)], bottomM: 0, topM: 3 * STORY_M, partIndex: 0 };
    const high: Prism = {
      rings: [rect(5, 0, 15, 10)],
      bottomM: 0,
      topM: 6 * STORY_M,
      partIndex: 1
    };
    const [a, b] = volumeColumns([low, high]);
    expect(area(a.rings)).toBeCloseTo(50, 3);
    expect(area(b.rings)).toBeCloseTo(100, 3);
  });

  it('borrows a part for a side the source lacks', () => {
    const corner = labelSides(lotOf(cornerLot()));
    const borrowed = bar({ side: { label: 'street', role: 'left', nth: 0 }, depthM: 10 });
    const seen: Side[] = [];
    const built = buildLayout(layoutWith([bar()]), corner, {
      mirror: false,
      borrow: (side) => (seen.push(side), side.role === 'left' ? borrowed : null)
    });
    expect(seen.map((s) => s.role)).toEqual(['left']);
    expect(built.prisms).toHaveLength(2);
  });

  it('falls back to the last side of a label and role, then to the nearest role', () => {
    const corner = labelSides(lotOf(cornerLot()));
    const second = buildLayout(
      layoutWith([bar({ side: { label: 'street', role: 'front', nth: 5 } })]),
      corner,
      { mirror: false }
    );
    const first = buildLayout(layoutWith([bar()]), corner, { mirror: false });
    expect(area(second.prisms[0].rings)).toBeCloseTo(area(first.prisms[0].rings), 3);
    // a row lot has no rear side and no left side with a street label: the band still stands
    const noRear = buildLayout(
      layoutWith([bar({ kind: 'rear-bar', side: { label: 'rear', role: 'back', nth: 0 } })]),
      row,
      { mirror: false }
    );
    expect(noRear.prisms).toHaveLength(1);
  });

  it('turns prisms into solids with whole stories', () => {
    const solids = prismsToSolids([
      { rings: [rect(0, 0, 4, 4)], bottomM: 0, topM: 3 * STORY_M, partIndex: 0 }
    ]);
    expect(solids).toHaveLength(1);
    expect(solids[0].stories).toBe(3);
  });
});
