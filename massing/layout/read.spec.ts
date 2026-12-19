import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { floorAreaM2, STORY_M, type Box } from '../geom/massing';
import type { RealBuilding } from '../population/types';
import sample from '../test/sample.json';
import { arrangementOf } from '../strategies/part-shapes';
import {
  bayBuilding,
  boxBuilding,
  buildingOn,
  cornerLot,
  courtBuilding,
  lotOf,
  podiumTower,
  rect,
  rowLot
} from '../test/fixtures';
import type { BandPart, PlatePart } from './types';
import { layoutOf, sidesOfSource } from './read';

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

describe('layoutOf', () => {
  it('reads a row house as a street bar 14 m deep along the whole front', () => {
    const layout = layoutOf(onRow([rect(0, 0, 7.6, 14)]));
    const bar = layout.parts[0] as BandPart;
    expect(bar.kind).toBe('street-bar');
    expect(bar.side).toEqual({ label: 'street', role: 'front' });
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
      const kinds = layoutOf(b).parts.map((p) => p.kind);
      expect(kinds.every((k) => (k as string) !== 'other' && (k as string) !== 'court')).toBe(true);
      expect(kinds.every((k) => (k as string) !== 'rear-yard')).toBe(true);
      expect(kinds.length).toBeLessThanOrEqual(cut.length);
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
    expect(layout.parts).toHaveLength(cut.length);
  });

  it('reads parts of a repeated run as the first with a count, the others not listed', () => {
    let seen = 0;
    for (const b of sampleBuildings) {
      const cut = arrangementOf(b).parts.filter(
        (p) => p.kind !== 'court' && p.kind !== 'rear-yard'
      );
      const layout = layoutOf(b);
      const listed = layout.parts.flatMap((p) => ('repeat' in p && p.repeat ? [p.repeat] : []));
      seen += listed.length;
      const dropped = listed.reduce((sum, r) => sum + r.count - 1, 0);
      expect(layout.parts.length).toBe(cut.length - dropped);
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
});
