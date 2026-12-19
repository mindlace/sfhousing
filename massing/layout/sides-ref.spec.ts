import { describe, expect, it } from 'vitest';
import { labelSides } from '../sides/label';
import type { LabelledLot } from '../sides/types';
import * as fixtures from '../test/fixtures';
import { lotOf, syntheticPopulation, type FixtureLot } from '../test/fixtures';
import { refOfSide, sideOfRef } from './sides-ref';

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

  it('takes the last side of the label and role when there are fewer, none when there is none', () => {
    const lot = labelSides(lotOf(fixtures.rowLot()));
    const street = lot.sides.find((s) => s.label === 'street')!;
    expect(sideOfRef(lot.sides, { label: 'street', role: 'front', nth: 9 })).toBe(street);
    expect(sideOfRef(lot.sides, { label: 'rear', role: 'front', nth: 0 })).toBeUndefined();
  });
});
