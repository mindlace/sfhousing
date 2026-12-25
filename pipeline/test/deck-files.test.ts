// What `build` counts and lists of the bridge decks, and V46 over it.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Deck, DeckPaint } from '../../src/lib/data/decks-codec';
import { encodeGround } from '../../src/lib/data/ground-codec';
import type { LngLat, MeasuredTops, UnseenSlab } from '../lib/decks/artifact';
import { basemapBridges, type BasemapBridge } from '../lib/decks/basemap-bridges';
import type { BridgeRun } from '../lib/decks/runs';
import { gridBounds } from '../lib/ground/terrain';
import { checkV46 } from '../steps/check';
import {
  bridgeCounts,
  EXCUSED_BRIDGES,
  lowCrossings,
  measuredCounts,
  movedCounts,
  notSeenStretches,
  workedOutLongest
} from '../steps/deck-checks';
import { writeDeckFiles } from '../steps/deck-files';
import { readGroundBin } from '../steps/ground-files';
import { lngLatAt, OVERPASS } from './fixtures/mini/mini-decks';
import { MINI } from './helpers';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-deck-files-test-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const basemapFile = join(MINI, 'raw/protomaps-basemap.pmtiles');
const groundFile = join(MINI, 'raw/ground-surface/ground.bin');
const fileOf = (name: string, json: unknown): string => {
  writeFileSync(join(dir, name), JSON.stringify(json));
  return join(dir, name);
};
/** The mini's own decks, or others, written as `build` does. */
const write = (over: Partial<Parameters<typeof writeDeckFiles>[0]> = {}) =>
  writeDeckFiles({
    decksFile: join(MINI, 'raw/bridge-decks/decks.json'),
    measuredFile: join(MINI, 'raw/bridge-decks/measured.json'),
    unseenFile: join(MINI, 'raw/bridge-decks/unseen.json'),
    basemapFile,
    roads: [],
    groundFile,
    outDir: dir,
    live: false,
    ...over
  });

/** A line of places every `step` metres east, from x 0, `y` metres north. */
const eastward = (metres: number, y = 0, step = 20): LngLat[] =>
  Array.from({ length: metres / step + 1 }, (_, i) => lngLatAt(i * step, y));
const deckOf = (
  paint: DeckPaint,
  line: LngLat[],
  topM: number,
  over: Partial<Deck> = {}
): Deck => ({
  id: 'w1',
  structure: null,
  paint,
  slab: true,
  rule: 'measured',
  ends: ['landed', 'landed'],
  lng: Float64Array.from(line, (p) => p[0]),
  lat: Float64Array.from(line, (p) => p[1]),
  topM: new Float32Array(line.length).fill(topM),
  leftM: new Float32Array(line.length).fill(4),
  rightM: new Float32Array(line.length).fill(4),
  ...over
});
const bridgeOf = (paint: DeckPaint, line: LngLat[], flagged = true): BasemapBridge => ({
  paint,
  kind: paint === 'path' || paint === 'rail' ? paint : 'road',
  line,
  flagged
});
const topsOf = (paint: DeckPaint, line: LngLat[], topM: (i: number) => number): MeasuredTops => ({
  paint,
  at: line.map(([lng, lat], i) => [lng, lat, topM(i)])
});
const everywhere = [[-180, -90, 180, 90]] as const;
/** Counts of a build with nothing wrong. */
const passing = { 'decks.count': 1, 'decks.bridges': 1, 'decks.bridges_m': 140 };

describe('V46 every bridge has a deck', () => {
  it('passes the fixture: one bridge road, one deck along it', async () => {
    const { counts } = await write();
    expect(counts).toMatchObject({ 'decks.bridges': 1, 'decks.bridges_m': 140 });
    expect(checkV46(counts, false)).toEqual({
      id: 'V46',
      ok: true,
      detail:
        'decks 1; bridges 1, 140 m; no deck measured; ' +
        'not judged one by one, with under 5 measured places: decks 1, 174 m'
    });
  });

  it('names a bridge with no deck, by place and paint', async () => {
    const { counts } = await write({ decksFile: fileOf('decks.json', []) });
    const { ok, detail } = checkV46(counts, false);
    expect(ok).toBe(false);
    const place = /^no deck on 140 m of major at (-?[\d.]+),(-?[\d.]+); /.exec(detail)!;
    const [lng, lat] = lngLatAt((OVERPASS.fromX + OVERPASS.toX) / 2, OVERPASS.y);
    expect(Number(place[1])).toBeCloseTo(lng, 4);
    expect(Number(place[2])).toBeCloseTo(lat, 4);
  });

  it('names each part of a bridge that has none', () => {
    const line = eastward(200);
    const decks = [deckOf('minor', line.slice(3, 8), 10)]; // 60 to 140 m
    const counts = bridgeCounts([bridgeOf('minor', line)], decks, everywhere, []);
    const missing = Object.entries(counts).filter(([k]) => k.startsWith('decks.no_deck.minor.'));
    // A deck within 2 m: 0 to 58 and 142 to 200 have none, read every 5 m or a little less.
    expect(missing).toHaveLength(2);
    for (const [, metres] of missing) expect(Math.abs(metres - 58)).toBeLessThanOrEqual(3);
    expect(missing[0][0]).not.toBe(missing[1][0]);
  });

  it('does not let the deck of a road over a footbridge stand for the footbridge', () => {
    const line = eastward(100);
    const road = deckOf('major', line, 12);
    const over = (decks: Deck[], paint: DeckPaint) =>
      checkV46(
        { ...passing, ...bridgeCounts([bridgeOf(paint, line)], decks, everywhere, []) },
        false
      );
    expect(over([road], 'path').detail).toMatch(/^no deck on 100 m of path at /);
    expect(over([road], 'rail').ok).toBe(false);
    expect(over([road, deckOf('path', line, 6)], 'path').ok).toBe(true);
    expect(over([road], 'link').ok).toBe(true); // any road's deck stands for a road
  });

  it('does not let a deck stand for the bridge of its group 4 m beside it', () => {
    const [own, beside] = [eastward(100), eastward(100, 4)];
    const counts = bridgeCounts(
      [bridgeOf('highway', own), bridgeOf('link', beside)],
      [deckOf('highway', own, 10)],
      everywhere,
      []
    );
    const { ok, detail } = checkV46({ ...passing, ...counts }, false);
    expect(ok).toBe(false);
    const place = /^no deck on 100 m of link at (-?[\d.]+),(-?[\d.]+); decks /.exec(detail)!;
    const [lng, lat] = lngLatAt(50, 4);
    expect(Number(place[1])).toBeCloseTo(lng, 4);
    expect(Number(place[2])).toBeCloseTo(lat, 5);
  });

  it('counts a line with no slab, and not one 3 m to the side', () => {
    const line = eastward(100);
    const missing = (deck: Deck) =>
      Object.keys(bridgeCounts([bridgeOf('path', line)], [deck], everywhere, [])).filter((k) =>
        k.startsWith('decks.no_deck.')
      ).length;
    expect(missing(deckOf('path', line, 6, { slab: false }))).toBe(0);
    expect(missing(deckOf('path', eastward(100, 1), 6))).toBe(0);
    expect(missing(deckOf('path', eastward(100, 3), 6))).toBe(1);
  });

  it('skips bridges past the archive’s bounds', async () => {
    // The mini has one, a footway 750 m west.
    const flagged = (await basemapBridges(basemapFile)).filter((b) => b.flagged);
    expect(flagged.map((b) => b.paint).toSorted()).toEqual(['major', 'path']);
    expect(bridgeCounts(flagged, [], everywhere, [])['decks.bridges']).toBe(2);
    const { counts } = await write();
    expect(counts['decks.bridges']).toBe(1);
    expect(Object.keys(counts).filter((k) => k.startsWith('decks.no_deck.'))).toEqual([]);
  });

  it('skips bridges past the dataset’s own ground', async () => {
    const { x0, y0 } = await readGroundBin(groundFile);
    // One tile, two north of the mini's ground.
    const north = { x0, y0: y0 - 512, width: 256, height: 256, dm: new Int16Array(256 * 256) };
    const elsewhere = join(dir, 'ground.bin');
    writeFileSync(elsewhere, deflateRawSync(encodeGround(north)));
    expect((await write({ groundFile: elsewhere })).counts['decks.bridges']).toBe(0);
  });

  it('looks past the archive’s bounds on a live build, as the map does', async () => {
    // The footway lies on the mini's ground grid; its bounds stop short of it.
    const { counts } = await write({ live: true });
    expect(counts['decks.bridges']).toBe(2);
    expect(Object.keys(counts).filter((k) => k.startsWith('decks.no_deck.path.'))).toHaveLength(1);
  });

  it('fails a live build whose basemap lacks a tile of the ground grid', async () => {
    const { x0, y0 } = await readGroundBin(groundFile);
    const north = { x0, y0: y0 - 2560, width: 256, height: 512, dm: new Int16Array(256 * 512) };
    const elsewhere = join(dir, 'ground.bin');
    writeFileSync(elsewhere, deflateRawSync(encodeGround(north)));
    const far = (await write({ groundFile: elsewhere })).counts;
    expect(far['decks.basemap_tiles_missing']).toBe(2);
    expect(checkV46(far, false).ok).toBe(true); // a fixture
    const live = {
      ...passing,
      'decks.bytes': 50000,
      ...Object.fromEntries(['road', 'path', 'rail'].map((g) => [`decks.measured_m.${g}`, 100]))
    };
    expect(checkV46({ ...live, 'decks.basemap_tiles_missing': 0 }, false).ok).toBe(true);
    const lacking = checkV46({ ...live, 'decks.basemap_tiles_missing': 1 }, false);
    expect(lacking.ok).toBe(false);
    expect(lacking.detail).toMatch(/^basemap tiles missing under the ground grid 1; decks /);
  });

  it('skips a road the basemap does not flag, and what is past the ground', async () => {
    const line = eastward(100);
    expect(bridgeCounts([bridgeOf('path', line, false)], [], everywhere, [])).toMatchObject({
      'decks.bridges': 0
    });
    const [west, south, , north] = gridBounds(await readGroundBin(groundFile));
    const ground = [west, south, lngLatAt(52, 0)[0], north] as const;
    const counts = bridgeCounts([bridgeOf('minor', line)], [], [...everywhere, ground], []);
    expect(Math.abs(counts['decks.bridges_m'] - 52)).toBeLessThanOrEqual(3);
  });
});

describe('V46 bridges with no deck by ruling', () => {
  const line = eastward(100);
  const excused = [{ name: 'busway', paint: 'path' as const, line, why: 'hidden from above' }];

  it('quotes an excused stretch with its place and reason, and passes', () => {
    const [entry] = EXCUSED_BRIDGES;
    const counts = bridgeCounts(
      [bridgeOf(entry.paint, [...entry.line])],
      [],
      everywhere,
      EXCUSED_BRIDGES.slice(0, 1)
    );
    const { ok, detail } = checkV46({ ...passing, ...counts }, false);
    expect(ok).toBe(true);
    const [lng, lat] = entry.line[0];
    expect(detail).toContain(`${entry.name} 113 m at ${lng}, ${lat} (${entry.why})`);
  });

  it('excuses its own paint and place only', () => {
    const missing = (bridge: BasemapBridge) =>
      Object.keys(bridgeCounts([bridge], [], everywhere, excused)).filter((k) =>
        k.startsWith('decks.no_deck.')
      ).length;
    expect(missing(bridgeOf('path', line))).toBe(0);
    expect(missing(bridgeOf('minor', line))).toBe(1);
    expect(missing(bridgeOf('path', eastward(100, 3)))).toBe(1);
    expect(missing(bridgeOf('path', eastward(200)))).toBe(1); // the 100 m past the entry
  });

  it('fails an entry that is no longer needed', () => {
    const deck = deckOf('path', line, 6);
    const counts = bridgeCounts([bridgeOf('path', line)], [deck], everywhere, excused);
    expect(counts['decks.excused.busway']).toBe(0);
    const { ok, detail } = checkV46({ ...passing, ...counts }, false);
    expect(ok).toBe(false);
    expect(detail).toMatch(/^excused and no longer needed: busway; /);
  });
});

describe('V46 decks are where the LiDAR saw them', () => {
  const line = eastward(200, 0, 2); // 101 places
  const checked = (
    paint: DeckPaint,
    offAt: number,
    offM: number,
    decks = [deckOf(paint, line, 10)]
  ) =>
    checkV46(
      {
        ...passing,
        ...measuredCounts([topsOf(paint, line, (i) => (i < offAt ? 10 + offM : 10))], decks)
      },
      false
    );

  it('counts the metres off by more than 0.5 m, and fails over 5%', () => {
    expect(
      measuredCounts(
        [topsOf('major', line, (i) => [10.5, 9.5, 10.6][i] ?? 10)],
        [deckOf('major', line, 10)]
      )
    ).toEqual({ 'decks.measured_m.road': 202, 'decks.measured_off_m.road': 2 });
    expect(checked('major', 5, 0.6).ok).toBe(true); // 5 of 101
    const { ok, detail } = checked('major', 6, -0.6);
    expect(ok).toBe(false);
    expect(detail).toMatch(/^road decks more than 0\.5 m from the LiDAR on 12 of 202 m, over 5%; /);
    expect(checked('rail', 6, 0.6).ok).toBe(false);
  });

  it('allows a path 0.75 m, for the kerb beside its roadway, and fails one moved by 2 m', () => {
    expect(checked('path', 101, 0.7).ok).toBe(true);
    // A path's own surface is up to 0.6 m over its deck, or 0.25 under it.
    for (const offM of [2 + 0.6, 2 - 0.25, -2 + 0.6, -2 - 0.25])
      expect(checked('path', 101, offM).ok).toBe(false);
  });

  it('judges each group apart: many good roads do not hide the paths', () => {
    const decks = [deckOf('major', line, 10), deckOf('path', eastward(20, 30, 2), 10)];
    const tops = [topsOf('path', eastward(20, 30, 2), () => 12)];
    for (let i = 0; i < 50; i++) tops.push(topsOf('major', line, () => 10));
    expect(checkV46({ ...passing, ...measuredCounts(tops, decks) }, false).ok).toBe(false);
  });

  it('reads the upper of two decks of one group, and no deck at all as off', () => {
    const upper = deckOf('highway', line, 10);
    const lower = deckOf('highway', line, 2, { id: 'w2' });
    expect(checked('highway', 0, 0, [lower, upper]).ok).toBe(true);
    expect(checked('highway', 0, 0, [lower]).ok).toBe(false);
    expect(checked('highway', 0, 0, []).ok).toBe(false);
  });
});

describe('V46 names a deck that has moved', () => {
  const line = eastward(200, 0, 2); // 101 places
  const far = eastward(20, 30, 2); // 11 places
  const good = Array.from({ length: 20 }, () => topsOf('major', line, () => 10));
  const judged = (tops: MeasuredTops[], decks: Deck[]) => {
    const counts = { ...measuredCounts(tops, decks), ...movedCounts(tops, decks) };
    return { counts, ...checkV46({ ...passing, ...counts }, false) };
  };
  const other = (over: Partial<Deck> = {}) => deckOf('major', far, 12, { id: 'w2', ...over });

  it('fails one deck moved by 2 m beside many good ones, by name, whatever its id holds', () => {
    for (const id of ['w2', 'b-122.39411,37.78510', 'w2+w3#2']) {
      const { ok, detail } = judged(
        [...good, topsOf('major', far, () => 10)],
        [deckOf('major', line, 10), other({ id })]
      );
      expect(ok).toBe(false);
      const [problem, next] = detail.split('; ');
      const [lng, lat] = far[5];
      expect(problem).toBe(
        `major deck ${id} at ${lng.toFixed(5)},${lat.toFixed(5)} ` +
          'more than 0.5 m from the LiDAR on 22 m'
      );
      expect(next).toBe('decks 1');
    }
  });

  it('holds a path to its own bar, and fails one off on more than half of its places only', () => {
    const decks = [deckOf('path', line, 10), deckOf('path', far, 12, { id: 'w2' })];
    const tops = (offAt: number, offM: number) => [
      ...Array.from({ length: 20 }, () => topsOf('path', line, () => 10)),
      topsOf('path', far, (i) => (i < offAt ? 12 + offM : 12))
    ];
    expect(judged(tops(11, 0.7), decks).ok).toBe(true);
    expect(judged(tops(5, 0.8), decks).ok).toBe(true); // 5 of 11
    expect(judged(tops(6, 0.8), decks).detail).toMatch(/^path deck w2 at .* on 12 m; decks /);
  });

  it('does not fail a lower deck beside an upper one: each place is its nearest deck’s', () => {
    const upper = deckOf('path', line, 10);
    const lower = deckOf('path', eastward(200, 1, 2), 5, { id: 'w2' });
    const many = [
      ...Array.from({ length: 5 }, () => topsOf('path', line, () => 10)),
      topsOf('path', eastward(200, 1, 2).slice(0, 8), () => 5)
    ];
    const { ok, counts } = judged(many, [upper, lower]);
    expect(ok).toBe(true);
    expect(counts['decks.measured_off_m.path']).toBe(16); // the share holds them to the upper one
    // Moved down by 2 m the lower one is named, though the upper one is over its places.
    const moved = { ...lower, topM: lower.topM.map((m) => m - 2) };
    expect(judged(many, [upper, moved]).detail).toMatch(/^path deck w2 at .* on 16 m; decks /);
  });

  it('does not fail a deck with 4 places off, and counts it as not judged', () => {
    const decks = [deckOf('major', line, 10), other()];
    const four = [...good, topsOf('major', far.slice(0, 4), () => 10)];
    const { ok, counts, detail } = judged(four, decks);
    expect(ok).toBe(true);
    expect(counts).toMatchObject({ 'decks.unjudged': 1, 'decks.unjudged_m': 20 });
    expect(detail).toMatch(/; not judged one by one, with under 5 measured places: decks 1, 20 m$/);
    expect(judged([...good, topsOf('major', far.slice(0, 5), () => 10)], decks).ok).toBe(false);
  });
});

describe('V46 without decks', () => {
  it('is skipped with --skip-tiles, and fails a live build without the artifact', async () => {
    const skipped = { id: 'V46', ok: true, detail: 'decks skipped' };
    expect(checkV46({}, true)).toEqual(skipped);
    expect(checkV46({ 'decks.skipped': 1 }, false)).toEqual(skipped);
    const fixture = await write({ decksFile: null });
    expect(checkV46(fixture.counts, false)).toEqual({
      id: 'V46',
      ok: true,
      detail: 'no deck artifact'
    });
    for (const without of [{ decksFile: null }, { groundFile: null }]) {
      const live = await write({ ...without, live: true });
      expect(checkV46(live.counts, false)).toEqual({
        id: 'V46',
        ok: false,
        detail: 'no decks.bin on a live build'
      });
    }
  });

  it('fails a live build that looked at no bridge or measured no deck of a group', () => {
    const live = {
      ...passing,
      'decks.bytes': 50000,
      'decks.measured_m.road': 100,
      'decks.measured_m.path': 100,
      'decks.measured_m.rail': 100
    };
    expect(checkV46(live, false).ok).toBe(true);
    const { ['decks.measured_m.rail']: _rail, ...noRail } = live;
    expect(checkV46(noRail, false).detail).toMatch(/^no rail deck measured; /);
    expect(checkV46({ ...live, 'decks.bridges': 0 }, false).detail).toMatch(
      /^no bridge looked at; /
    );
    expect(checkV46({ ...passing, 'decks.bridges': 0 }, false).ok).toBe(true); // a fixture
  });
});

describe('the decks in the build report', () => {
  it('counts decks and metres by rule, end and paint', async () => {
    const { counts } = await write();
    expect(counts).toMatchObject({
      'decks.metres': 174, // 140 m and its two approaches, 20 and 14 m
      'decks.rule.measured': 1,
      'decks.rule.measured_m': 174,
      'decks.rule.worked-out': 0,
      'decks.rule.worked-out_m': 0,
      'decks.paint.major': 1,
      'decks.paint.major_m': 174,
      'decks.paint.path': 0,
      'decks.ends.landed': 1,
      'decks.ends.landed_m': 87, // half its length to each end
      'decks.ends.solid_m': 87,
      'decks.ends.square_m': 0
    });
  });

  it('lists the ten longest worked out, and no other', () => {
    const decks = Array.from({ length: 12 }, (_, i) =>
      deckOf('path', eastward(20 * (i + 1)), 5, { id: `w${i}`, rule: 'worked-out' })
    );
    const list = workedOutLongest([...decks, deckOf('path', eastward(900), 5)]);
    expect(list.map((d) => d.id)).toEqual([
      'w11',
      'w10',
      'w9',
      'w8',
      'w7',
      'w6',
      'w5',
      'w4',
      'w3',
      'w2'
    ]);
    expect(list[0]).toMatchObject({ paint: 'path', metres: 240 });
    const [lng, lat] = lngLatAt(120, 0);
    expect(list[0].lngLat[0]).toBeCloseTo(lng, 4);
    expect(list[0].lngLat[1]).toBeCloseTo(lat, 4);
  });

  it('lists the stretches not seen, longest first, and totals the rest', async () => {
    const line = eastward(40, 0, 2);
    type Why = UnseenSlab['at'][number][4];
    const at = (from: number, to: number, why: Why): UnseenSlab['at'] =>
      line.slice(from, to).map(([lng, lat], i) => [lng, lat, 10 + i, 5, why]);
    const unseen: UnseenSlab[] = [
      { id: 'w1', paint: 'path', at: [...at(0, 2, 'not seen'), ...at(8, 12, 'not seen')] },
      { id: 'w2', paint: 'major', at: [...at(0, 5, 'under a deck'), ...at(5, 7, 'no point')] }
    ];
    expect(notSeenStretches(unseen)).toEqual([
      { id: 'w1', paint: 'path', metres: 8, overGroundM: 8, lngLat: line[10] },
      { id: 'w1', paint: 'path', metres: 4, overGroundM: 6, lngLat: line[1] }
    ]);
    const { counts, lists } = await write({ unseenFile: fileOf('unseen.json', unseen) });
    expect(counts).toMatchObject({
      'decks.unseen.not_seen_m': 12,
      'decks.unseen.under_a_deck_m': 10,
      'decks.unseen.no_point_m': 4
    });
    expect(lists?.notSeen).toHaveLength(2);
  });

  it('lists the flagged runs that cross a road less than 2 m over it, away from their ends', async () => {
    const ground = await readGroundBin(groundFile);
    // Level ground at 23 m on Mission Street, x 16.
    const line = [lngLatAt(-20, OVERPASS.y), lngLatAt(50, OVERPASS.y)];
    const run = (over: Partial<BridgeRun> = {}) =>
      ({
        id: 'w1',
        paint: 'major',
        kind: 'road',
        line,
        flagged: true,
        crosses: [{ alongM: 36, kind: 'road' }],
        ...over
      }) as BridgeRun;
    const deck = (topM: number) => [deckOf('major', line, topM)];
    expect(lowCrossings([run()], deck(24), ground)).toEqual([
      { id: 'w1', paint: 'major', overRoadM: 1, lngLat: [expect.any(Number), expect.any(Number)] }
    ]);
    expect(lowCrossings([run()], deck(25.1), ground)).toEqual([]);
    expect(lowCrossings([run({ flagged: false })], deck(24), ground)).toEqual([]);
    for (const crosses of [
      [{ alongM: 36, kind: 'path' as const }],
      [{ alongM: 3, kind: 'road' as const }],
      [{ alongM: 67, kind: 'road' as const }]
    ])
      expect(lowCrossings([run({ crosses })], deck(24), ground)).toEqual([]);
  });

  it('has empty lists on the fixture, and none without decks', async () => {
    expect((await write()).lists).toEqual({ workedOutLongest: [], notSeen: [], lowCrossings: [] });
    expect((await write({ decksFile: null })).lists).toBeNull();
  });
});
