import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { floorAreaM2, STORY_M, type Box } from '../geom/massing';
import type { RealBuilding } from '../population/types';
import sample from '../test/sample.json';
import { arrangementOf } from '../strategies/part-shapes';
import * as fixtures from '../test/fixtures';
import {
  type FixtureLot,
  bayBuilding,
  boxBuilding,
  buildingOn,
  cornerLot,
  corneredTriangleLot,
  partStreetFrontLot,
  courtBuilding,
  lotOf,
  podiumTower,
  rect,
  rowLot,
  syntheticPopulation
} from '../test/fixtures';
import type { BandPart, BasePart, OutlinePolygon, PlatePart } from './types';
import type { SourcePart } from '../strategies/part-shapes';
import { area, difference, intersect, region, union } from '../geom/rings';
import { sidePoint } from '../sides/coords';
import type { LabelledLot, Side } from '../sides/types';
import { band } from './operators';
import { lotDepthM, sideKey, sideOfRef } from './sides-ref';
import { labelSides } from '../sides/label';
import {
  layoutOf,
  OUTLINE_SIMPLIFY_M,
  SIDE_END_TOLERANCE_M,
  placeOf,
  readBands,
  readBandsCounted,
  readBase,
  readPlate,
  sideOfDirection,
  sidesOfSource
} from './read';

const sampleBuildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;

const three = 3 * STORY_M;
const onRow = (rings: Ring[]) => buildingOn(lotOf(rowLot()), { columns: [{ rings, topM: three }] });
const massingOf = (boxes: Box[], outer: Ring) => ({
  columns: boxes.map((x) => ({ rings: [x.ring ?? outer], topM: x.topM }))
});
/** A two-story base (6.2 m) over the whole lot and a 20 by 20 m tower to 60 m: the cut's base is
 * one or two stories, so the brief's four-story podium is street bars under a tower. */
const podiumOfTwo = (): Box[] => [
  { ring: null, baseM: 0, topM: 2 * STORY_M },
  { ring: rect(10, 10, 30, 30), baseM: 2 * STORY_M, topM: 60 }
];

/** An outline's ground on the lot's frame: each polygon its outer less its holes. */
const outlineGround = (side: Side, outline: OutlinePolygon[]): Ring[] => {
  const toFrame = (ring: OutlinePolygon[number]): Ring[] =>
    region([ring.map((o) => sidePoint(side, { alongM: o.alongShare * side.lengthM, inM: o.inM }))]);
  return union(
    ...outline.map(([outer, ...holes]) =>
      holes.length ? difference(toFrame(outer), union(...holes.map(toFrame))) : toFrame(outer)
    )
  );
};
/** Four separate two-story blocks on the corner lot and a tower over the first. */
const fourBlocks = (): RealBuilding => {
  const blocks = [
    rect(2, 2, 18, 18),
    rect(30, 2, 48, 18),
    rect(2, 40, 18, 58),
    rect(30, 40, 48, 58)
  ];
  return buildingOn(lotOf(cornerLot()), {
    columns: [
      ...blocks.map((ring) => ({ rings: [ring], topM: 2 * STORY_M })),
      { rings: [rect(6, 6, 14, 14)], topM: 40 }
    ]
  });
};

describe('layoutOf', () => {
  it('reads a row house as a street bar 14 m deep along the whole front', () => {
    const layout = layoutOf(onRow([rect(0, 0, 7.6, 14)]));
    const bar = layout.parts[0] as BandPart;
    expect(bar.kind).toBe('street-bar');
    expect(bar.side).toEqual({ label: 'street', role: 'front', nth: 0 });
    expect(bar.inM).toBeCloseTo(0, 1);
    expect(bar.depthM).toBeCloseTo(14, 0);
    expect([bar.fromShare, bar.toShare]).toEqual([expect.closeTo(0, 2), expect.closeTo(1, 2)]);
    expect(bar.stories).toBe(3);
    expect(layout.open.rearYardM).toBeCloseTo(30.5 - 14, 0);
  });

  it('keeps the kinds of the cut, other read as a deep block, open ground out of the parts', () => {
    for (const b of sampleBuildings) {
      const cut = arrangementOf(b).parts.filter(
        (p) => p.kind !== 'court' && p.kind !== 'rear-yard'
      );
      const layout = layoutOf(b);
      const kinds = layout.parts.map((p) => p.kind);
      expect(kinds.every((k) => (k as string) !== 'other' && (k as string) !== 'court')).toBe(true);
      expect(kinds.every((k) => (k as string) !== 'rear-yard')).toBe(true);
      expect(
        layout.parts.filter((p) => !('piece' in p) || p.piece === 0).length
      ).toBeLessThanOrEqual(cut.length);
      expect(kinds.length).toBeGreaterThan(0);
    }
  });

  it('reads an other part as a deep block on its nearest side', () => {
    const lot = lotOf(cornerLot());
    const b = buildingOn(lot, massingOf(podiumTower(), lot.outer));
    const cut = arrangementOf(b).parts;
    const layout = layoutOf(b);
    expect(cut.some((p) => p.kind === 'other')).toBe(true);
    expect(layout.parts.some((p) => p.kind === 'deep-block')).toBe(true);
    expect(layout.parts.filter((p) => !('piece' in p) || p.piece === 0)).toHaveLength(cut.length);
  });

  it('reads parts of a repeated run as the first with a count, the others not listed', () => {
    let seen = 0;
    for (const b of sampleBuildings) {
      const cut = arrangementOf(b).parts.filter(
        (p) => p.kind !== 'court' && p.kind !== 'rear-yard'
      );
      const layout = layoutOf(b);
      const firsts = layout.parts.filter((p) => !('piece' in p) || p.piece === 0);
      const listed = layout.parts.flatMap((p) => ('repeat' in p && p.repeat ? [p.repeat] : []));
      seen += listed.length;
      const dropped = listed.reduce((sum, r) => sum + r.count - 1, 0);
      expect(firsts.length).toBe(cut.length - dropped);
      for (const r of listed) expect(r.gapM).toBeGreaterThanOrEqual(0);
      for (const p of layout.parts) {
        if ('on' in p && p.on !== null) expect(p.on).toBeLessThan(layout.parts.length);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('reads the court of a court building', () => {
    const lot = lotOf(cornerLot());
    const layout = layoutOf(buildingOn(lot, massingOf(courtBuilding(), lot.outer)));
    expect(layout.open.courts).toHaveLength(1);
    expect(layout.open.courts[0].widthM * layout.open.courts[0].depthM).toBeCloseTo(26 * 36, -1);
  });

  it('marks a court walled on every side enclosed, and one open at an end not', () => {
    const lot = lotOf(cornerLot());
    const closed = layoutOf(buildingOn(lot, massingOf(courtBuilding(), lot.outer)));
    expect(closed.open.courts[0].enclosed).toBe(true);
    const horseshoe: Box[] = courtBuilding().slice(0, 1).concat(courtBuilding().slice(2));
    const open = layoutOf(buildingOn(lot, massingOf(horseshoe, lot.outer)));
    expect(open.open.courts.length).toBeGreaterThan(0);
    expect(open.open.courts.every((c) => !c.enclosed)).toBe(true);
  });

  it('carries a tower position along its side as a share of the side', () => {
    const lot = lotOf(cornerLot());
    const parts = layoutOf(buildingOn(lot, massingOf(podiumOfTwo(), lot.outer))).parts;
    const tower = parts.find((p) => p.kind === 'tower') as PlatePart;
    expect(tower.centre.alongShare).toBeGreaterThan(0);
    expect(tower.centre.alongShare).toBeLessThan(1);
  });

  it('reads an outline for a band that is not its box, none for one that is', () => {
    expect((layoutOf(onRow([rect(0, 0, 7.6, 14)])).parts[0] as BandPart).outline).toBeUndefined();
    const lShape = layoutOf(
      onRow([
        [
          [0, 0],
          [7.6, 0],
          [7.6, 5],
          [3, 5],
          [3, 14],
          [0, 14]
        ]
      ])
    );
    const bandPart = lShape.parts[0] as BandPart;
    expect(bandPart.outline).toBeDefined();
    expect(bandPart.outline).toHaveLength(1);
    const points = bandPart.outline![0][0];
    let twice = 0;
    points.forEach((p, k) => {
      const q = points[(k + 1) % points.length];
      twice += p.alongShare * 7.6 * q.inM - q.alongShare * 7.6 * p.inM;
    });
    // the cut's street bar is the front 5 to 6 m of the L, not its box
    expect(Math.abs(twice) / 2).toBeLessThan(0.98 * 7.6 * bandPart.depthM);
  });

  it('reads a podium tower as a base and a tower standing on it', () => {
    const lot = lotOf(cornerLot());
    const parts = layoutOf(buildingOn(lot, massingOf(podiumOfTwo(), lot.outer))).parts;
    const tower = parts.find((p) => p.kind === 'tower') as PlatePart;
    expect(parts[tower.on!].kind).toBe('base');
    expect(tower.fromStory).toBe(3);
    expect(tower.widthM * tower.depthM).toBeCloseTo(400, -1);
  });

  it('reads two bays and a recess on the street face, with the pitch of the bays', () => {
    const front = layoutOf(bayBuilding()).flair.find((f) => f.side.role === 'front')!;
    expect(front.side.label).toBe('street');
    expect(front.features.filter((f) => f.kind !== 'jog').map((f) => f.kind)).toEqual([
      'projection',
      'recess',
      'projection'
    ]);
    expect(front.pitchM).toBeCloseTo(6.5, 1);
  });

  it('reads a flat box as no flair and caches by building', () => {
    const b = boxBuilding();
    expect(layoutOf(b).flair).toEqual([]);
    expect(layoutOf(b)).toBe(layoutOf(b));
  });

  it('reads every sample building with its floor and a side for every band part', () => {
    for (const b of sampleBuildings) {
      const layout = layoutOf(b);
      expect(layout.floorM2).toBe(floorAreaM2(b.massing));
      const roles = new Set(sidesOfSource(b).sides.map((s) => s.role));
      for (const p of layout.parts) if ('side' in p) expect(roles.has(p.side.role)).toBe(true);
    }
  });

  it('puts every band within its side: shares in 0 to 1 (a metre over), rear bars near the back', () => {
    const buildings = [...sampleBuildings, ...syntheticPopulation().buildings];
    let bands = 0;
    for (const b of buildings) {
      const layout = layoutOf(b);
      const lot = sidesOfSource(b);
      for (const p of layout.parts) {
        if (!('fromShare' in p)) continue;
        bands++;
        const side = sideOfRef(lot.sides, p.side)!;
        const slack = (1.1 * SIDE_END_TOLERANCE_M) / side.lengthM;
        expect(p.fromShare, `${b.id} ${p.kind}`).toBeGreaterThanOrEqual(-slack);
        expect(p.toShare, `${b.id} ${p.kind}`).toBeLessThanOrEqual(1 + slack);
        expect(p.fromShare).toBeLessThanOrEqual(p.toShare);
      }
      const yard = layout.open.rearYardM;
      if (yard !== null) expect(yard).toBeLessThan(Math.max(...b.lot.outer.map((q) => q[1])) + 1);
      // a court's box is cells, a cell past the lot's edge can be unplaced; 4715013's lot has 29 sides
      if (b.id !== '4715013') {
        for (const p of layout.parts) if ('unplaced' in p) expect(p.unplaced).toBe(0);
      }
    }
    expect(bands).toBeGreaterThan(20);
  });

  it('puts the rear bars of 4715013 against a back side, not 79 m in', () => {
    const b = sampleBuildings.find((x) => x.id === '4715013')!;
    for (const p of layoutOf(b).parts) {
      if (p.kind === 'rear-bar') expect(p.inM).toBeLessThan(15);
    }
  });

  it('names a side by its place among those of its label and role, from the front side', () => {
    const b = sampleBuildings.find((x) => x.id === '8707003')!;
    const lot = sidesOfSource(b);
    const same = lot.sides.filter((s) => s.label === 'side' && s.role === 'back');
    expect(same.length).toBeGreaterThan(1);
    const nths = layoutOf(b).parts.flatMap((p) => ('side' in p ? [p.side] : []));
    for (const ref of nths) expect(ref.nth).toBeGreaterThanOrEqual(0);
    const row = layoutOf(onRow([rect(0, 0, 7.6, 14)]));
    expect((row.parts[0] as BandPart).side.nth).toBe(0);
  });

  it('reads a face direction with no side of its role on the side that faces it most', () => {
    const lot = labelSides(lotOf(corneredTriangleLot()));
    const roles = new Set(lot.sides.map((s) => s.role));
    const missing = (['front', 'rear', 'left', 'right'] as const).find(
      (d) => !roles.has(d === 'rear' ? 'back' : d)
    )!;
    expect(missing).toBeDefined();
    const side = sideOfDirection(lot, missing);
    expect(lot.sides).toContain(side);
    const row = labelSides(lotOf(rowLot()));
    expect(sideOfDirection(row, 'front').role).toBe('front');
  });

  it('counts the vertices no side holds instead of dropping them', () => {
    const lot = labelSides(lotOf(rowLot()));
    const part = {
      index: 0,
      kind: 'street-bar',
      fromStory: 1,
      toStory: 3,
      stories: 3,
      change: 'kept',
      shape: [rect(100, 0, 107, 14)],
      box: { x0: 100, y0: 0, x1: 107, y1: 14 },
      facing: 'front',
      axis: 'x',
      on: null
    } as SourcePart;
    const placed = placeOf(lot, part);
    expect(placed.unplaced).toBe(4);
    expect(placed.fallback).toBe(true);
  });

  it('reads a part that runs past a side into pieces, and counts what no side holds, courts included', () => {
    let pieces = 0;
    for (const b of sampleBuildings) {
      const layout = layoutOf(b);
      pieces += layout.parts.filter((p) => 'piece' in p && p.piece > 0).length;
      const own = layout.parts.reduce((sum, p) => sum + ('unplaced' in p ? p.unplaced : 0), 0);
      expect(layout.unplaced).toBeGreaterThanOrEqual(own);
    }
    expect(pieces).toBeGreaterThan(0);
  });
  it('cuts a band that runs past a side into pieces that keep its floor', () => {
    // a front of two collinear sides, a 12 m street piece and an 8 m piece after it
    const lot = labelSides(lotOf(partStreetFrontLot(12)));
    expect(lot.sides.filter((s) => s.role === 'front')).toHaveLength(2);
    const bar = (shape: Ring) =>
      ({
        index: 0,
        kind: 'street-bar',
        fromStory: 1,
        toStory: 3,
        stories: 3,
        change: 'kept',
        shape: [shape],
        box: { x0: 0, y0: 0, x1: 20, y1: 6 },
        facing: 'front',
        axis: 'x',
        on: null
      }) as SourcePart;
    const pieces = readBands(lot, bar(rect(0, 0, 20, 6)), 'street-bar');
    expect(pieces).toHaveLength(2);
    const floor = pieces.reduce((sum, x) => sum + (x.toM - x.fromM) * x.band.depthM, 0);
    expect(floor / (20 * 6)).toBeCloseTo(1, 1);
    expect(Math.abs(floor / (20 * 6) - 1)).toBeLessThan(0.02);
    for (const x of pieces) expect(x.toM - x.fromM).toBeGreaterThanOrEqual(0.5);
    // a bar that overhangs a side's end by two vertices keeps its ground on the next side
    const overhang = readBands(lot, bar(rect(0, 0, 14, 6)), 'street-bar');
    const kept = overhang.reduce((sum, x) => sum + (x.toM - x.fromM) * x.band.depthM, 0);
    expect(Math.abs(kept / (14 * 6) - 1)).toBeLessThan(0.02);
  });

  it('keeps the count of vertices a sliver part could not place', () => {
    const lot = labelSides(lotOf(rowLot()));
    const sliver = {
      index: 0,
      kind: 'street-bar',
      fromStory: 1,
      toStory: 2,
      stories: 2,
      change: 'kept',
      shape: [rect(-6, 0, 3, 0.05)],
      box: { x0: -6, y0: 0, x1: 3, y1: 0.05 },
      facing: 'front',
      axis: 'x',
      on: null
    } as SourcePart;
    const read = readBandsCounted(lot, sliver, 'street-bar');
    expect(read.pieces).toHaveLength(0);
    expect(read.lost).toBeGreaterThan(0);
  });

  it('counts a court or plate vertex once in the layout total', () => {
    for (const b of sampleBuildings) {
      const layout = layoutOf(b);
      const lot = sidesOfSource(b);
      const own = layout.parts.reduce((sum, p) => sum + ('unplaced' in p ? p.unplaced : 0), 0);
      const courts = arrangementOf(b)
        .parts.filter((p) => p.kind === 'court')
        .reduce((sum, p) => sum + placeOf(lot, p).unplaced, 0);
      expect(layout.unplaced).toBe(own + courts);
    }
  });
  it('keeps every band within its side along, on a chamfered front and on the samples', () => {
    const outer: Ring = [
      [0, 0],
      [40, 0],
      [46, 6],
      [46, 30],
      [0, 30]
    ];
    const lot = labelSides(
      lotOf({
        id: 'chamfered',
        outer,
        rings: [outer],
        areaM2: 1250,
        streetSides: [true, true, false, false, false]
      })
    );
    const part = {
      index: 0,
      kind: 'deep-block',
      fromStory: 1,
      toStory: 3,
      stories: 3,
      change: 'kept',
      shape: [outer],
      box: { x0: 0, y0: 0, x1: 46, y1: 30 },
      facing: null,
      axis: 'x',
      on: null
    } as SourcePart;
    for (const x of readBands(lot, part, 'deep-block')) {
      const length = sideOfRef(lot.sides, x.band.side)!.lengthM;
      expect(x.fromM).toBeGreaterThanOrEqual(-1.1);
      expect(x.toM).toBeLessThanOrEqual(length + 1.1);
    }
    for (const b of [...sampleBuildings, ...syntheticPopulation().buildings]) {
      const sides = sidesOfSource(b).sides;
      for (const p of layoutOf(b).parts) {
        if (!('fromEndM' in p)) continue;
        expect(p.fromEndM, `${b.id} ${p.kind}`).toBeGreaterThanOrEqual(-1.1);
        expect(p.toEndM, `${b.id} ${p.kind}`).toBeGreaterThanOrEqual(-1.1);
        expect(sideOfRef(sides, p.side)).toBeDefined();
      }
    }
  });

  it('keeps the ground of a split part: the rebuilt pieces are within 10% of it', () => {
    const rebuilt = (lot: LabelledLot, p: BandPart): Ring[] => {
      const side = sideOfRef(lot.sides, p.side)!;
      if (p.outline) return outlineGround(side, p.outline);
      return band(lot, side, {
        fromM: p.fromEndM,
        toM: side.lengthM - p.toEndM,
        inM: p.inM,
        depthM: p.depthM
      });
    };
    const check = (lot: LabelledLot, part: SourcePart): boolean => {
      const pieces = readBands(lot, part, 'street-bar');
      if (pieces.length < 2) return false;
      const ground = intersect(region(part.shape), lot.lot.rings);
      const union_ = union(...pieces.map((x) => rebuilt(lot, x.band)));
      expect(Math.abs(area(intersect(union_, lot.lot.rings)) / area(ground) - 1)).toBeLessThan(0.1);
      return true;
    };
    const front = labelSides(lotOf(partStreetFrontLot(12)));
    const bar = {
      index: 0,
      kind: 'street-bar',
      fromStory: 1,
      toStory: 3,
      stories: 3,
      change: 'kept',
      shape: [rect(0, 0, 20, 6)],
      box: { x0: 0, y0: 0, x1: 20, y1: 6 },
      facing: 'front',
      axis: 'x',
      on: null
    } as SourcePart;
    expect(check(front, bar)).toBe(true);
    let splits = 0;
    for (const b of [...sampleBuildings, ...syntheticPopulation().buildings]) {
      const lot = sidesOfSource(b);
      for (const part of arrangementOf(b).parts) {
        if (
          !part.shape.length ||
          ['court', 'rear-yard', 'base', 'tower', 'stepped-top'].includes(part.kind)
        )
          continue;
        if (check(lot, part)) splits++;
      }
    }
    expect(splits).toBeGreaterThan(0);
  });

  it('reads a base that wraps a court with its outline, and an L-shaped tower with its', () => {
    const lot = lotOf(cornerLot());
    const u: Box[] = [
      { ring: rect(0, 0, 50, 12), baseM: 0, topM: 2 * STORY_M },
      { ring: rect(0, 12, 12, 60), baseM: 0, topM: 2 * STORY_M },
      { ring: rect(38, 12, 50, 60), baseM: 0, topM: 2 * STORY_M },
      { ring: rect(14, 0, 34, 12), baseM: 2 * STORY_M, topM: 60 }
    ];
    const bases = layoutOf(buildingOn(lot, massingOf(u, lot.outer))).parts.filter(
      (p) => p.kind === 'base'
    ) as BasePart[];
    expect(bases).toHaveLength(1);
    expect(bases[0].side.role).toBeDefined();
    expect(bases[0].outline).toBeDefined();
    const flat = layoutOf(buildingOn(lot, massingOf(podiumOfTwo(), lot.outer))).parts.filter(
      (p) => p.kind === 'base'
    ) as BasePart[];
    expect(flat[0].outline).toBeUndefined();
    const ell: Box[] = [
      { ring: null, baseM: 0, topM: 2 * STORY_M },
      {
        ring: [
          [10, 10],
          [40, 10],
          [40, 20],
          [20, 20],
          [20, 40],
          [10, 40]
        ],
        baseM: 2 * STORY_M,
        topM: 60
      }
    ];
    const tower = layoutOf(buildingOn(lot, massingOf(ell, lot.outer))).parts.find(
      (p) => p.kind === 'tower'
    ) as PlatePart;
    expect(tower.outline).toBeDefined();
    const plain = layoutOf(buildingOn(lot, massingOf(podiumOfTwo(), lot.outer))).parts.find(
      (p) => p.kind === 'tower'
    ) as PlatePart;
    expect(plain.outline).toBeUndefined();
  });
  it('reads every outline within 2% of the ground of its piece, every block and hole kept', () => {
    const fixtureLots = Object.values(fixtures).flatMap((value) => {
      if (typeof value !== 'function' || value.length !== 0) return [];
      const made = (value as () => unknown)();
      if (!made || typeof made !== 'object' || !('outer' in made) || !('streetSides' in made)) {
        return [];
      }
      const lot = lotOf(made as FixtureLot);
      return lot.outer.every((p) => p[0] >= 0 && p[1] >= 0) ? [lot] : [];
    });
    const corner = lotOf(cornerLot());
    const buildings = [
      ...sampleBuildings,
      ...syntheticPopulation().buildings,
      ...fixtureLots.map((lot) =>
        buildingOn(lot, { columns: [{ rings: [lot.outer], topM: three }] })
      ),
      buildingOn(corner, massingOf(courtBuilding(), corner.outer)),
      buildingOn(corner, massingOf(podiumTower(), corner.outer)),
      fourBlocks()
    ];
    let outlines = 0;
    let polygonsSeen = 0;
    const check = (
      id: string,
      lot: LabelledLot,
      part: BandPart | BasePart | PlatePart,
      m2: number
    ) => {
      if (!part.outline) return;
      outlines++;
      polygonsSeen += part.outline.length;
      const side = sideOfRef(lot.sides, part.side)!;
      const read = area(outlineGround(side, part.outline));
      expect(Math.abs(read / m2 - 1), `${id} ${part.kind} ${read} of ${m2}`).toBeLessThan(0.02);
    };
    for (const b of buildings) {
      const lot = sidesOfSource(b);
      for (const part of arrangementOf(b).parts) {
        if (!part.shape.length || part.kind === 'court' || part.kind === 'rear-yard') continue;
        const ground = area(intersect(region(part.shape), lot.lot.rings));
        if (part.kind === 'base') check(b.id, lot, readBase(lot, part), ground);
        else if (part.kind === 'tower' || part.kind === 'stepped-top') {
          check(b.id, lot, readPlate(lot, part, part.kind), ground);
        } else {
          const kind = (
            ['street-bar', 'rear-bar', 'side-wing'].includes(part.kind) ? part.kind : 'deep-block'
          ) as BandPart['kind'];
          for (const x of readBands(lot, part, kind)) check(b.id, lot, x.band, x.groundM2);
        }
      }
    }
    expect(outlines).toBeGreaterThan(50);
    expect(polygonsSeen).toBeGreaterThan(outlines);
  });

  it('reads a base of four separate blocks as an outline of four polygons', () => {
    const base = layoutOf(fourBlocks()).parts.find((p) => p.kind === 'base') as BasePart;
    expect(base.outline).toHaveLength(4);
    for (const [outer, ...holes] of base.outline!) {
      expect(outer.length).toBeGreaterThanOrEqual(4);
      expect(holes).toEqual([]);
    }
  });

  it('simplifies outlines at a quarter metre', () => {
    expect(OUTLINE_SIMPLIFY_M).toBe(0.25);
  });

  it('reads the steps of a part whose columns stop below its top', () => {
    const outer = rect(0, 0, 30, 40);
    const lot = lotOf({
      id: 'three',
      outer,
      rings: [outer],
      areaM2: 1200,
      streetSides: [true, false, false, false]
    });
    const b = buildingOn(lot, {
      columns: [9, 11, 14].map((n, k) => ({
        rings: [rect(10 * k, 0, 10 * k + 10, 18)],
        topM: n * STORY_M + 1.2
      }))
    });
    const part = layoutOf(b).parts[0] as PlatePart;
    expect(part.stories).toBe(14);
    const sides = sidesOfSource(b);
    const side = sideOfRef(sides.sides, part.side)!;
    const steps = [...(part.steps ?? [])].sort((p, q) => p.stories - q.stories);
    expect(steps.map((x) => x.stories)).toEqual([9, 11]);
    for (const step of steps) {
      expect(Math.abs(area(outlineGround(side, step.outline)) / 180 - 1)).toBeLessThan(0.02);
    }
    expect((layoutOf(onRow([rect(0, 0, 7.6, 14)])).parts[0] as BandPart).steps).toBeUndefined();
  });

  it('keeps every copy of a repeat as read', () => {
    let seen = 0;
    for (const b of [...sampleBuildings, ...syntheticPopulation().buildings]) {
      for (const p of layoutOf(b).parts) {
        if (!('repeat' in p) || !p.repeat) continue;
        seen++;
        expect(p.repeat.copies).toHaveLength(p.repeat.count);
        expect(p.repeat.sideM).toBeGreaterThan(0);
        expect(p.repeat.copies![0].fromShare).toBe(p.fromShare);
        const froms = p.repeat.copies!.map((c) => c.fromShare);
        expect(froms).toEqual([...froms].sort((x, y) => x - y));
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  const barOf = (shape: Ring, facing: SourcePart['facing'], kind = 'street-bar'): SourcePart =>
    ({
      index: 0,
      kind,
      fromStory: 1,
      toStory: 3,
      stories: 3,
      change: 'kept',
      shape: [shape],
      box: {
        x0: Math.min(...shape.map((p) => p[0])),
        y0: Math.min(...shape.map((p) => p[1])),
        x1: Math.max(...shape.map((p) => p[0])),
        y1: Math.max(...shape.map((p) => p[1]))
      },
      facing,
      axis: 'x',
      on: null
    }) as SourcePart;

  it('keeps a row house 6 m wide and 17 m deep on its 7.6 m front, not on a side wall', () => {
    const lot = labelSides(lotOf(rowLot()));
    const pieces = readBands(lot, barOf(rect(0, 0, 6, 17.1), 'front'), 'street-bar');
    expect(pieces).toHaveLength(1);
    expect(pieces[0].band.side).toEqual({ label: 'street', role: 'front', nth: 0 });
    expect(pieces[0].band.depthM).toBeCloseTo(17.1, 1);
  });

  it('reads a corner building bar that runs along the flank street on that street', () => {
    const lot = labelSides(lotOf(cornerLot()));
    const pieces = readBands(lot, barOf(rect(0, 0, 10, 50), 'front'), 'street-bar');
    expect(pieces[0].band.side).toEqual({ label: 'street', role: 'left', nth: 0 });
    expect(pieces[0].toM - pieces[0].fromM).toBeCloseTo(50, 0);
    expect(pieces[0].band.depthM).toBeCloseTo(10, 0);
  });

  it('keeps a near-square shed at the back line on the back', () => {
    const lot = labelSides(lotOf(rowLot()));
    const pieces = readBands(lot, barOf(rect(0, 25.9, 4.1, 30.5), null, 'rear-bar'), 'rear-bar');
    expect(pieces[0].band.side.role).toBe('back');
  });

  it('reads no street bar on a side labelled side, on any fixture', () => {
    const fixtureLots = Object.values(fixtures).flatMap((value) => {
      if (typeof value !== 'function' || value.length !== 0) return [];
      const made = (value as () => unknown)();
      if (!made || typeof made !== 'object' || !('outer' in made) || !('streetSides' in made)) {
        return [];
      }
      const lot = lotOf(made as FixtureLot);
      // the cut needs a lot in its frame's first quadrant
      return lot.outer.every((p) => p[0] >= 0 && p[1] >= 0) ? [lot] : [];
    });
    const buildings = [
      ...sampleBuildings,
      ...syntheticPopulation().buildings,
      ...fixtureLots.map((lot) =>
        buildingOn(lot, { columns: [{ rings: [lot.outer], topM: three }] })
      )
    ];
    let bars = 0;
    const onSideWalls: string[] = [];
    for (const b of buildings) {
      const lot = sidesOfSource(b);
      for (const part of arrangementOf(b).parts) {
        if (part.kind !== 'street-bar' || !part.shape.length) continue;
        const pieces = readBands(lot, part, 'street-bar');
        if (!pieces.length) continue;
        bars++;
        if (pieces[0].band.side.label === 'side') onSideWalls.push(`${b.id} ${part.index}`);
      }
    }
    expect(bars).toBeGreaterThan(20);
    // 8707003's bar stands against the 10.7 m side wall that continues its 25 m back street side,
    // 2.3 m past that street side's end: no street side holds a vertex of it
    expect(onSideWalls).toEqual(['8707003 0']);
  });

  it('reads a front bar that is within a setback of two streets along the front, not as a deep left wing', () => {
    // lot 7310001 of the population: a 128 m square of four street sides; its bar 48 by 10 m at
    // the front left corner has facing left (its box is 2.7 m from the left side, 3.4 from the front)
    const outer: Ring = [
      [1.7, 1.8],
      [129.7, 1.2],
      [130.4, 130.8],
      [2.4, 130.6]
    ];
    const lot = labelSides(
      lotOf({
        id: 'q',
        outer,
        rings: [outer],
        areaM2: 16000,
        streetSides: [true, true, true, true]
      })
    );
    const shape: Ring = [
      [48.1, 9.06],
      [50.24, 9.07],
      [50.24, 13],
      [42.44, 13],
      [42.44, 10.67],
      [34.98, 10.68],
      [34.98, 13],
      [17.89, 13],
      [17.89, 10.98],
      [10.63, 10.98],
      [10.63, 13],
      [2.73, 13],
      [2.73, 3.59],
      [20.39, 3.59],
      [20.39, 10.14],
      [32.35, 10.3],
      [32.35, 3.4],
      [48.11, 3.4]
    ];
    const part = {
      index: 0,
      kind: 'street-bar',
      fromStory: 1,
      toStory: 3,
      stories: 3,
      change: 'kept',
      shape: [shape],
      box: { x0: 2.7, y0: 3.4, x1: 50.24, y1: 13 },
      facing: 'left',
      axis: 'x',
      on: null
    } as SourcePart;
    const pieces = readBands(lot, part, 'street-bar');
    expect(pieces).toHaveLength(1);
    expect(pieces[0].band.side.role).toBe('front');
    expect(pieces[0].toM - pieces[0].fromM).toBeGreaterThan(46);
    expect(pieces[0].toM - pieces[0].fromM).toBeLessThan(50);
    expect(pieces[0].band.depthM).toBeLessThan(11);
  });
});

describe('the source lot on a layout', () => {
  it("records the lot's depth and the length of every side it references, nothing more", () => {
    for (const b of sampleBuildings) {
      const layout = layoutOf(b);
      const lot = sidesOfSource(b);
      expect(layout.source, b.id).toBeDefined();
      expect(Object.keys(layout.source!).sort()).toEqual(['depthM', 'sideLengthsM']);
      expect(layout.source!.depthM).toBe(lotDepthM(lot));
      const refs = [...layout.parts.map((p) => p.side), ...layout.open.courts.map((c) => c.side)];
      expect(Object.keys(layout.source!.sideLengthsM).sort()).toEqual(
        [...new Set(refs.map(sideKey))].sort()
      );
      for (const ref of refs) {
        expect(layout.source!.sideLengthsM[sideKey(ref)]).toBe(sideOfRef(lot.sides, ref)!.lengthM);
      }
    }
  });
});
