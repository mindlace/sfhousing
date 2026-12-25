// The widths decks are drawn at, on straight decks running east; side by side ones run north of it.
import { describe, expect, it } from 'vitest';
import type { DeckLine } from '../lib/decks/artifact';
import { SIDES, straightSides } from '../lib/decks/sides';

const LAT = 37.76;
const PER_LNG = 88_083.6;
const PER_LAT = 110_992.6;

type Sides = [leftM: number, rightM: number];
type At = [eastM: number, ...Sides];

/** A deck through stations `at`, `northM` of the line and `topM` up. */
const deck = (at: At[], over: Partial<DeckLine> & { northM?: number; topM?: number } = {}) => {
  const { northM = 0, topM = 10, ...rest } = over;
  const line: DeckLine = {
    id: 'w1',
    structure: null,
    paint: 'highway',
    slab: true,
    rule: 'measured',
    stations: at.map(([eastM, leftM, rightM]) => [
      -122.43 + eastM / PER_LNG,
      LAT + northM / PER_LAT,
      topM,
      leftM,
      rightM
    ]),
    approaches: [[], []],
    square: [false, false],
    approachAtEdge: [false, false],
    ...rest
  };
  return line;
};
/** Stations every `stepM` from 0 to `lengthM`, their widths by metres along. */
const run = (lengthM: number, sides: (m: number) => Sides, stepM = 2): At[] =>
  Array.from({ length: lengthM / stepM + 1 }, (_, i) => [i * stepM, ...sides(i * stepM)]);
/** 6 m to each side, `flareM` between two places. */
const flare =
  (fromM: number, toM: number, flareM: number) =>
  (m: number): Sides =>
    m >= fromM && m <= toM ? [flareM, 6] : [6, 6];

const drawn = (...lines: DeckLine[]) => straightSides(lines);
const leftOf = (line: DeckLine) => line.stations.map((s) => s[3]);
const rightOf = (line: DeckLine) => line.stations.map((s) => s[4]);
const allOf = (value: number, line: DeckLine) => line.stations.map(() => value);
/** The most a side moves in a metre. */
function steepest(at: At[], widths: number[]): number {
  return Math.max(
    ...widths.slice(1).map((w, i) => Math.abs(w - widths[i]) / (at[i + 1][0] - at[i][0]))
  );
}

describe('straightSides', () => {
  it('takes out a 24 m flare in the middle, and as long a notch', () => {
    for (const widthM of [18, 3.5]) {
      const [now] = drawn(deck(run(200, flare(88, 112, widthM))));
      expect(leftOf(now)).toEqual(allOf(6, now));
      expect(rightOf(now)).toEqual(allOf(6, now));
    }
  });

  it('takes the width further in for a flare at either end', () => {
    for (const [from, to] of [
      [0, 24],
      [176, 200]
    ]) {
      const [now] = drawn(deck(run(200, flare(from, to, 18))));
      expect(leftOf(now)).toEqual(allOf(6, now));
    }
  });

  it('keeps a long real widening', () => {
    // 6 m to 12 m over 100 m, as where a ramp joins
    const at = run(300, (m) => [6 + 6 * Math.min(1, Math.max(0, (m - 100) / 100)), 6]);
    const [now] = drawn(deck(at));
    leftOf(now).forEach((w, i) => expect(Math.abs(w - at[i][1])).toBeLessThanOrEqual(0.1));
    expect(rightOf(now)).toEqual(allOf(6, now));
  });

  it('turns a step that stays into the set taper', () => {
    const at = run(300, (m) => [m < 150 ? 6 : 12, 6]);
    const [now] = drawn(deck(at));
    const widths = leftOf(now);
    // widths are in whole decimetres
    expect(steepest(at, widths)).toBeLessThanOrEqual(SIDES.taper + 0.05 + 1e-9);
    expect([widths[0], widths.at(-1)]).toEqual([6, 12]);
  });

  it('tapers a widening out of its wide part, and leaves a narrowing its depth', () => {
    const middle = (fromM: number, toM: number, leftM: number) => {
      const at = run(400, flare(fromM, toM, leftM));
      return leftOf(drawn(deck(at))[0])[100];
    };
    // 60 m long: of 5 m wider half is left, and of 4 m narrower all
    expect(middle(170, 230, 11)).toBeGreaterThan(7.5);
    expect(middle(170, 230, 11)).toBeLessThan(9);
    expect(middle(170, 230, 2)).toBe(3.3);
  });

  it('goes by metres, not by stations', () => {
    // the same flare, 24 m long, with many stations in it and few outside
    const inside: At[] = Array.from({ length: 25 }, (_, i) => [88 + i, 18, 6]);
    const at: At[] = [[0, 6, 6], [86, 6, 6], ...inside, [114, 6, 6], [200, 6, 6]];
    expect(leftOf(drawn(deck(at))[0])).toEqual(at.map(() => 6));
    // and a wide stretch of 120 m that has two stations
    const wide: At[] = [
      ...run(98, () => [6, 6]),
      [130, 12, 6],
      [250, 12, 6],
      ...run(98, () => [6, 6]).map(([m, ...s]): At => [m + 282, ...s])
    ];
    const kept = leftOf(drawn(deck(wide))[0]);
    expect(kept.filter((_, i) => wide[i][1] === 12)).toEqual([12, 12]);
  });

  it('gives a deck shorter than the set length one width a side: that of most of it', () => {
    const [now] = drawn(deck(run(30, (m) => [m < 10 ? 14 : 6, m > 24 ? 2 : 7])));
    expect(leftOf(now)).toEqual(allOf(6, now));
    expect(rightOf(now)).toEqual(allOf(7, now));
  });

  it('smooths each side by itself', () => {
    const at = run(300, (m) => [m > 40 && m < 60 ? 15 : 5, m < 150 ? 6 : 12]);
    const [now] = drawn(deck(at));
    expect(leftOf(now)).toEqual(allOf(5, now));
    expect([rightOf(now)[0], rightOf(now).at(-1)]).toEqual([6, 12]);
  });

  it('never makes a side narrower than the road painted on it', () => {
    const [now] = drawn(deck(run(100, () => [0.4, 6])));
    expect(leftOf(now)).toEqual(allOf(SIDES.paintM.highway, now));
    const at = run(100, () => [SIDES.paintM.highway, 6]);
    expect(drawn(deck(at))[0]).toEqual(deck(at));
  });

  it('changes nothing the second time', () => {
    const decks = [
      deck(run(200, flare(88, 112, 18))),
      deck(run(200, flare(0, 24, 18))),
      deck(run(300, (m) => [m < 150 ? 6 : 12, 6])),
      deck(run(30, (m) => [m < 10 ? 14 : 6, 7]))
    ];
    for (const line of decks) {
      const once = drawn(line);
      expect(drawn(...once)).toEqual(once);
    }
  });

  it('leaves the places, heights, order and every other field, and a deck with no slab', () => {
    const lines = [
      deck(run(200, flare(88, 112, 18)), { id: 'w9', square: [true, false] }),
      deck(run(200, flare(88, 112, 18)), { id: 'w2', slab: false, topM: 60 })
    ];
    const now = drawn(...lines);
    const bare = (line: DeckLine) => ({
      ...line,
      stations: line.stations.map(([lng, lat, topM]) => [lng, lat, topM])
    });
    expect(now.map(bare)).toEqual(lines.map(bare));
    expect(now[1]).toBe(lines[1]);
  });

  it('leaves a footbridge as it is, also beside a road, and smooths a busway', () => {
    const foot = deck(
      run(200, () => [1.5, 1.5]),
      { id: 'foot', paint: 'path', northM: 7 }
    );
    const road = deck(run(200, () => [5.5, 6]));
    expect(drawn(road, foot)[1]).toBe(foot);
    const busway = deck(run(200, flare(88, 112, 18)), { paint: 'path' });
    expect(leftOf(drawn(busway)[0])).toEqual(allOf(6, busway));
  });
});

describe('straightSides, decks side by side', () => {
  const NORTH_M = 16;
  /** Where two decks touch, how far apart their edges are; the second lies north. */
  const gapsOf = ([one, other]: DeckLine[], northM: (i: number) => number) =>
    leftOf(one).map((w, i) => northM(i) - w - rightOf(other)[i]);

  it('opens no gap where a flare filled it', () => {
    // each is 6 m wide but for 24 m where both reach halfway to the other
    const at = run(200, (m) => (m >= 88 && m <= 112 ? [8, 6] : [6, 6]));
    const back = run(200, (m) => (m >= 88 && m <= 112 ? [6, 8] : [6, 6]));
    const now = drawn(deck(at), deck(back, { northM: NORTH_M }));
    const gaps = gapsOf(now, () => NORTH_M);
    for (let m = 88; m <= 112; m += 2) expect(gaps[m / 2]).toBeLessThanOrEqual(0.25);
    // and each comes back to its own width at the taper
    expect(steepest(at, leftOf(now[0]))).toBeLessThanOrEqual(SIDES.taper + 0.05 + 1e-9);
    expect(leftOf(now[0])[0]).toBe(6);
  });

  it('takes the flare out where the other deck is far below', () => {
    const at = run(200, (m) => (m >= 88 && m <= 112 ? [8, 6] : [6, 6]));
    const back = run(200, (m) => (m >= 88 && m <= 112 ? [6, 8] : [6, 6]));
    const now = drawn(deck(at), deck(back, { northM: NORTH_M, topM: 3 }));
    expect(leftOf(now[0])).toEqual(allOf(6, now[0]));
  });

  it('takes out a flare where the other deck stops short of it', () => {
    // 15 m wide for its first 20 m, and touching the other from 24 m on
    const at = run(200, (m) => [m <= 20 ? 15 : 5, 6]);
    const beside = deck(
      run(176, () => [6, 5]).map(([m, ...s]): At => [m + 24, ...s]),
      { northM: 10 }
    );
    expect(leftOf(drawn(deck(at), beside)[0])).toEqual(at.map(() => 5));
  });

  it('keeps the outer edge up to where a ramp leaves', () => {
    // the ramp starts on the road's line at 100 m and moves off to the north, 1 m in 10
    const off = (m: number) => (m - 100) / 10;
    const road = deck(run(300, (m) => [m <= 100 ? 9 : Math.min(6, off(m) / 2), 6]));
    const ramp = deck(
      run(200, (m) => [Math.max(4, 9 - off(m + 100)), off(m + 100) / 2]),
      { id: 'ramp', paint: 'link' }
    );
    ramp.stations = ramp.stations.map(([lng, lat, ...rest], i) => [
      lng + 100 / PER_LNG,
      lat + off(100 + 2 * i) / PER_LAT,
      ...rest
    ]);
    const [now, nowRamp] = drawn(road, ramp);
    // the edge of the two together, from the road's line
    const edge = (m: number) =>
      Math.max(leftOf(now)[m / 2], m >= 100 ? off(m) + leftOf(nowRamp)[(m - 100) / 2] : 0);
    for (let m = 0; m <= 140; m += 2) {
      expect(edge(m), `${m} m`).toBeGreaterThanOrEqual(8.8);
      expect(edge(m), `${m} m`).toBeLessThanOrEqual(9.6);
    }
  });

  it('hides no lower road between two stations far apart', () => {
    // a ramp 0.2 m lower leaves at 100 m, 1 m in 6; the road has no station from 100 to 136
    const off = (m: number) => (m - 100) / 6;
    const at: At[] = [...run(100, (): Sides => [9, 6]), [136, 4, 6], [172, 6, 6], [208, 6, 6]];
    const ramp = deck([], { id: 'ramp', paint: 'link', topM: 9.8 });
    ramp.stations = Array.from({ length: 55 }, (_, i) => [
      -122.43 + (100 + 2 * i) / PER_LNG,
      LAT + off(100 + 2 * i) / PER_LAT,
      9.8,
      5,
      1.7
    ]);
    const [now] = drawn(deck(at), ramp);
    const widths = leftOf(now);
    for (let m = 101; m <= 208; m++) {
      const end = at.findIndex(([along]) => along >= m);
      const share = (m - at[end - 1][0]) / (at[end][0] - at[end - 1][0]);
      const widthM = widths[end - 1] + share * (widths[end] - widths[end - 1]);
      const { highway, link } = SIDES.paintM;
      const mostM = Math.max(highway, off(m) - link);
      expect(widthM, `${m} m`).toBeLessThanOrEqual(mostM + 0.1 + 1e-6);
    }
    // and the side comes in to that by the taper, not at a step
    const alone = at.filter(([along]) => along <= 100);
    expect(steepest(alone, widths.slice(0, alone.length))).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(widths[0]).toBe(9);
  });

  it('does not lie on the road beside it when that is a little lower', () => {
    // measured over the lower road, 9 m off, for all its length
    const at = run(200, () => [12, 6]);
    const lower = deck(
      run(200, () => [6, 4]),
      { northM: 9, topM: 9.6, paint: 'link' }
    );
    const [now] = drawn(deck(at), lower);
    expect(Math.max(...leftOf(now))).toBeLessThanOrEqual(9 - SIDES.paintM.link + 0.1);
    // alone it is as wide as measured, and under one that has no slab and lies on it
    expect(leftOf(drawn(deck(at))[0])).toEqual(at.map(() => 12));
    expect(leftOf(drawn(deck(at), { ...lower, slab: false })[0])).toEqual(at.map(() => 12));
  });
});
