// Landing a deck's ends, and the widths they carry on at, on made-up ground: level across, its
// height given by metres east.
import { describe, expect, it } from 'vitest';
import type { Deck } from '../../src/lib/data/decks-codec';
import type { GroundGrid } from '../../src/lib/data/ground-codec';
import type { DeckLine } from '../lib/decks/artifact';
import { landDecks } from '../lib/decks/land';

const WORLD = 2 ** 15 * 256;
const X0 = 5241 * 256;
const Y0 = 12667 * 256;
const LAT = 37.76;
/** Metres in one of the grid's pixels here. */
const PIXEL_M = (40_075_016.686 * Math.cos((LAT * Math.PI) / 180)) / WORLD;

const lngAt = (metres: number): number => ((X0 + 64 + metres / PIXEL_M) / WORLD) * 360 - 180;

function groundOf(heightM: (metres: number) => number): GroundGrid {
  const [width, height] = [256, 256];
  const dm = new Int16Array(width * height);
  for (let i = 0; i < width; i++) {
    const v = Math.round(heightM((i + 0.5 - 64) * PIXEL_M) * 10);
    for (let j = 0; j < height; j++) dm[j * width + i] = v;
  }
  return { x0: X0, y0: Y0, width, height, dm };
}

type Approach = DeckLine['approaches'][number];

/** Stations every 2 m past `from`, `count` of them, `topM` a height by metres past the end. */
const approach = (
  from: number,
  direction: 1 | -1,
  count: number,
  topM: (past: number) => number
): Approach =>
  Array.from({ length: count }, (_, k) => {
    const past = 2 * (k + 1);
    return [lngAt(from + direction * past), LAT, topM(past)];
  });

/** A deck from 0 to 40 m east, its top 10 m up, wider at its east end. */
const line = (over: Partial<DeckLine> = {}): DeckLine => ({
  id: 'w1',
  structure: null,
  paint: 'major',
  slab: true,
  rule: 'measured',
  stations: [
    [lngAt(0), LAT, 10, 4, 5],
    [lngAt(40), LAT, 10, 6, 7]
  ],
  approaches: [[], []],
  square: [false, false],
  approachAtEdge: [false, false],
  ...over
});

const land = (l: DeckLine, g: GroundGrid): Deck => landDecks([l], g)[0];
const metresOf = (d: Deck): number[] =>
  Array.from(d.lng, (lng) => Math.round((((lng + 180) / 360) * WORLD - X0 - 64) * PIXEL_M));
const heightsOf = (d: Deck): number[] => Array.from(d.topM, (v) => Math.round(v * 100) / 100);

describe('landDecks', () => {
  it('leaves an end already within 0.3 m of the ground as it is: landed, no new station', () => {
    const level = (from: number, direction: 1 | -1) => approach(from, direction, 5, () => 10);
    const d = land(
      line({ approaches: [level(0, -1), level(40, 1)] }),
      groundOf(() => 9.7)
    );
    expect(d.ends).toEqual(['landed', 'landed']);
    expect(metresOf(d)).toEqual([0, 40]);
    expect(heightsOf(d)).toEqual([10, 10]);
  });

  it('carries on along the approach’s own heights until the ground is within 0.3 m', () => {
    // The ground climbs 0.1 m a metre past each end, and the road falls 0.08: 6 m closes at 32 m.
    const ground = groundOf((m) => 4 + 0.1 * Math.max(0, -m, m - 40));
    const down = (past: number) => 10 - 0.08 * past;
    const d = land(
      line({ approaches: [approach(0, -1, 50, down), approach(40, 1, 50, down)] }),
      ground
    );
    expect(d.ends).toEqual(['landed', 'landed']);
    const past = Array.from({ length: 16 }, (_, k) => 2 * (k + 1));
    expect(metresOf(d)).toEqual([
      ...past.map((m) => -m).reverse(),
      0,
      40,
      ...past.map((m) => 40 + m)
    ]);
    const heights = past.map((m) => Math.round(down(m) * 100) / 100);
    expect(heightsOf(d)).toEqual([...heights.toReversed(), 10, 10, ...heights]);
    expect(Array.from(d.lat)).toEqual(Array(34).fill(LAT));
  });

  it('draws straight sides, and carries on at the widths each end is drawn at', () => {
    // 4 m to 6 m over 100 m, with 15 m measured for the first 20 m
    const widthAt = (m: number) => Math.min(6, Math.max(4, 4 + (m - 100) / 50));
    const stations = Array.from({ length: 31 }, (_, i): DeckLine['stations'][number] => {
      const m = 10 * i;
      return [lngAt(m), LAT, 10, m <= 20 ? 15 : widthAt(m), 5];
    });
    const level = (from: number, direction: 1 | -1) => approach(from, direction, 2, () => 10);
    const d = land(
      line({ stations, approaches: [level(0, -1), level(300, 1)] }),
      groundOf(() => 0)
    );
    expect(metresOf(d).slice(0, 3)).toEqual([-4, -2, 0]);
    expect(Array.from(d.leftM.slice(0, 4))).toEqual([4, 4, 4, 4]);
    expect(Array.from(d.leftM.slice(-4))).toEqual([6, 6, 6, 6]);
    expect(Array.from(d.rightM)).toEqual(Array(35).fill(5));
  });

  it('ends in a solid face after 100 m, or where the road stops sooner', () => {
    const ground = groundOf(() => 0);
    const level = (count: number) => approach(40, 1, count, () => 10);
    const far = land(line({ approaches: [[], level(50)] }), ground);
    expect(far.ends).toEqual(['solid', 'solid']);
    expect(metresOf(far)).toHaveLength(52);
    expect(metresOf(far).at(-1)).toBe(140);
    const short = land(line({ approaches: [[], level(3)] }), ground);
    expect(short.ends).toEqual(['solid', 'solid']);
    expect(metresOf(short)).toEqual([0, 40, 42, 44, 46]);
  });

  it('ends square where the edge of the map cuts the road before it lands', () => {
    const approaches: DeckLine['approaches'] = [approach(0, -1, 5, () => 10), []];
    const cut = line({ approaches, approachAtEdge: [true, true] });
    const over = land(
      cut,
      groundOf(() => 0)
    );
    // it goes on to the edge
    expect(over.ends).toEqual(['square', 'square']);
    expect(metresOf(over)).toEqual([-10, -8, -6, -4, -2, 0, 40]);
    const lands = land(
      cut,
      groundOf((m) => (m < -5 ? 10 : 0))
    );
    expect(lands.ends).toEqual(['landed', 'square']);
    expect(metresOf(lands)).toEqual([-6, -4, -2, 0, 40]);
  });

  it('leaves a footbridge square at its own end when it does not land', () => {
    const ground = groundOf((m) => (m > 60 ? 10 : 0));
    const d = land(
      line({
        paint: 'path',
        approaches: [approach(0, -1, 5, () => 10), approach(40, 1, 50, () => 10)]
      }),
      ground
    );
    expect(d.ends).toEqual(['square', 'landed']);
    expect(metresOf(d)[0]).toBe(0);
    expect(metresOf(d).at(-1)).toBeGreaterThanOrEqual(60);
  });

  it('leaves a square end alone, however high, and a line with no slab', () => {
    const ground = groundOf(() => 0);
    const approaches: DeckLine['approaches'] = [
      approach(0, -1, 5, () => 0),
      approach(40, 1, 5, () => 0)
    ];
    const square = land(line({ approaches, square: [true, true] }), ground);
    expect(square.ends).toEqual(['square', 'square']);
    expect(metresOf(square)).toEqual([0, 40]);
    const painted = land(line({ approaches, slab: false }), ground);
    expect(painted.slab).toBe(false);
    expect(painted.ends).toEqual(['square', 'square']);
    expect(metresOf(painted)).toEqual([0, 40]);
    expect(heightsOf(painted)).toEqual([10, 10]);
  });

  it('closes a line with no slab by where it lies: landed on the ground, square elsewhere', () => {
    const approaches: DeckLine['approaches'] = [
      approach(0, -1, 5, () => 0),
      approach(40, 1, 5, () => 0)
    ];
    // On the ground at its west end, 4 m over it at its east end.
    const painted = land(
      line({ approaches, slab: false }),
      groundOf((m) => (m < 20 ? 9.7 : 6))
    );
    expect(painted.ends).toEqual(['landed', 'square']);
    expect(metresOf(painted)).toEqual([0, 40]);
  });

  it('stops where the deck would go under the ground', () => {
    const steep = (past: number) => 9.5 - past; // 1.5 m over the ground at 8 m past, under it at 10
    const d = land(
      line({ approaches: [[], approach(40, 1, 50, steep)] }),
      groundOf(() => 0)
    );
    expect(d.ends).toEqual(['solid', 'landed']);
    expect(metresOf(d)).toEqual([0, 40, 42, 44, 46, 48, 50]);
    expect(heightsOf(d).at(-1)).toBe(-0.5);
  });

  it('keeps id, structure, paint, slab and rule, and the order of the lines', () => {
    const lines = [
      line({ id: 'w9', structure: 'golden-gate-bridge', paint: 'highway', rule: 'recovered' }),
      line({ id: 'w2+w3', paint: 'path', slab: false, rule: 'carried' })
    ];
    const decks = landDecks(
      lines,
      groundOf(() => 0)
    );
    expect(
      decks.map(({ id, structure, paint, slab, rule }) => ({ id, structure, paint, slab, rule }))
    ).toEqual([
      {
        id: 'w9',
        structure: 'golden-gate-bridge',
        paint: 'highway',
        slab: true,
        rule: 'recovered'
      },
      { id: 'w2+w3', structure: null, paint: 'path', slab: false, rule: 'carried' }
    ]);
  });
});
