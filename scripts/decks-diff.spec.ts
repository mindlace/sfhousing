import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { encodeDecks, type Deck } from '../src/lib/data/decks-codec';
import { encodeGround, type GroundGrid } from '../src/lib/data/ground-codec';
import { decksDiff, groundDiff, main } from './decks-diff';

type Station = [east: number, north: number, topM: number, leftM?: number, rightM?: number];
const placeOf = (east: number, north: number): [number, number] => [
  Math.round((-122.42 + east / 88_117.9) * 1e7) / 1e7,
  Math.round((37.76 + north / 110_991.9) * 1e7) / 1e7
];
function deck(id: string, stations: Station[], over: Partial<Deck> = {}): Deck {
  const places = stations.map(([east, north]) => placeOf(east, north));
  return {
    ...{ id, structure: null, paint: 'highway', slab: true, rule: 'measured' },
    ends: ['landed', 'square'],
    lng: Float64Array.from(places, (p) => p[0]),
    lat: Float64Array.from(places, (p) => p[1]),
    topM: Float32Array.from(stations, (s) => s[2]),
    leftM: Float32Array.from(stations, (s) => s[3] ?? 5),
    rightM: Float32Array.from(stations, (s) => s[4] ?? 4),
    ...over
  } as Deck;
}
const reversed = (d: Deck): Deck => ({
  ...d,
  ends: [d.ends[1], d.ends[0]],
  ...{ lng: d.lng.toReversed(), lat: d.lat.toReversed(), topM: d.topM.toReversed() },
  ...{ leftM: d.rightM.toReversed(), rightM: d.leftM.toReversed() }
});

const NOTHING = { ends: [], moved: [], goneM: 0, addedM: 0 };
/** One road in two parts of other widths, one under it, one across, and a ramp that leaves it. */
const city = (): Deck[] => [
  deck('w1#1', [
    [0, 0, 10],
    [60, 0, 12]
  ]),
  deck('w1#2', [
    [60, 0, 12, 9, 9],
    [100, 0, 12, 9, 9]
  ]),
  deck('w2', [
    [0, 0.5, 4],
    [100, 0.5, 4]
  ]),
  deck('w3', [
    [30, -50, 20],
    [30, 50, 20]
  ]),
  deck('w4', [
    [60, 0, 12],
    [100, 30, 8]
  ])
];

describe('decksDiff', () => {
  it('gives nothing for the same decks, whatever their order, numbers and direction', () => {
    expect(decksDiff(city(), city())).toEqual(NOTHING);
    const others = city().toReversed();
    others[4] = reversed({ ...others[4], id: 'w1#2' });
    others[3] = { ...others[3], id: 'w1#1' };
    expect(decksDiff(city(), others)).toEqual(NOTHING);
  });

  it('tells an end that was square and lands 20 m on with both sorts', () => {
    const before = [
      deck('w1', [
        [0, 0, 6],
        [50, 0, 5]
      ])
    ];
    const after = [
      deck(
        'w1',
        [
          [0, 0, 6],
          [50, 0, 5],
          [70, 0, 0]
        ],
        { ends: ['landed', 'landed'] }
      )
    ];
    const diff = decksDiff(before, after);
    expect(diff).toMatchObject({ moved: [], goneM: 0 });
    expect(diff.ends).toEqual([
      { at: placeOf(50, 0), paint: 'highway', before: 'square', after: 'landed' }
    ]);
    // to the metre, as it is read
    expect(diff.addedM).toBeCloseTo(20, 0);
    // of two that meet, the one that stays is not taken for the one that goes on
    const other = deck('w2', [
      [0, 30, 6],
      [50, 0, 5]
    ]);
    expect(decksDiff([...before, other], [other, ...after]).ends).toEqual(diff.ends);
    // and the other way
    expect(decksDiff(after, before)).toMatchObject({
      ends: [{ at: placeOf(70, 0), before: 'landed', after: 'square' }],
      addedM: 0
    });
  });

  it('tells an end that closes otherwise where it is, and ends of only one side', () => {
    const [road, , , across] = city();
    const solid: Deck = { ...road, ends: ['landed', 'solid'] };
    expect(decksDiff([road], [solid]).ends).toEqual([
      { at: placeOf(60, 0), paint: 'highway', before: 'square', after: 'solid' }
    ]);
    const { ends, moved, goneM, addedM } = decksDiff([road, across], [road]);
    expect(ends).toEqual([
      { at: placeOf(30, -50), paint: 'highway', before: 'landed', after: null },
      { at: placeOf(30, 50), paint: 'highway', before: 'square', after: null }
    ]);
    // the road it crosses is not taken for it
    expect([moved, addedM]).toEqual([[], 0]);
    expect(goneM).toBeCloseTo(100, 1);
    // another paint is another deck
    expect(decksDiff([road], [{ ...road, paint: 'link' }])).toMatchObject({ moved: [] });
    expect(decksDiff([road], [{ ...road, paint: 'link' }]).goneM).toBeCloseTo(60, 1);
  });

  it('tells a top moved by 0.06 m and not one by 0.04', () => {
    const raised = (byM: number) =>
      city().map((d) => (d.id === 'w2' ? { ...d, topM: d.topM.map((top) => top + byM) } : d));
    expect(decksDiff(city(), raised(0.04))).toEqual(NOTHING);
    const { moved, ...rest } = decksDiff(city(), raised(0.06));
    expect(rest).toEqual({ ends: [], goneM: 0, addedM: 0 });
    expect(moved).toEqual([
      {
        ...{ from: placeOf(0, 0.5), to: placeOf(100, 0.5), paint: 'highway' },
        ...{ topM: expect.closeTo(0.06, 3), sideM: 0 }
      }
    ]);
    expect(decksDiff(city(), raised(-1.3)).moved).toMatchObject([
      { topM: expect.closeTo(-1.3, 3) }
    ]);
  });

  it('tells the stretch where a side moved over 0.3 m, to either side', () => {
    const before = [
      deck('w1', [
        [0, 0, 10],
        [100, 0, 10]
      ])
    ];
    const wider = (byM: number) => [
      deck('w1', [
        [0, 0, 10],
        [40, 0, 10],
        [40.1, 0, 10, 5, 4 + byM],
        [100, 0, 10, 5, 4 + byM]
      ])
    ];
    expect(decksDiff(before, wider(0.2))).toEqual(NOTHING);
    const { moved } = decksDiff(before, wider(0.5));
    expect(moved).toEqual([
      expect.objectContaining({ to: placeOf(100, 0), topM: 0, sideM: expect.closeTo(0.5, 3) })
    ]);
    expect((moved[0].from[0] + 122.42) * 88_117.9).toBeCloseTo(40, 0);
    expect(decksDiff(before, wider(0.5).map(reversed)).moved).toHaveLength(1);
  });
});

/** A flat grid but for some samples, in decimetres. */
function grid(dm: Record<number, number> = {}): GroundGrid {
  const g = { x0: 1_341_000, y0: 3_242_000, width: 10, height: 8, dm: new Int16Array(80) };
  for (const [i, v] of Object.entries(dm)) g.dm[Number(i)] = v;
  return g;
}

describe('groundDiff', () => {
  it('counts the samples over 0.1 m off and gives the groups of 4 or more, largest first', () => {
    const groups = { 0: 2, 1: 2, 10: 2, 11: -3, 45: 5, 46: 5, 47: 5, 56: 30, 67: 5, 79: 9, 30: 1 };
    const diff = groundDiff(grid(), grid(groups));
    expect(diff.samples).toBe(10);
    expect(diff.groups.map((g) => [g.samples, g.mostM])).toEqual([
      [5, 3],
      [4, -0.3]
    ]);
    // sample 56: the seventh column of the sixth row
    const [lng, lat] = diff.groups[0].at;
    expect(lng).toBeCloseTo((1_341_006.5 / 2 ** 23) * 360 - 180, 7);
    const y = Math.PI * (1 - (2 * 3_242_005.5) / 2 ** 23);
    expect(lat).toBeCloseTo((Math.atan(Math.sinh(y)) * 180) / Math.PI, 6);
    expect(groundDiff(grid(), grid())).toEqual({ samples: 0, groups: [] });
  });

  it('refuses grids of other places', () => {
    expect(() => groundDiff(grid(), { ...grid(), x0: 1 })).toThrow(/other places/);
  });
});

describe('main', () => {
  const dir = mkdtempSync(join(tmpdir(), 'decks-diff-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());
  const folder = (decks: Deck[], ground: GroundGrid): string => {
    const at = mkdtempSync(join(dir, 'set-'));
    writeFileSync(join(at, 'decks.bin'), deflateRawSync(encodeDecks(decks)));
    writeFileSync(join(at, 'ground.bin'), deflateRawSync(encodeGround(ground)));
    return at;
  };

  it('prints what differs and exits 0; --json gives the same as data', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const before = folder(city(), grid());
    const after = folder(city().slice(0, -1), grid({ 0: 20, 1: 20, 2: 20, 3: 20 }));
    expect(await main([before, after])).toBe(0);
    const text = log.mock.calls.flat().join('\n');
    expect(text).toContain('highway  square -> none');
    expect(text).toContain('50 m gone, 0 m added');
    expect(text).toContain('4 ground samples differ');
    log.mockClear();
    expect(await main([before, after, '--json'])).toBe(0);
    const json = JSON.parse(String(log.mock.calls[0][0]));
    expect(Object.keys(json)).toEqual(['ends', 'moved', 'goneM', 'addedM', 'ground']);
    expect(json.ground.samples).toBe(4);
  });

  it('exits 2 when it cannot run', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main([dir])).toBe(2);
    expect(await main([dir, dir])).toBe(2);
    expect(await main([dir, dir, '--nonsense'])).toBe(2);
    expect(error).toHaveBeenCalledTimes(3);
  });
});
