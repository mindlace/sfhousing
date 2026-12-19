import { describe, expect, it } from 'vitest';
import {
  bentLot,
  cornerLot,
  curvedLot,
  fallbackLot,
  flagLot,
  flatironLot,
  lotOf,
  repeatedPointLot,
  rowLot,
  throughLot
} from '../test/fixtures';
import { labelSides } from './label';
import { patternOf } from './patterns';

const labelsOf = (fixture: Parameters<typeof lotOf>[0]) =>
  labelSides(lotOf(fixture)).sides.map((s) => s.label);
const rolesOf = (fixture: Parameters<typeof lotOf>[0]) =>
  labelSides(lotOf(fixture)).sides.map((s) => s.role);

describe('labelSides', () => {
  it('labels a row lot street, side, rear, side', () => {
    expect(labelsOf(rowLot())).toEqual(['street', 'side', 'rear', 'side']);
    expect(rolesOf(rowLot())).toEqual(['front', 'right', 'back', 'left']);
  });

  it('gives a corner lot two street sides and a through lot no rear', () => {
    expect(labelsOf(cornerLot()).filter((l) => l === 'street')).toHaveLength(2);
    expect(labelsOf(throughLot())).not.toContain('rear');
  });

  it('keeps a curved frontage one street side of many edges', () => {
    const sides = labelSides(lotOf(curvedLot())).sides.filter((s) => s.label === 'street');
    expect(sides).toHaveLength(1);
    expect(sides[0].edges.length).toBeGreaterThan(5);
  });

  it('keeps a 40 degree bend in one side and cuts a 60 degree one', () => {
    const sidesOf = (deg: number) =>
      labelSides(lotOf(bentLot(deg))).sides.filter((s) => s.label === 'side');
    expect(sidesOf(40)).toHaveLength(2);
    expect(sidesOf(60)).toHaveLength(3);
  });

  it('labels a flatiron lot with one street side and no rear facing the street', () => {
    const { sides } = labelSides(lotOf(flatironLot()));
    expect(sides.filter((s) => s.label === 'street')).toHaveLength(1);
    expect(sides.every((s) => s.label !== 'rear' || s.role === 'back')).toBe(true);
  });

  it('labels every edge of a fallback, a flag lot and a ring with a repeated point', () => {
    for (const lot of [fallbackLot(), lotOf(flagLot()), repeatedPointLot()]) {
      const { sides } = labelSides(lot);
      expect(sides.flatMap((s) => s.edges).sort((a, b) => a - b)).toEqual(
        lot.outer.map((_, k) => k)
      );
    }
    expect(labelSides(fallbackLot()).sides.find((s) => s.role === 'front')!.label).toBe('street');
    expect(patternOf(labelSides(fallbackLot()))).toBe('fallback');
  });

  it('joins a zero-length edge to the side before it', () => {
    const { sides } = labelSides(repeatedPointLot());
    expect(sides[0].edges).toEqual([0, 1]);
    expect(sides[0].label).toBe('street');
    expect(sides[0].lengthM).toBeCloseTo(7.6, 9);
  });

  it('does not make a flag lot pole a street side of its own', () => {
    const { sides } = labelSides(lotOf(flagLot()));
    expect(sides.filter((s) => s.label === 'street')).toHaveLength(1);
    expect(sides.filter((s) => s.label === 'street')[0].edges).toEqual([0]);
  });

  it('names the pattern of each kind of lot', () => {
    const pattern = (fixture: Parameters<typeof lotOf>[0]) => patternOf(labelSides(lotOf(fixture)));
    expect(pattern(rowLot())).toBe('mid-block');
    expect(pattern(cornerLot())).toBe('corner');
    expect(pattern(throughLot())).toBe('through');
    expect(pattern(curvedLot())).toBe('curved');
    expect(pattern(flagLot())).toBe('flag');
    expect(pattern(flatironLot())).toBe('mid-block');
  });
});
