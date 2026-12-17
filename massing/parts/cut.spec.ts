import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { gridFloorAreaM2, rasterize, type HeightGrid } from '../geom/grid';
import { simplifyToDetail, STORY_M, type Massing } from '../geom/massing';
import type { Lot, RealBuilding } from '../population/types';
import {
  cornerLot,
  courtBuilding,
  lotOf,
  rect,
  rowLot,
  skewLot,
  syntheticPopulation,
  wedgeLot,
  type FixtureLot
} from '../test/fixtures';
import sample from '../test/sample.json';
import { cutParts, isBuilt } from './cut';
import type { PartCut, PartKind } from './types';

interface Case {
  name: string;
  massing: Massing;
  lot: Lot;
}

const column = (ring: Ring, stories: number) => ({ rings: [ring], topM: stories * STORY_M });
const plainLot = (id: string, w: number, d: number, streets = [true, false, false, false]): Lot =>
  lotOf({
    id,
    outer: rect(0, 0, w, d),
    rings: [rect(0, 0, w, d)],
    areaM2: w * d,
    streetSides: streets
  });

/** Heights over disjoint rectangles: the tallest first, each keeping what no taller one holds. */
const stack = (...layers: [Ring, number][]): Massing => ({
  columns: layers.map(([ring, stories]) => column(ring, stories))
});

const gridOf = (b: { massing: Massing; lot: Lot }): HeightGrid =>
  rasterize(simplifyToDetail(b.massing), b.lot.outer, b.lot.streetSides);

/** Built voxels with no part, and voxels above a cell's top that carry one. */
function countUnlabelledBuiltVoxels(cut: PartCut, g: HeightGrid): number {
  const cells = g.nx * g.ny;
  const maxStories = cut.voxelPart.length / cells;
  let wrong = 0;
  for (let k = 0; k < cells; k++)
    for (let s = 0; s < maxStories; s++) {
      const part = cut.voxelPart[k * maxStories + s];
      const built = g.inLot[k] === 1 && s < g.stories[k];
      if (built ? part < 0 || !isBuilt(cut.parts[part]) : part >= 0) wrong++;
    }
  return wrong;
}

const floorOf = (cut: PartCut, kind: PartKind): number =>
  cut.parts.filter((p) => p.kind === kind).reduce((s, p) => s + p.floorAreaM2, 0);
const kindsOf = (cut: PartCut): PartKind[] => [...new Set(cut.parts.map((p) => p.kind))].sort();

/** A 40 × 40 m lot: a two-story podium over all of it and a 20 × 20 m tower to 15 stories. */
const podium = (): Case => ({
  name: 'podium tower',
  lot: plainLot('podium', 40, 40),
  massing: stack([rect(10, 10, 30, 30), 15], [rect(0, 0, 40, 40), 2])
});

/** `courtBuilding` on the corner lot: 12 m bars of five stories round a 26 × 36 m court. */
const perimeter = (): Case => {
  const fixture = cornerLot();
  return {
    name: 'perimeter block',
    lot: lotOf(fixture),
    massing: { columns: courtBuilding().map((b) => column(b.ring!, 5)) }
  };
};

/** A row lot (8 × 31 cells) with three stories over its front 20 m. */
const rowHouse = (): Case => ({
  name: 'row house',
  lot: lotOf(rowLot()),
  massing: stack([rect(0, 0, 7.6, 20), 3])
});

/** 30 × 30 m: four stories over the front 20 m, seven from 6 m back, nine from 11 m back. */
const weddingCake = (): Case => ({
  name: 'wedding cake',
  lot: plainLot('cake', 30, 30),
  massing: stack([rect(0, 11, 30, 20), 9], [rect(0, 6, 30, 11), 7], [rect(0, 0, 30, 6), 4])
});

const odd = (): Case[] => {
  const on = (f: FixtureLot, m: Massing, name: string): Case => ({
    name,
    lot: lotOf(f),
    massing: m
  });
  const noStreet = { ...plainLot('nostreet', 20, 30, [false, false, false, false]) };
  const through = plainLot('through', 15, 40, [true, false, true, false]);
  return [
    on(
      skewLot(),
      stack([
        [
          [0, 0],
          [40, 0],
          [45, 10],
          [5, 10]
        ],
        6
      ]),
      'skew lot'
    ),
    on(wedgeLot(), stack([rect(0, 0, 40, 25), 8], [rect(0, 25, 20, 45), 3]), 'wedge lot'),
    on(cornerLot(), { columns: [] }, 'empty building'),
    { name: 'no street side', lot: noStreet, massing: stack([rect(2, 2, 18, 28), 4]) },
    {
      name: 'through lot',
      lot: through,
      massing: stack([rect(0, 0, 15, 12), 5], [rect(0, 28, 15, 40), 4])
    },
    {
      name: 'tall slab',
      lot: plainLot('slab', 30, 60),
      massing: stack([rect(0, 0, 30, 60), 3])
    },
    {
      name: 'point tower alone',
      lot: plainLot('point', 50, 50),
      massing: stack([rect(15, 15, 35, 35), 20])
    }
  ];
};

const sampleCases: Case[] = (sample as unknown as { buildings: RealBuilding[] }).buildings.map(
  (b) => ({ name: b.id, massing: b.massing, lot: b.lot })
);
const syntheticCases: Case[] = [
  podium(),
  perimeter(),
  rowHouse(),
  weddingCake(),
  ...odd(),
  ...syntheticPopulation(16).buildings.map((b) => ({
    name: b.id,
    massing: b.massing,
    lot: b.lot
  }))
];

describe('cutParts', () => {
  it('labels every built voxel exactly once', () => {
    for (const b of [...sampleCases, ...syntheticCases]) {
      const g = gridOf(b);
      const cut = cutParts(g, b.lot);
      const total = cut.parts.filter(isBuilt).reduce((s, p) => s + p.floorAreaM2, 0);
      expect(total, b.name).toBeCloseTo(gridFloorAreaM2(g), 6);
      expect(countUnlabelledBuiltVoxels(cut, g), b.name).toBe(0);
      expect(cut.otherShare, b.name).toBeGreaterThanOrEqual(0);
      expect(cut.otherShare, b.name).toBeLessThanOrEqual(1);
      for (const p of cut.parts) {
        expect(Number.isFinite(p.widthM) && Number.isFinite(p.depthM), b.name).toBe(true);
        expect(p.cells.length, b.name).toBeGreaterThan(0);
      }
    }
  });

  it('cuts a podium tower into a base and a tower', () => {
    const b = podium();
    const cut = cutParts(gridOf(b), b.lot);
    expect(kindsOf(cut)).toEqual(['base', 'tower']);
    const base = cut.parts.find((p) => p.kind === 'base')!;
    const tower = cut.parts.find((p) => p.kind === 'tower')!;
    // 1,600 cells of two stories; the tower's 400 cells from story 3 to 15
    expect([base.fromStory, base.toStory, base.floorAreaM2, base.plateM2]).toEqual([
      1, 2, 3200, 1600
    ]);
    expect([tower.fromStory, tower.toStory, tower.floorAreaM2, tower.plateM2]).toEqual([
      3, 15, 5200, 400
    ]);
    expect([tower.widthM, tower.depthM]).toEqual([20, 20]);
    expect(tower.litSides).toEqual(['all']);
    expect(tower.joins).toEqual([cut.parts.indexOf(base)]);
    expect(cut.otherShare).toBe(0);
  });

  it('cuts a perimeter block into street bars, side wings, a rear bar and a court', () => {
    const b = perimeter();
    const cut = cutParts(gridOf(b), b.lot);
    expect(kindsOf(cut)).toEqual(['court', 'rear-bar', 'side-wing', 'street-bar']);
    // a bar on each street: the front (50 × 12) and the left side (12 × 48), five stories
    expect(cut.parts.filter((p) => p.kind === 'street-bar')).toHaveLength(2);
    expect(floorOf(cut, 'street-bar')).toBe((50 * 12 + 12 * 48) * 5);
    expect(floorOf(cut, 'side-wing')).toBe(12 * 36 * 5);
    expect(floorOf(cut, 'rear-bar')).toBe(38 * 12 * 5);
    for (const bar of cut.parts.filter((p) => p.kind === 'street-bar')) {
      expect(bar.depthM).toBe(12);
      expect(bar.litSides).toContain('street');
      expect(bar.litSides).toContain('court');
    }
    const wing = cut.parts.find((p) => p.kind === 'side-wing')!;
    expect([wing.widthM, wing.depthM]).toEqual([12, 36]);
    const court = cut.parts.find((p) => p.kind === 'court')!;
    expect([court.plateM2, court.floorAreaM2, court.widthM, court.depthM]).toEqual([
      936, 0, 26, 36
    ]);
    expect(cut.otherShare).toBe(0);
  });

  it('cuts a row house into one street bar and a rear yard', () => {
    const b = rowHouse();
    const g = gridOf(b);
    const cut = cutParts(g, b.lot);
    const built = cut.parts.filter(isBuilt);
    expect(built.map((p) => p.kind)).toEqual(['street-bar']);
    expect(built[0].floorAreaM2).toBe(gridFloorAreaM2(g));
    expect(built[0].floorAreaM2).toBe(8 * 20 * 3);
    expect([built[0].depthM, built[0].frontageM]).toEqual([20, 8]);
    const yard = cut.parts.find((p) => p.kind === 'rear-yard')!;
    expect(yard.floorAreaM2).toBe(0);
    // rows 20 to 29 at least; the last row's centre (30.5) is on the rear line
    expect(yard.depthM).toBeGreaterThanOrEqual(10);
    expect(yard.depthM).toBeLessThanOrEqual(11);
    expect(built[0].litSides).toEqual(['street', 'yard']);
  });

  it('finds a stepped top on a wedding-cake building', () => {
    const b = weddingCake();
    const cut = cutParts(gridOf(b), b.lot);
    const steps = cut.parts.filter((p) => p.kind === 'stepped-top');
    // 30 × 14 from 6 m back, stories 5 to 7; 30 × 9 from 11 m back, stories 8 and 9
    expect(steps.map((p) => [p.fromStory, p.toStory, p.floorAreaM2])).toEqual([
      [5, 7, 420 * 3],
      [8, 9, 270 * 2]
    ]);
    expect(floorOf(cut, 'street-bar')).toBe(600 * 4);
    expect(cut.otherShare).toBe(0);
  });

  it('keeps a point tower standing alone a tower, and a full-lot slab no deeper bar than a bar', () => {
    const [point] = odd().filter((c) => c.name === 'point tower alone');
    const pointCut = cutParts(gridOf(point), point.lot);
    expect(pointCut.parts.filter(isBuilt).map((p) => p.kind)).toEqual(['tower']);
    const [deep] = odd().filter((c) => c.name === 'tall slab');
    const deepCut = cutParts(gridOf(deep), deep.lot);
    for (const bar of deepCut.parts.filter((p) => p.kind === 'street-bar' || p.kind === 'rear-bar'))
      expect(bar.depthM).toBeLessThanOrEqual(30);
  });

  it('marks a run of like parts repeated', () => {
    // three 10 m bars of four stories, 6 m apart, on a 50 m deep lot with the street on its left
    const lot = plainLot('rows', 60, 50, [false, false, false, true]);
    const b: Case = {
      name: 'rows',
      lot,
      massing: stack([rect(0, 2, 18, 12), 4], [rect(0, 18, 18, 28), 4], [rect(0, 34, 18, 44), 4])
    };
    const cut = cutParts(gridOf(b), lot);
    const bars = cut.parts.filter((p) => p.kind === 'street-bar');
    expect(bars).toHaveLength(3);
    expect(bars.every((p) => p.change === 'repeated')).toBe(true);
  });

  it('shares the homes by floor area and reads nothing else from them', () => {
    const b = podium();
    const g = gridOf(b);
    const withHomes = cutParts(g, b.lot, 84);
    const without = cutParts(g, b.lot);
    expect(withHomes.parts.map((p) => p.homesHeld)).toEqual([32, 52]);
    expect(without.parts.map((p) => p.homesHeld)).toEqual([0, 0]);
    expect(withHomes.parts.map((p) => ({ ...p, homesHeld: 0 }))).toEqual(without.parts);
  });
});
