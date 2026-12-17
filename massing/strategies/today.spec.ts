import { describe, expect, it } from 'vitest';
import { generateForm } from '../../src/lib/generator/forms';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { candidatesOf } from '../../src/lib/sim/choice/options';
import { checkSolids, staircaseRuns } from '../geom/clean';
import { toFrame } from '../geom/frame';
import { area, region, union } from '../geom/rings';
import type { Library } from '../judge/library';
import type { RealBuilding } from '../population/types';
import sample from '../test/sample.json';
import { lotOf, rect, skewLot, wedgeLot } from '../test/fixtures';
import { chooseOption, nearestOptions, parcelRecordOf, today } from './today';

const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;
const sampleBuilding = (id: string): RealBuilding => buildings.find((b) => b.id === id)!;
/** Today's generator reads nothing from the library. */
const library = {} as Library;
const squareLot = () =>
  lotOf({
    id: 'square',
    outer: rect(0, 0, 40, 40),
    rings: [rect(0, 0, 40, 40)],
    areaM2: 1600,
    streetSides: [true, false, false, false]
  });

describe("today's generator", () => {
  it('puts the lot in local metres about its label point, eligible and empty', () => {
    const lot = lotOf(skewLot(), 30);
    const rec = parcelRecordOf(lot);
    expect(rec).toMatchObject({
      id: 'skew',
      labelPoint: [-122.42, 37.77],
      eligible: true,
      existingUnits: 0,
      existingFloorAreaM2: 0,
      existingHeightM: 0
    });
    expect(rec.polygon).toHaveLength(1);
    // each corner back in the frame lands on the lot's corner, to the centimetre
    const back = rec.polygon[0].map(([x, y]) =>
      toFrame(lot.frame, [x + lot.label7131[0], y + lot.label7131[1]])
    );
    const corners = lot.outer.map((p) =>
      back.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01)
    );
    expect(corners).toEqual([true, true, true, true]);
    expect(rec.areaM2).toBeCloseTo(1400, 1);
  });

  it('masses a sample lot with the real generator and drops roof accents', () => {
    const b = sampleBuilding('0617005');
    const homes = 25;
    const option = chooseOption(b.lot, homes, 1)!;
    const generated = generateForm(
      parcelRecordOf(b.lot),
      option.form,
      option.stories,
      fnv1a32(b.lot.id)
    )!;
    const roof = generated.building.parts.filter((p) => p.role === 'roof');
    const occupied = generated.building.parts.filter((p) => p.role === 'occupied');
    // the test bites only where the generator puts accents on the roof
    expect(roof.length).toBeGreaterThan(0);
    const out = today.run({ lot: b.lot, homes, seed: 1, library })!;
    expect(out.sources).toEqual([]);
    const tops = new Set(occupied.map((p) => p.topM));
    for (const solid of out.solids) expect(tops.has(solid.topM)).toBe(true);
    const highest = Math.max(...out.solids.map((s) => s.topM));
    expect(highest).toBe(Math.max(...occupied.map((p) => p.topM)));
    expect(highest).toBeLessThan(Math.max(...roof.map((p) => p.topM)));
  });

  it('lets the seed pick among the options nearest the homes wanted', () => {
    const lot = squareLot();
    const options = candidatesOf(parcelRecordOf(lot), fnv1a32(lot.id));
    // nearest by log homes: within log 1.1 of the closest option's distance
    const distance = (homes: number) => Math.abs(Math.log(homes) - Math.log(60));
    const closest = Math.min(...options.map((o) => distance(o.homes)));
    const near = options.filter((o) => distance(o.homes) <= closest + Math.log(1.1));
    expect(nearestOptions(options, 60)).toEqual(near);
    const forms = new Set<string>();
    for (let seed = 0; seed < 50; seed++) {
      const pick = chooseOption(lot, 60, seed)!;
      expect(near).toContainEqual(pick);
      forms.add(pick.form);
    }
    expect(forms.size).toBeGreaterThan(1);
  });

  it('gives the same building for the same lot, homes and seed', () => {
    const lot = lotOf(wedgeLot(), 12);
    const first = today.run({ lot, homes: 40, seed: 9, library });
    const again = today.run({ lot, homes: 40, seed: 9, library });
    expect(first).not.toBeNull();
    expect(again).toEqual(first);
  });

  it('returns solids inside the lot, supported, with no staircase', () => {
    for (const [fixture, homes] of [
      [skewLot(), 30],
      [wedgeLot(), 40],
      [skewLot(), 8]
    ] as const)
      for (const angle of [0, 27, 133]) {
        const lot = lotOf(fixture, angle);
        const out = today.run({ lot, homes, seed: 3, library })!;
        expect(out.solids.length).toBeGreaterThan(0);
        expect(checkSolids(out.solids, lot.rings)).toEqual({
          outsideLot: 0,
          overlapping: 0,
          unsupported: 0
        });
        expect(out.solids.reduce((s, solid) => s + staircaseRuns(solid.ring), 0)).toBe(0);
        // the building stands on the lot, not beside it: the frame round trip is right
        const ground = union(...out.solids.map((s) => region([s.ring])));
        expect(area(ground)).toBeGreaterThan(0.3 * lot.areaM2);
      }
  });

  it('returns nothing on a lot too small to hold a building', () => {
    const lot = lotOf({
      id: 'sliver',
      outer: rect(0, 0, 2, 3),
      rings: [rect(0, 0, 2, 3)],
      areaM2: 6,
      streetSides: [true, false, false, false]
    });
    expect(today.run({ lot, homes: 2, seed: 0, library })).toBeNull();
  });
});
