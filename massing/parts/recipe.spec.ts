import { describe, expect, it } from 'vitest';
import { rasterize } from '../geom/grid';
import { simplifyToDetail, STORY_M, type Massing } from '../geom/massing';
import type { Lot } from '../population/types';
import { cornerLot, courtBuilding, lotOf, rect } from '../test/fixtures';
import { cutParts } from './cut';
import { recipeOf } from './recipe';

const gridOf = (b: { massing: Massing; lot: Lot }) =>
  rasterize(simplifyToDetail(b.massing), b.lot.outer, b.lot.streetSides);

const podiumLot = lotOf({
  id: 'podium',
  outer: rect(0, 0, 40, 40),
  rings: [rect(0, 0, 40, 40)],
  areaM2: 1600,
  streetSides: [true, false, false, false]
});
const podium = {
  lot: podiumLot,
  massing: {
    columns: [
      { rings: [rect(10, 10, 30, 30)], topM: 15 * STORY_M },
      { rings: [rect(0, 0, 40, 40)], topM: 2 * STORY_M }
    ]
  }
};

describe('recipeOf', () => {
  it('writes a recipe by level', () => {
    const cut = cutParts(gridOf(podium), podium.lot);
    expect(recipeOf(cut)).toMatch(/^L1-2: base/);
    expect(recipeOf(cut)).toBe('L1-2: base | L3-15: tower');
  });

  it('counts like parts on one level and puts open ground last', () => {
    const lot = lotOf(cornerLot());
    const massing = {
      columns: courtBuilding().map((b) => ({ rings: [b.ring!], topM: 5 * STORY_M }))
    };
    const cut = cutParts(gridOf({ lot, massing }), lot);
    expect(recipeOf(cut)).toBe('L1-5: street-bar×2, side-wing, rear-bar | ground: court');
  });

  it('writes an empty building as nothing built', () => {
    const lot = lotOf(cornerLot());
    const cut = cutParts(gridOf({ lot, massing: { columns: [] } }), lot);
    expect(recipeOf(cut)).toMatch(/^nothing built/);
  });
});
