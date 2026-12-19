import { describe, expect, it } from 'vitest';
import { STORY_M } from '../geom/massing';
import type { RealBuilding } from '../population/types';
import { labelSides } from '../sides/label';
import { buildingOn, lotOf, rect, rowLot, type FixtureLot } from '../test/fixtures';
import sample from '../test/sample.json';
import { layoutOf } from './read';
import { seatLayout } from './seat';
import type { BandPart, BasePart, Layout, PlatePart } from './types';

const sampleBuildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;

const rowOf = (depthM: number): FixtureLot => ({
  id: `row-${depthM}`,
  outer: rect(0, 0, 7.6, depthM),
  rings: [rect(0, 0, 7.6, depthM)],
  areaM2: 7.6 * depthM,
  streetSides: [true, false, false, false]
});
const square = (from: number, to: number, inFrom: number, inTo: number) => [
  { alongShare: from, inM: inFrom },
  { alongShare: to, inM: inFrom },
  { alongShare: to, inM: inTo },
  { alongShare: from, inM: inTo }
];
const front = { label: 'street', role: 'front', nth: 0 } as const;
const bar: BandPart = {
  kind: 'street-bar',
  side: front,
  fromShare: 0,
  toShare: 1,
  fromEndM: 0,
  toEndM: 0,
  inM: 2,
  depthM: 14,
  fromStory: 0,
  stories: 4,
  on: null,
  repeat: null,
  piece: 0,
  unplaced: 0,
  outline: [[square(0, 1, 2, 16)]],
  steps: [{ stories: 2, outline: [[square(0, 1, 10, 16)]] }]
};
const base: BasePart = {
  kind: 'base',
  side: front,
  backFrom: { street: 0, rear: 6 },
  stories: 1,
  outline: [[square(0, 1, 0, 24.5)]]
};
const tower: PlatePart = {
  kind: 'tower',
  widthM: 5,
  depthM: 6,
  side: front,
  centre: { alongShare: 0.5, inM: 9 },
  on: 1,
  fromStory: 2,
  stories: 6,
  unplaced: 0
};
const handMade: Layout = {
  sourceId: 'hand',
  parts: [bar, base, tower],
  open: {
    rearYardM: 6,
    courts: [
      { side: front, centre: { alongShare: 0.5, inM: 20 }, widthM: 4, depthM: 3, enclosed: true }
    ]
  },
  flair: [],
  roofParts: [],
  floorM2: 0,
  peakStories: 8,
  unplaced: 0,
  source: { depthM: 30.5, sideLengthsM: { 'street|front|0': 7.6 } }
};

describe('seatLayout', () => {
  it('changes nothing on a lot as deep as the source or deeper', () => {
    expect(seatLayout(handMade, labelSides(lotOf(rowLot())))).toBe(handMade);
    expect(seatLayout(handMade, labelSides(lotOf(rowOf(40))))).toBe(handMade);
    const { source: _, ...bare } = handMade;
    expect(seatLayout(bare, labelSides(lotOf(rowOf(20))))).toBe(bare);
  });

  it("changes nothing on a sample building's own lot", () => {
    for (const b of sampleBuildings) {
      const layout = layoutOf(b);
      expect(seatLayout(layout, labelSides(b.lot)), b.id).toBe(layout);
    }
  });

  it('scales every depth by the target depth over the source depth, never a story count', () => {
    const scale = 20 / 30.5;
    const seated = seatLayout(handMade, labelSides(lotOf(rowOf(20))));
    expect(seated).not.toBe(handMade);
    const [b, s, t] = seated.parts as [BandPart, BasePart, PlatePart];
    expect(b.inM).toBeCloseTo(2 * scale, 9);
    expect(b.depthM).toBeCloseTo(14 * scale, 9);
    expect(b.outline![0][0].map((p) => p.inM)).toEqual(
      [2, 2, 16, 16].map((x) => expect.closeTo(x * scale, 9))
    );
    expect(b.outline![0][0].map((p) => p.alongShare)).toEqual([0, 1, 1, 0]);
    expect(b.steps![0].outline[0][0][2].inM).toBeCloseTo(16 * scale, 9);
    expect(s.backFrom.rear).toBeCloseTo(6 * scale, 9);
    expect(s.outline![0][0][2].inM).toBeCloseTo(24.5 * scale, 9);
    expect(t.centre.inM).toBeCloseTo(9 * scale, 9);
    expect(t.depthM).toBeCloseTo(6 * scale, 9);
    expect(t.widthM).toBe(5);
    expect(seated.open.rearYardM).toBeCloseTo(6 * scale, 9);
    expect(seated.open.courts[0].centre.inM).toBeCloseTo(20 * scale, 9);
    expect(seated.open.courts[0].depthM).toBeCloseTo(3 * scale, 9);
    expect([b.stories, b.steps![0].stories, s.stories, t.stories, t.fromStory]).toEqual([
      4, 2, 1, 6, 2
    ]);
    // the source layout is left as it was
    expect((handMade.parts[0] as BandPart).depthM).toBe(14);
  });

  it('seats a real row house on a shallower lot inside it', () => {
    const row = buildingOn(lotOf(rowLot()), {
      columns: [{ rings: [rect(0, 0, 7.6, 28)], topM: 3 * STORY_M }]
    });
    const seated = seatLayout(layoutOf(row), labelSides(lotOf(rowOf(20))));
    const b = seated.parts[0] as BandPart;
    expect(b.inM + b.depthM).toBeLessThanOrEqual(20 + 1e-6);
    expect(b.stories).toBe(3);
  });
});
