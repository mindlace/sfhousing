import { describe, expect, it } from 'vitest';
import { STORY_M, type Massing } from '../geom/massing';
import type { Lot } from '../population/types';
import { cornerLot, courtBuilding, lotOf, rect, rowLot } from '../test/fixtures';
import { measureBuilding } from './index';
import { PART_MEASURE_IDS } from './registry';
import { MEASURES } from './registry';

const podiumLot = lotOf({
  id: 'podium',
  outer: rect(0, 0, 40, 40),
  rings: [rect(0, 0, 40, 40)],
  areaM2: 1600,
  streetSides: [true, false, false, false]
});
const podium: Massing = {
  columns: [
    { rings: [rect(10, 10, 30, 30)], topM: 15 * STORY_M },
    { rings: [rect(0, 0, 40, 40)], topM: 2 * STORY_M }
  ]
};
const perimeter: Massing = {
  columns: courtBuilding().map((b) => ({ rings: [b.ring!], topM: 5 * STORY_M }))
};

describe('the part measures', () => {
  it('adds street bar depth, wing width, base height, tower plate and court width as part measures', () => {
    expect([...PART_MEASURE_IDS]).toEqual([
      'streetBarDepth',
      'wingWidth',
      'baseHeight',
      'towerPlate',
      'courtWidth'
    ]);
    const defs = MEASURES.filter((m) => m.kind === 'part');
    expect(defs.map((m) => [m.id, m.damage, m.size])).toEqual([
      ['streetBarDepth', 'street', false],
      ['wingWidth', undefined, false],
      ['baseHeight', 'roof', false],
      ['towerPlate', undefined, false],
      ['courtWidth', 'court', false]
    ]);
    const block = measureBuilding(perimeter, lotOf(cornerLot()) as Lot, 40);
    expect([
      block.streetBarDepth,
      block.wingWidth,
      block.baseHeight,
      block.towerPlate,
      block.courtWidth
    ]).toEqual([12, 12, 0, 0, 26]);
    const tower = measureBuilding(podium, podiumLot, 80);
    expect([tower.streetBarDepth, tower.wingWidth, tower.baseHeight, tower.towerPlate]).toEqual([
      0, 0, 2, 400
    ]);
    expect(tower.courtWidth).toBe(0);
  });

  it('reads no homes: the same building with other homes measures the same parts', () => {
    const lot = lotOf(rowLot());
    const house: Massing = { columns: [{ rings: [rect(0, 0, 7.6, 20)], topM: 3 * STORY_M }] };
    const few = measureBuilding(house, lot, 2);
    const many = measureBuilding(house, lot, 200);
    for (const id of PART_MEASURE_IDS) expect(few[id]).toBe(many[id]);
    expect(few.streetBarDepth).toBe(20);
  });

  it('words each part measure', () => {
    const words = Object.fromEntries(MEASURES.map((m) => [m.id, m.words]));
    expect(words.streetBarDepth(12)).toBe('has a street bar 12 m deep');
    expect(words.wingWidth(0)).toBe('has no side wing');
    expect(words.wingWidth(9)).toBe('has side wings 9 m wide');
    expect(words.baseHeight(2)).toBe('stands on a base of 2 stories');
    expect(words.towerPlate(400)).toBe('carries a tower of 400 m² a floor');
    expect(words.courtWidth(26)).toBe('opens on a court 26 m wide');
  });
});
