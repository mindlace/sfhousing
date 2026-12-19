import { describe, expect, it } from 'vitest';
import { labelSides } from '../sides/label';
import type { Lot } from '../population/types';
import type { LabelledLot, Side } from '../sides/types';
import * as fixtures from '../test/fixtures';
import { lotOf, syntheticPopulation, type FixtureLot } from '../test/fixtures';
import { lotDepthM, refOfSide, sideKey, sideOfRef } from './sides-ref';

/** Every fixture lot that takes no argument, and the synthetic population's lots. */
const lots = (): LabelledLot[] => {
  const out: LabelledLot[] = [];
  for (const value of Object.values(fixtures)) {
    if (typeof value !== 'function' || value.length !== 0) continue;
    const made = (value as () => unknown)();
    if (made && typeof made === 'object' && 'outer' in made && 'streetSides' in made) {
      out.push(labelSides(lotOf(made as FixtureLot)));
    }
  }
  for (const b of syntheticPopulation().buildings) out.push(labelSides(b.lot));
  return out;
};

describe('side references', () => {
  it('resolves the reference of every side of every fixture lot to that side', () => {
    const all = lots();
    expect(all.length).toBeGreaterThan(30);
    for (const lot of all) {
      for (const side of lot.sides) {
        expect(sideOfRef(lot.sides, refOfSide(lot.sides, side))).toBe(side);
      }
    }
  });

  it('counts nth round the ring from the first front side', () => {
    const lot = labelSides(lotOf(fixtures.cornerLot()));
    const front = lot.sides.find((s) => s.role === 'front')!;
    expect(refOfSide(lot.sides, front).nth).toBe(0);
  });

  it('gives the same references for the same sides whatever vertex the ring starts at', () => {
    const middle = (s: Side): [number, number, number] => {
      const [a, z] = [s.path[0], s.path[s.path.length - 1]];
      return [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2, s.lengthM];
    };
    const same = (s: Side, t: Side): boolean => {
      const [m, n] = [middle(s), middle(t)];
      return Math.hypot(m[0] - n[0], m[1] - n[1]) < 0.01 && Math.abs(m[2] - n[2]) < 0.01;
    };
    let compared = 0;
    for (const lot of lots()) {
      const base: Lot = lot.lot;
      const n = base.outer.length;
      for (let k = 1; k < n; k++) {
        const turned = labelSides({
          ...base,
          outer: [...base.outer.slice(k), ...base.outer.slice(0, k)],
          streetSides: [...base.streetSides.slice(k), ...base.streetSides.slice(0, k)]
        });
        for (const side of lot.sides) {
          const twin = turned.sides.find((t) => same(side, t));
          if (!twin) continue;
          compared++;
          expect(refOfSide(turned.sides, twin), `${base.id} start ${k}`).toEqual(
            refOfSide(lot.sides, side)
          );
        }
      }
    }
    expect(compared).toBeGreaterThan(1000);
  });

  it('takes the last side of the label and role when there are fewer, none when there is none', () => {
    const lot = labelSides(lotOf(fixtures.rowLot()));
    const street = lot.sides.find((s) => s.label === 'street')!;
    expect(sideOfRef(lot.sides, { label: 'street', role: 'front', nth: 9 })).toBe(street);
    expect(sideOfRef(lot.sides, { label: 'rear', role: 'front', nth: 0 })).toBeUndefined();
  });

  it('measures a lot front to back from its first front side', () => {
    expect(lotDepthM(labelSides(lotOf(fixtures.rowLot())))).toBeCloseTo(30.5, 6);
    expect(lotDepthM(labelSides(lotOf(fixtures.wideRowLot(), 30)))).toBeCloseTo(30, 6);
    expect(sideKey({ label: 'street', role: 'front', nth: 1 })).toBe('street|front|1');
  });
});
