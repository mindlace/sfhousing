import { describe, expect, it } from 'vitest';
import { groundUnder, type GroundGrid } from '$lib/data/ground-codec';
import { lngLatToGrid } from '$lib/data/mesh-grid';
import { hillGrid, square } from '../test/hill-grid';
import { farGroundM } from './far';
import { FAR_FOOT_M, standsOf, WALL_FOOT_M, type StandInput } from './stand';

interface Part {
  ring: [number, number][];
  topM: number;
  slot?: number;
  window?: [number, number];
}

const podium = (eastM: number): Part => ({ ring: square(eastM, 0, 40), topM: 12 });
const towerOn = (eastM: number): Part => ({ ring: square(eastM + 8, 0, 16), topM: 60 });
const house = (eastM: number): Part => ({ ring: square(eastM, 0, 12), topM: 9 });

function cellOf(parts: Part[]): StandInput {
  const startIndices = new Uint32Array(parts.length + 1);
  parts.forEach((p, k) => (startIndices[k + 1] = startIndices[k] + p.ring.length));
  return {
    partCount: parts.length,
    startIndices,
    positions: Float64Array.from(parts.flatMap((p) => p.ring.flat())),
    partTopM: Float32Array.from(parts, (p) => p.topM),
    partSlot: Uint32Array.from(parts, (p) => p.slot ?? 0),
    ...(parts.some((p) => p.window)
      ? { partWindow: Float32Array.from(parts.flatMap((p) => p.window ?? [0, 9])) }
      : {})
  };
}

const lowestUnder = (g: GroundGrid, p: Part) => groundUnder(g, [p.ring]).minM;
const medianUnder = (g: GroundGrid, p: Part) => Math.fround(groundUnder(g, [p.ring]).medianM);

/** So wide that the ground drawn far off is the slope itself in the middle. */
const g = hillGrid((e) => 100 + e / 4, { spanM: 6000 });

describe('standsOf', () => {
  it('stands a tower on its podium and two far buildings on their own ground', () => {
    const s = standsOf(g, cellOf([podium(0), towerOn(0), house(200)])); // one slot, one revision
    expect(s[0]).toBe(medianUnder(g, podium(0)));
    expect(s[2]).toBe(s[0]);
    expect(s[4] - s[0]).toBeCloseTo(50, 0);
    expect(s[1]).toBeLessThanOrEqual(lowestUnder(g, podium(0)) - 10);
    expect(s[3]).toBe(s[1]);
  });

  it('takes the largest footprint’s ground wherever it is in the list', () => {
    const s = standsOf(g, cellOf([towerOn(0), podium(0)]));
    expect([s[0], s[2]]).toEqual([medianUnder(g, podium(0)), medianUnder(g, podium(0))]);
  });

  it('sinks every foot under the lowest ground of any part', () => {
    const low: Part = { ring: square(-25, 0, 12), topM: 5 }; // overlaps the podium's west side
    const s = standsOf(g, cellOf([podium(0), low]));
    expect(s[1]).toBeCloseTo(lowestUnder(g, low) - WALL_FOOT_M, 3);
    expect(s[3]).toBe(s[1]);
  });

  it('runs the walls over a cliff down to the ground its far tiles draw', () => {
    const cliff = hillGrid((e) => (e < 0 ? 0 : 80));
    const top = house(10);
    const cell = cellOf([top]);
    const lowestDrawnM = Math.min(...top.ring.map((p) => farGroundM(cliff, ...lngLatToGrid(...p))));
    expect(lowestDrawnM).toBeLessThan(80 - WALL_FOOT_M);
    const [baseM, footM] = standsOf(cliff, cell);
    expect(baseM).toBe(80);
    expect(footM).toBeCloseTo(lowestDrawnM - FAR_FOOT_M, 3);
    // a part with its ground stored too
    const stored = standsOf(cliff, { ...cell, partGroundM: Float32Array.of(80, 80) });
    expect([...stored]).toEqual([baseM, footM]);
  });

  it('joins parts up to 0.3 m apart, and through a part between them', () => {
    const row = (gapM: number) =>
      standsOf(g, cellOf([house(0), house(24 + 2 * gapM), house(12 + gapM)]));
    const near = row(0.25);
    expect(near[2]).toBe(near[0]);
    expect(near[4]).toBe(near[0]);
    const far = row(0.4);
    expect(new Set([far[0], far[2], far[4]]).size).toBe(3);
  });

  it('joins parts that cross with no corner in each other', () => {
    const bar = (e: number, n: number): [number, number][] => {
      const [west, , east] = square(0, 0, 2 * e);
      const [south, , north] = square(0, 0, 2 * n);
      return [
        [west[0], south[1]],
        [west[0], north[1]],
        [east[0], north[1]],
        [east[0], south[1]],
        [west[0], south[1]]
      ];
    };
    const wide = { ring: bar(30, 4), topM: 9 };
    const deep = { ring: bar(4, 40), topM: 9 };
    const s = standsOf(g, cellOf([wide, deep]));
    expect(s[0]).toBe(s[2]);
    expect(s[1]).toBe(s[3]);
  });

  it('keeps other slots and other revisions apart', () => {
    const own = [medianUnder(g, podium(0)), medianUnder(g, towerOn(0))];
    const bySlot = standsOf(g, cellOf([podium(0), { ...towerOn(0), slot: 1 }]));
    expect([bySlot[0], bySlot[2]]).toEqual(own);
    const byWindow = standsOf(
      g,
      cellOf([
        { ...podium(0), window: [0, 5] },
        { ...towerOn(0), window: [5, 9] }
      ])
    );
    expect([byWindow[0], byWindow[2]]).toEqual(own);
  });

  it('leaves a flat footprint to follow the ground', () => {
    expect(standsOf(g, cellOf([{ ...house(0), topM: 1 }]))[1]).toBeNaN();
    // and out of a building's own stand
    const s = standsOf(g, cellOf([{ ...podium(0), topM: 1 }, towerOn(0)]));
    expect(s[1]).toBeNaN();
    expect(s[2]).toBe(medianUnder(g, towerOn(0)));
  });

  it('uses a stored ground where the part has one', () => {
    const one = cellOf([house(0)]);
    expect([...standsOf(g, { ...one, partGroundM: Float32Array.of(80, 75) })]).toEqual([80, 65]);
    const two = cellOf([house(0), house(200)]);
    const s = standsOf(g, { ...two, partGroundM: Float32Array.of(NaN, NaN, 80, 75) });
    expect([...s]).toEqual([...standsOf(g, one), 80, 65]);
  });

  it('is empty for an empty cell', () => {
    expect(standsOf(g, cellOf([]))).toHaveLength(0);
  });
});
