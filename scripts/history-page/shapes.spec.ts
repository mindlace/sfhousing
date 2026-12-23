import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { historyFeed } from '../../src/lib/history/feed';
import {
  parseHistoryFile,
  ringOf,
  type HistoryRecord,
  type NewBuilding,
  type Project,
  type Thing
} from '../../src/lib/history/file';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '../../src/lib/plan/geometry';
import { fnv1a32, generateForUnits } from '../../src/lib/generator';
import { standsOf } from '../../src/lib/map/ground/stand';
import { meshFeatures } from '../../src/lib/map/mesh/build';
import { lngLatToTile } from '../../src/lib/map/mesh/test/fixture-tiles';
import { featureIn, groundVertices } from '../../src/lib/map/mesh/test/ground-vertices';
import { hillGrid, offset } from '../../src/lib/map/test/hill-grid';
import { areaD, EndType, FillRule, inflatePathsD, intersectD, JoinType } from 'clipper2-ts';
import {
  buildShapes,
  cutLot,
  encodeRing,
  lotsWithoutRing,
  overlapsOf,
  shapesOf,
  TILE_SURVEY_DAY
} from './shapes';
import { CAMPUS_LOTS } from './campus-lots';
import { OUTLIVES } from './outlives';
import { unionByHeight, type TileParts } from './tiles';

const FIXTURE = 'e2e/fixtures/data/fixture-0/parcels';
const lots = new Map<string, ParcelRecord>(
  ['50_25', '51_25']
    .flatMap((cell) =>
      decodeParcelChunk(JSON.parse(readFileSync(`${FIXTURE}/${cell}.json`, 'utf8')))
    )
    .map((r) => [r.id, r])
);

/** A square tile building of `sideM` metres at the lot's label point. */
function square(lot: string, sideM: number, topM: number) {
  const [lng, lat] = lots.get(lot)!.labelPoint;
  const dx = sideM / 2 / M_PER_DEG_LNG;
  const dy = sideM / 2 / M_PER_DEG_LAT;
  return {
    ring: [
      [lng - dx, lat - dy],
      [lng + dx, lat - dy],
      [lng + dx, lat + dy],
      [lng - dx, lat + dy]
    ] as [number, number][],
    topM
  };
}

/** A tile building of `widthM` east by `depthM` north at the lot's label point. */
function rect(lot: string, widthM: number, depthM: number, topM: number) {
  const [lng, lat] = lots.get(lot)!.labelPoint;
  const dx = widthM / 2 / M_PER_DEG_LNG;
  const dy = depthM / 2 / M_PER_DEG_LAT;
  return {
    ring: [
      [lng - dx, lat - dy],
      [lng + dx, lat - dy],
      [lng + dx, lat + dy],
      [lng - dx, lat + dy]
    ] as [number, number][],
    topM
  };
}

const tiles: TileParts = new Map([
  ['3512001', [square('3512001', 15, 12)]],
  ['3512002', [square('3512002', 15, 15), square('3512002', 6, 30)]],
  ['3512006', [square('3512006', 15, 9)]],
  ['3512010', [square('3512010', 15, 18)]],
  ['3512011', [square('3512011', 15, 18)]]
]);

function building(id: string, lotIds: string[], o: Partial<NewBuilding> = {}): NewBuilding {
  return {
    id,
    project: id,
    lots: lotIds,
    kind: 'building',
    filedAs: 'building',
    homes: 20,
    stories: 5,
    certificates: [],
    images: [],
    documents: [],
    imageRead: false,
    homesPermitted: 20,
    ...o
  };
}

function recordOf(things: Thing[], factLots: string[] = []): HistoryRecord {
  const byProject = new Map<string, Thing[]>();
  for (const t of things) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
  const projects: Project[] = [...byProject].map(([id, list]) => ({
    id,
    name: id,
    bucket: 0,
    things: list
  }));
  return {
    form: 1,
    recordDate: '2026-12-04',
    rulerStart: '2005-01-01',
    source: { thingsKey: 'things', projectsKey: 'projects' },
    projects,
    lots: factLots.map((lot) => ({ lot, cleared: { day: '2019-05-01' } }))
  };
}

const decoded = (ring: number[], anchor: [number, number]) => ringOf(ring, anchor);

/** The fixture's lots and a campus-sized one, 120 m square, at 3512001's label point. */
const withBig = new Map(lots).set('9900001', {
  ...lots.get('3512001')!,
  id: '9900001',
  polygon: [
    [
      [-60, -60],
      [60, -60],
      [60, 60],
      [-60, 60]
    ]
  ],
  areaM2: 14_400
});

describe('shapes', () => {
  it('takes the survey shape for a lone building delivered before the survey day', () => {
    const r = recordOf([building('permit:1', ['3512002'], { delivered: '2015-06-01' })]);
    const shapes = buildShapes(r, lots, tiles, 'v1');
    expect(shapes.datasetVersion).toBe('v1');
    expect(shapes.tileSurveyDay).toBe(TILE_SURVEY_DAY);
    const s = shapes.buildings['permit:1'];
    expect(s.by).toBe('survey');
    expect(s.stories).toBe(5);
    expect(s.parts.map((p) => p.topM)).toEqual([15, 30]);
    expect(shapes.lots['3512002'].tileTopM).toBe(30);
    // The rings are the tile's, around the lot's anchor.
    const anchor = shapes.lots['3512002'].anchor;
    const ring = decoded(s.parts[0].ring, anchor);
    tiles.get('3512002')![0].ring.forEach(([lng, lat], i) => {
      expect(Math.abs(ring[i][0] - lng) * M_PER_DEG_LNG).toBeLessThan(0.06);
      expect(Math.abs(ring[i][1] - lat) * M_PER_DEG_LAT).toBeLessThan(0.06);
    });
  });

  it('writes the stored ground for a copied shape and none for a made one', () => {
    const ground: [number, number] = [82.4, 79.1];
    const on: TileParts = new Map(
      [...tiles].map(([lot, parts]) => [lot, parts.map((p) => ({ ...p, ground }))])
    );
    const r = recordOf([
      building('copied', ['3512002'], { delivered: '2015-06-01' }),
      building('massed', ['3512001'], { delivered: '2025-06-01' }),
      building('flat', ['3512006'], { delivered: '2025-06-01', homes: null, homesPermitted: null })
    ]);
    const groundsOf = (from: TileParts) => {
      const shapes = buildShapes(r, lots, from, 'v1');
      expect(['copied', 'massed', 'flat'].map((id) => shapes.buildings[id].by)).toEqual([
        'survey',
        'generator',
        'lot'
      ]);
      return Object.fromEntries(
        Object.entries(shapes.buildings).map(([id, s]) => [
          id,
          s.parts.map((p) => ('ground' in p ? p.ground : 'none'))
        ])
      );
    };
    const { copied, massed, flat } = groundsOf(on);
    expect(copied).toEqual([ground, ground]);
    expect(new Set([...massed, ...flat])).toEqual(new Set(['none']));
    // Tiles with no stored ground, as an older dataset's: the field is left out.
    expect(groundsOf(tiles).copied).toEqual(['none', 'none']);
  });

  it('stands a copied building where the tiles stand their own, part by part', () => {
    // Two buildings wall to wall on one lot, of one height on different ground, and the first
    // one's tower: two decimals, as the tiles store them, some on the half decimetre.
    const at = lots.get('3512002')!.labelPoint;
    const box = (eastM: number, wideM: number, topM: number, ground: [number, number]) => ({
      lot: '3512002',
      topM,
      ground,
      polygon: [
        [
          [0, 0],
          [wideM, 0],
          [wideM, 14],
          [0, 14],
          [0, 0]
        ].map(([x, y]) => offset(eastM + x, y - 7, at))
      ]
    });
    const pieces = [
      box(-8, 8, 15, [82.45, 79.15]),
      box(0, 8, 15, [85.27, 83.05]),
      box(-6, 4, 24, [82.45, 79.15])
    ];
    const r = recordOf([building('permit:1', ['3512002'], { delivered: '2015-06-01' })]);
    const shapes = buildShapes(r, lots, unionByHeight(pieces), 'v1');
    const file = parseHistoryFile(JSON.parse(JSON.stringify({ record: r, shapes })));
    const grid = hillGrid((e) => 60 + e / 5, { at });
    const [cell] = historyFeed(file).update.cells;
    expect(cell.partCount).toBe(3);
    const copied = standsOf(grid, cell);

    const tile = lngLatToTile(at, 15);
    const extent = 4096;
    const drawn = pieces.map(({ topM, ground: [groundM, groundMinM], polygon }) => {
      const feature = featureIn(tile, extent, 'x', polygon, { heightM: topM, groundM, groundMinM });
      const vertices = groundVertices(meshFeatures([feature], 100, { grid, tile, extent })[0]);
      const stands = (foot: boolean) => [
        ...new Set(vertices.filter((v) => (v.z === 0) === foot).map((v) => v.standM))
      ];
      expect(stands(false)).toHaveLength(1);
      // A tile's wall goes down vertex by vertex, in decimetres; a copy's is as deep as its deepest.
      return [stands(false)[0], Math.min(...stands(true))];
    });
    expect(drawn.map(([baseM]) => baseM)).toEqual([82.5, 85.3, 82.5]);
    drawn.forEach(([baseM, footM], k) => {
      expect(copied[2 * k]).toBe(Math.fround(baseM));
      expect(Math.abs(copied[2 * k + 1] - footM)).toBeLessThan(0.1);
    });
  });

  it("takes the generator's shape for one delivered after it, with homes and stories", () => {
    const r = recordOf([
      building('permit:2', ['3512001'], { delivered: '2024-06-01', homes: 30, stories: 6 }),
      // Never delivered: the generator's too.
      building('permit:3', ['3512006'], { homes: 12, stories: 4, homesPermitted: 12 })
    ]);
    const shapes = buildShapes(r, lots, tiles, 'v1');
    const s = shapes.buildings['permit:2'];
    expect(s.by).toBe('generator');
    expect(s.stories).toBe(6);
    expect(['podium', 'walkup', 'midrise']).toContain(s.typology);
    expect(Math.max(...s.parts.map((p) => p.topM))).toBeGreaterThan(15);
    expect(shapes.buildings['permit:3'].by).toBe('generator');
    expect(shapes.buildings['permit:3'].stories).toBe(4);
    // The same inputs give the same shape: the seed is the thing's id.
    expect(buildShapes(r, lots, tiles, 'v1').buildings['permit:2']).toEqual(s);
  });

  it("takes the generator's shape for one delivered later in the survey's year", () => {
    expect(TILE_SURVEY_DAY).toBe('2023-04-20');
    const r = recordOf([
      building('permit:13', ['3512002'], { delivered: '2023-04-20' }),
      building('permit:14', ['3512001'], { delivered: '2023-04-21' }),
      building('permit:15', ['3512010'], { delivered: '2023-12-31' })
    ]);
    const shapes = buildShapes(r, lots, tiles, 'v1');
    expect(shapes.buildings['permit:13'].by).toBe('survey');
    expect(shapes.buildings['permit:14'].by).toBe('generator');
    expect(shapes.buildings['permit:15'].by).toBe('generator');
  });

  it('takes the lot ring as a footprint when there are no homes', () => {
    const r = recordOf([
      building('permit:4', ['3512005'], { homes: null, homesPermitted: null }),
      building('permit:5', ['3512007'], { stories: null }),
      // Before the survey, lone, but no tile building on its lot: no survey shape.
      building('permit:6', ['3512008'], {
        homes: null,
        homesPermitted: null,
        delivered: '2010-01-01'
      })
    ]);
    const shapes = buildShapes(r, lots, tiles, 'v1');
    for (const id of ['permit:4', 'permit:5', 'permit:6']) {
      const s = shapes.buildings[id];
      expect(s.by).toBe('lot');
      expect(s.stories).toBe(0);
      expect(s.parts.every((p) => p.topM === 0)).toBe(true);
      const lot = r.projects.flatMap((p) => p.things).find((t) => t.id === id)!.lots[0];
      expect(s.parts[0].ring).toEqual(shapes.lots[lot].ring);
    }
  });

  it('gives every building on a lot of two new buildings the generator’s shape', () => {
    const r = recordOf([
      building('permit:7', ['3512010'], { delivered: '2008-01-01' }),
      building('permit:8', ['3512010', '3512011'], { delivered: '2016-01-01' }),
      // A oneBuilding pair is one building, alone on its lot: the survey's, on its first permit.
      building('permit:9', ['3512001'], { delivered: '2012-01-01', oneBuilding: ['permit:10'] }),
      building('permit:10', ['3512001'], {
        project: 'permit:9',
        delivered: '2012-02-01',
        filedAs: 'alteration'
      })
    ]);
    const shapes = buildShapes(r, lots, tiles, 'v1');
    expect(shapes.buildings['permit:7'].by).toBe('generator');
    expect(shapes.buildings['permit:8'].by).toBe('generator');
    expect(shapes.buildings['permit:9'].by).toBe('survey');
    expect(shapes.buildings['permit:10']).toBeUndefined();
  });

  it('encodes rings as delta decimetres that ringOf decodes', () => {
    const anchor: [number, number] = [-122.4185, 37.7601];
    const ring: [number, number][] = [
      [anchor[0] + 12.34 / M_PER_DEG_LNG, anchor[1] - 5.67 / M_PER_DEG_LAT],
      [anchor[0] + 22.31 / M_PER_DEG_LNG, anchor[1] - 5.62 / M_PER_DEG_LAT],
      [anchor[0] + 22.38 / M_PER_DEG_LNG, anchor[1] + 9.04 / M_PER_DEG_LAT],
      // A closing vertex is dropped.
      [anchor[0] + 12.34 / M_PER_DEG_LNG, anchor[1] - 5.67 / M_PER_DEG_LAT]
    ];
    const encoded = encodeRing(ring, anchor);
    expect(encoded).toEqual([123, -57, 100, 1, 1, 146]);
    const back = ringOf(encoded, anchor);
    expect(back).toHaveLength(3);
    back.forEach(([lng, lat], i) => {
      expect(Math.abs(lng - ring[i][0]) * M_PER_DEG_LNG).toBeLessThanOrEqual(0.05 + 1e-9);
      expect(Math.abs(lat - ring[i][1]) * M_PER_DEG_LAT).toBeLessThanOrEqual(0.05 + 1e-9);
    });
  });

  it('gives every lot the file draws a ring, and names the lots without one', () => {
    const r = recordOf(
      [
        building('permit:11', ['3512012', '9999001'], { homes: null, homesPermitted: null }),
        {
          id: 'permit:12',
          project: 'permit:12',
          lots: ['3512013'],
          kind: 'demolition',
          homesRemoved: 1,
          completed: '2012-01-01'
        }
      ],
      ['3512014']
    );
    const shapes = buildShapes(r, lots, tiles, 'v1');
    expect(Object.keys(shapes.lots)).toEqual(['3512012', '3512013', '3512014']);
    expect(shapes.lots['3512013'].tileTopM).toBeNull();
    expect(shapes.lots['3512012'].anchor).toEqual(lots.get('3512012')!.labelPoint);
    expect(lotsWithoutRing(r, lots)).toEqual(['9999001']);
    // A building whose other lot has no record keeps the rings of the lots that have one.
    expect(shapes.buildings['permit:11'].parts).toHaveLength(1);
  });

  it('drops parts with no area and needles over the body from the tile parts', () => {
    const [lng, lat] = lots.get('3512002')!.labelPoint;
    const flat: [number, number][] = [
      [lng, lat],
      [lng + 0.0001, lat],
      [lng + 0.0002, lat]
    ];
    const withNeedles: TileParts = new Map([
      [
        '3512002',
        [
          square('3512002', 15, 15),
          // 16 m² standing 15 m over the body: a needle.
          square('3512002', 4, 30),
          // 16 m² only 6 m over it: kept.
          square('3512002', 4, 21),
          { ring: flat, topM: 50 }
        ]
      ]
    ]);
    const r = recordOf([building('permit:16', ['3512002'], { delivered: '2015-06-01' })]);
    const shapes = buildShapes(r, lots, withNeedles, 'v1');
    expect(shapes.buildings['permit:16'].by).toBe('survey');
    expect(shapes.buildings['permit:16'].parts.map((p) => p.topM)).toEqual([15, 21]);
    expect(shapes.lots['3512002'].tileTopM).toBe(21);
  });

  it("takes the generator's shape, and no tile roof, where the survey is a sliver", () => {
    const slivers: TileParts = new Map([
      // 4 m² on a 300 m² lot: under a quarter of any massing, and under 20 m².
      ['3512001', [square('3512001', 2, 12)]],
      ['3512008', [square('3512008', 2, 12)]],
      // 25 m², 2.5 m thick, on an 800 m² lot: a body, but under half the massing of 30 homes.
      ['3512019', [square('3512019', 5, 10)]]
    ]);
    const r = recordOf([
      building('permit:17', ['3512001'], { delivered: '2015-06-01', homes: 12, stories: 4 }),
      building('permit:18', ['3512008'], {
        delivered: '2015-06-01',
        homes: null,
        homesPermitted: null
      }),
      building('permit:26', ['3512019'], { delivered: '2015-06-01', homes: 30, stories: 3 })
    ]);
    const { shapes, notes } = shapesOf(r, lots, slivers, 'v1');
    expect(shapes.buildings['permit:17'].by).toBe('generator');
    expect(shapes.buildings['permit:18'].by).toBe('lot');
    expect(shapes.buildings['permit:26'].by).toBe('generator');
    for (const lot of ['3512001', '3512008']) expect(shapes.lots[lot].tileTopM).toBeNull();
    // The refused body's lot keeps its roof, so the map hides it until the hand-over.
    expect(shapes.lots['3512019'].tileTopM).toBe(10);
    expect(notes.sliverLots).toEqual(['3512001', '3512008']);
    const refused = notes.surveyShares.find((s) => s.id === 'permit:26')!;
    expect(refused.taken).toBe(false);
    expect(refused.surveyM2).toBeCloseTo(25, 0);
    expect(refused.generatorM2!).toBeGreaterThan(100);
  });

  it("seeds the generator with the thing's id and masses the counted homes, else the permitted", () => {
    const r = recordOf([
      // Delivered: the certificates' 30 homes, not the permit's 20.
      building('permit:19', ['3512019'], {
        delivered: '2024-06-01',
        certificates: [{ day: '2024-06-01', homes: 30 }],
        homes: 30,
        homesPermitted: 20,
        stories: 5
      }),
      // Not delivered: the permit's 12, not the 40 of its homes figure.
      building('permit:20', ['3512017'], { homes: 40, homesPermitted: 12, stories: 4 })
    ]);
    const shapes = buildShapes(r, lots, tiles, 'v1');
    const expected = (id: string, lot: string, homes: number, stories: number) => {
      const built = generateForUnits([lots.get(lot)!], homes, stories, fnv1a32(id), stories)!;
      return built.parts.map((p) => ({
        ring: encodeRing(p.footprint, lots.get(lot)!.labelPoint),
        topM: p.topM
      }));
    };
    expect(shapes.buildings['permit:19'].parts).toEqual(expected('permit:19', '3512019', 30, 5));
    expect(shapes.buildings['permit:20'].parts).toEqual(expected('permit:20', '3512017', 12, 4));
  });

  it('gives a footprint and a note when the generator throws', () => {
    const r = recordOf([building('permit:21', ['3512019'], { delivered: '2024-06-01' })]);
    const { shapes, notes } = shapesOf(r, lots, tiles, 'v1', {
      generate: () => {
        throw new Error('no massing');
      }
    });
    expect(shapes.buildings['permit:21'].by).toBe('lot');
    expect(notes.generatorErrors).toEqual([{ id: 'permit:21', message: 'no massing' }]);
  });

  it('cuts a lot among the buildings that rise on it together, and none overlap', () => {
    const r = recordOf([
      building('permit:22', ['3512017'], {
        workBegan: '2015-01-01',
        delivered: '2016-06-01',
        homes: 10,
        homesPermitted: 10,
        stories: 3
      }),
      building('permit:23', ['3512017'], {
        workBegan: '2015-03-01',
        delivered: '2016-09-01',
        homes: 30,
        homesPermitted: 30,
        stories: 3
      }),
      // After both have ended: the whole lot again.
      building('permit:24', ['3512017'], {
        workBegan: '2024-01-01',
        delivered: '2025-06-01',
        homes: 30,
        homesPermitted: 30,
        stories: 3
      })
    ]);
    const { shapes, notes } = shapesOf(r, lots, new Map(), 'v1');
    expect(shapes.lots['3512017'].twins).toBeUndefined();
    // The tiles' twins (W3): kept on the lot hidden with them, and those apart in the notes.
    const twinned = shapesOf(r, lots, new Map(), 'v1', {
      twins: {
        twins: new Map([['3512017', ['9999001']]]),
        apart: [{ lot: '3512017', outside: '9999002' }]
      }
    });
    expect(twinned.shapes.lots['3512017'].twins).toEqual(['9999001']);
    expect(twinned.notes.twins).toEqual([{ lot: '3512017', twins: ['9999001'] }]);
    expect(twinned.notes.twinsApart).toEqual([{ lot: '3512017', outside: '9999002' }]);
    expect(notes.sharedLots).toEqual([{ lot: '3512017', buildings: ['permit:22', 'permit:23'] }]);
    expect(shapes.buildings['permit:22'].by).toBe('generator');
    expect(shapes.buildings['permit:23'].by).toBe('generator');
    const overlaps = overlapsOf({ record: r, shapes });
    expect(overlaps.map((o) => [o.a, o.b])).toEqual([['permit:22', 'permit:23']]);
    expect(overlaps.every((o) => o.areaM2 <= 1)).toBe(true);
    // The pieces follow the homes: the smaller building's massing is the smaller.
    const area = (id: string) =>
      Math.max(...shapes.buildings[id].parts.map((p) => polygonArea(p.ring)));
    expect(area('permit:22')).toBeLessThan(area('permit:23'));
    const alone = buildShapes(
      recordOf([r.projects.flatMap((p) => p.things).find((t) => t.id === 'permit:24')!]),
      lots,
      new Map(),
      'v1'
    );
    expect(shapes.buildings['permit:24']).toEqual(alone.buildings['permit:24']);
  });

  it('cuts a shared lot in halves by homes until each part holds one building', () => {
    const square40: ParcelRecord = {
      ...lots.get('3512017')!,
      polygon: [
        [
          [-20, -20],
          [20, -20],
          [20, 20],
          [-20, 20]
        ]
      ],
      areaM2: 1600
    };
    const path = (rec: ParcelRecord) => rec.polygon[0].map(([x, y]) => ({ x, y }));
    const aspect = (rec: ParcelRecord) => {
      const xs = rec.polygon.flat().map(([x]) => x);
      const ys = rec.polygon.flat().map(([, y]) => y);
      const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
      return Math.max(w, h) / Math.min(w, h);
    };
    for (const n of [4, 48]) {
      const pieces = cutLot(square40, Array(n).fill(1));
      expect(pieces).toHaveLength(n);
      for (const piece of pieces) {
        // Equal shares, less a 0.1 m margin round each plot.
        expect(piece.areaM2).toBeGreaterThan(1600 / n - 10);
        expect(piece.areaM2).toBeLessThan(1600 / n - 1);
        // Plots near square, not one row of strips (48 strips would be 48 to 1); a group of
        // three splits one and two, so a plot can be a third as wide as it is long.
        expect(aspect(piece)).toBeLessThanOrEqual(n === 4 ? 1.01 : 3.2);
      }
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
          // Apart by more than the file's decimetres can move a corner (0.07 m).
          const grown = (rec: ParcelRecord) =>
            inflatePathsD([path(rec)], 0.09, JoinType.Miter, EndType.Polygon);
          const shared = intersectD(grown(pieces[i]), grown(pieces[j]), FillRule.NonZero, 3);
          expect(shared.reduce((sum, q) => sum + areaD(q), 0)).toBe(0);
        }
    }
    // Homes 10, 10 and 20: halves [10, 10] and [20], then quarters.
    const byHomes = cutLot(square40, [10, 10, 20]).map((p) => p.areaM2);
    [400, 400, 800].forEach((want, k) => expect(Math.abs(byHomes[k] - want)).toBeLessThan(15));
  });

  it('takes the survey where homes or stories are unknown when its largest part is a body', () => {
    const parts: TileParts = new Map([
      // 64 m² of a 300 m² lot, 4 m thick: a body, though under a quarter of the lot.
      ['3512008', [square('3512008', 8, 12)]],
      // 40 m², 1.8 m thick: a strip along the lot's edge.
      ['3512009', [rect('3512009', 2, 20, 12)]]
    ]);
    const unknown = { delivered: '2015-06-01', homes: null, homesPermitted: null };
    const r = recordOf([
      building('permit:27', ['3512008'], unknown),
      building('permit:28', ['3512009'], unknown)
    ]);
    const { shapes, notes } = shapesOf(r, lots, parts, 'v1');
    expect(shapes.buildings['permit:27'].by).toBe('survey');
    expect(shapes.lots['3512008'].tileTopM).toBe(12);
    expect(shapes.buildings['permit:28'].by).toBe('lot');
    expect(shapes.lots['3512009'].tileTopM).toBeNull();
    expect(notes.sliverLots).toEqual(['3512009']);
  });

  it('refuses a strip where homes are known, though it covers half the massing', () => {
    // Four strips 1.5 m thick and 30 m long, 180 m² together on a 300 m² lot.
    const strips = [-6, -2, 2, 6].map((dx) => {
      const p = rect('3512010', 1.5, 30, 9);
      const shift = dx / M_PER_DEG_LNG;
      return { ...p, ring: p.ring.map(([x, y]): [number, number] => [x + shift, y]) };
    });
    const r = recordOf([
      building('permit:29', ['3512010'], { delivered: '2015-06-01', homes: 2, stories: 2 })
    ]);
    const { shapes } = shapesOf(r, lots, new Map([['3512010', strips]]), 'v1');
    // The strips cover more than half the massing, yet none is 2 m thick.
    const massing = shapes.buildings['permit:29'];
    expect(massing.by).toBe('generator');
    const footprint = Math.max(...massing.parts.map((p) => polygonArea(p.ring)));
    expect(180).toBeGreaterThanOrEqual(0.5 * footprint);
    expect(shapes.lots['3512010'].tileTopM).toBeNull();
  });

  it('gives a lot with no building of the file a roof where its largest part is 2 m thick', () => {
    const parts: TileParts = new Map([
      ['3512012', [square('3512012', 5, 7)]],
      ['3512013', [rect('3512013', 1.5, 30, 7)]]
    ]);
    const r = recordOf([building('permit:30', ['3512014'])], ['3512012', '3512013']);
    const { shapes } = shapesOf(r, lots, parts, 'v1');
    expect(shapes.lots['3512012'].tileTopM).toBe(7);
    expect(shapes.lots['3512013'].tileTopM).toBeNull();
  });

  it('names a lot whose ring collapses as a lot without a ring', () => {
    const tiny: ParcelRecord = {
      ...lots.get('3512012')!,
      id: '9999002',
      polygon: [
        [
          [0, 0],
          [0.01, 0],
          [0.01, 0.01],
          [0, 0.01]
        ]
      ]
    };
    const r = recordOf([building('permit:25', ['9999002'], { homes: null })]);
    const { shapes, notes } = shapesOf(r, new Map([...lots, ['9999002', tiny]]), tiles, 'v1');
    expect(shapes.lots['9999002']).toBeUndefined();
    expect(notes.lotsWithoutRing).toEqual(['9999002']);
  });
});

/** A rect of `widthM` by `depthM` whose south-west corner is `eastM`, `northM` from the lot's label point. */
function placed(
  lot: string,
  eastM: number,
  northM: number,
  widthM: number,
  depthM: number,
  topM: number
) {
  const [lng, lat] = lots.get(lot)!.labelPoint;
  const x = (m: number) => lng + m / M_PER_DEG_LNG;
  const y = (m: number) => lat + m / M_PER_DEG_LAT;
  return {
    ring: [
      [x(eastM), y(northM)],
      [x(eastM + widthM), y(northM)],
      [x(eastM + widthM), y(northM + depthM)],
      [x(eastM), y(northM + depthM)]
    ] as [number, number][],
    topM
  };
}

describe('what the real record showed (17 December 2026)', () => {
  const unknown = { delivered: '2015-06-01', homes: null, homesPermitted: null };

  it('R64: measures the joined ground of parts that touch, so a pitched roof cut in bands is one house (128 27th Av)', () => {
    // Three bands 2 m wide and 10 m deep, side by side, each 1.7 m thick; joined, 6 m by 10 m.
    const bands = [0, 2, 4].map((east, k) => placed('3512012', east - 3, -5, 2, 10, 6 + k));
    const { shapes, notes } = shapesOf(
      recordOf([building('permit:31', ['3512012'], unknown)]),
      lots,
      new Map([['3512012', bands]]),
      'v1'
    );
    expect(shapes.buildings['permit:31'].by).toBe('survey');
    expect(shapes.lots['3512012'].tileTopM).toBe(8);
    const share = notes.surveyShares.find((x) => x.id === 'permit:31')!;
    expect(share.largestM2).toBeCloseTo(60, 0);
    expect(share.thickM).toBeCloseTo(3.75, 1);
  });

  it('R64: still refuses an L of two edge strips, joined (34 Shannon)', () => {
    const strips = [placed('3512005', -8, -8, 1.5, 16, 8), placed('3512005', -8, -8, 16, 1.5, 8)];
    const { shapes } = shapesOf(
      recordOf([building('permit:32', ['3512005'], unknown)]),
      lots,
      new Map([['3512005', strips]]),
      'v1'
    );
    expect(shapes.buildings['permit:32'].by).toBe('lot');
    expect(shapes.lots['3512005'].tileTopM).toBeNull();
  });

  it('R66: with homes unknown, takes the survey only where it covers half the lots or the lots are under 1,000 m²', () => {
    // 3512015 (960 m²) and 3512016 (600 m²): 1,560 m² together.
    const small = new Map([['3512015', [square('3512015', 8, 12)]]]);
    const large = new Map([['3512015', [square('3512015', 28, 12)]]]);
    const twoLots = recordOf([building('permit:33', ['3512015', '3512016'], unknown)]);
    const campus = shapesOf(twoLots, lots, small, 'v1');
    // A 64 m² body on 1,560 m² of lots: a campus whose older buildings would vanish.
    expect(campus.shapes.buildings['permit:33'].by).toBe('lot');
    // Its lot keeps its roof: the tile building stays in view (R65).
    expect(campus.shapes.lots['3512015'].tileTopM).toBe(12);
    expect(shapesOf(twoLots, lots, large, 'v1').shapes.buildings['permit:33'].by).toBe('survey');
    // One lot of 960 m²: under 1,000 m², the body is the building.
    const oneLot = recordOf([building('permit:34', ['3512015'], unknown)]);
    expect(shapesOf(oneLot, lots, small, 'v1').shapes.buildings['permit:34'].by).toBe('survey');
    // Homes of 0 are unknown homes.
    const none = recordOf([
      building('permit:35', ['3512015', '3512016'], { ...unknown, homes: 0, homesPermitted: 0 })
    ]);
    expect(shapesOf(none, lots, small, 'v1').shapes.buildings['permit:35'].by).toBe('lot');
  });

  it('R67: keeps the 3 m floor for a roof only where every building on the lot has homes or stories unknown', () => {
    // 50 m², 2.5 m thick: a body at 2 m, not at 3 m.
    const parts = new Map([['3512008', [rect('3512008', 2.5, 20, 9)]]]);
    const mixed = recordOf([
      building('permit:36', ['3512008'], { delivered: '2012-01-01' }),
      building('permit:37', ['3512008'], {
        delivered: '2016-01-01',
        homes: null,
        homesPermitted: null
      })
    ]);
    expect(shapesOf(mixed, lots, parts, 'v1').shapes.lots['3512008'].tileTopM).toBe(9);
    const allUnknown = recordOf([
      building('permit:38', ['3512008'], { delivered: '2012-01-01', stories: null }),
      building('permit:39', ['3512008'], {
        delivered: '2016-01-01',
        homes: null,
        homesPermitted: null
      })
    ]);
    expect(shapesOf(allUnknown, lots, parts, 'v1').shapes.lots['3512008'].tileTopM).toBeNull();
  });

  it('R71: takes the greatest thickness over parts and joined pieces of 20 m² or more', () => {
    // A body 6.5 m square (3.25 m thick) with a thin strip along it: joined, 1.6 m thick.
    const touching = [
      placed('3512008', -3, -3, 6.5, 6.5, 9),
      placed('3512008', 3.5, -3, 0.5, 20, 9)
    ];
    const unknownHere = recordOf([
      building('permit:42', ['3512008'], {
        delivered: '2012-01-01',
        homes: null,
        homesPermitted: null
      })
    ]);
    const a = shapesOf(unknownHere, lots, new Map([['3512008', touching]]), 'v1');
    expect(a.shapes.lots['3512008'].tileTopM).toBe(9);
    expect(a.shapes.buildings['permit:42'].by).toBe('survey');
    // 128 27th Av: a larger thin band apart from a smaller house part 2.65 m thick.
    const apart = [placed('3512008', -8, -8, 2, 15, 4), placed('3512008', 2, -3, 5.3, 5.3, 5.6)];
    const known = recordOf([building('permit:43', ['3512008'], { delivered: '2012-01-01' })]);
    const b = shapesOf(known, lots, new Map([['3512008', apart]]), 'v1');
    expect(b.shapes.lots['3512008'].tileTopM).toBe(5.6);
    expect(b.notes.surveyShares.find((x) => x.id === 'permit:43')!.thickM).toBeCloseTo(2.65, 1);
  });

  it("R81: counts the hand list's lots shared, and refuses one not in the file", () => {
    const r = recordOf([building('permit:dorm', ['9900001'], { workBegan: '2024-01-01' })]);
    const listed = { lot: '9900001', address: '1 Test St', reason: 'A test campus.' };
    const a = shapesOf(r, withBig, tiles, 'v1', { campus: [listed] });
    expect(a.shapes.lots['9900001'].shared).toBe(true);
    expect(a.notes.campusLots).toEqual([listed]);
    // Unlisted, no lot is shared, however small its new building.
    expect(shapesOf(r, withBig, tiles, 'v1').shapes.lots['9900001'].shared).toBeUndefined();
    expect(() =>
      shapesOf(r, withBig, tiles, 'v1', { campus: [{ ...listed, lot: '9999999' }] })
    ).toThrow(/campus lot 9999999 \(1 Test St\) is not in the file/);
  });

  it('R81: refuses a campus lot of LARGE_LOT_M2 or less', () => {
    const r = recordOf([building('permit:dorm', ['3512001'], { workBegan: '2024-01-01' })]);
    const listed = { lot: '3512001', address: '1 Test St', reason: 'A small lot.' };
    expect(() => shapesOf(r, lots, tiles, 'v1', { campus: [listed] })).toThrow(
      /campus lot 3512001 \(1 Test St\) is \d+ m², not over 10000/
    );
  });

  describe("R85: a neighbour's demolition the hand list names does not end a new building", () => {
    const n = building('permit:new', ['3512001'], {
      workBegan: '2016-01-01',
      delivered: '2017-06-01'
    });
    const demolition = (id: string, project: string, completed: string): Thing => ({
      id,
      project,
      lots: ['3512001'],
      kind: 'demolition',
      issued: '2019-10-16',
      completed,
      homesRemoved: 1
    });
    const d1 = demolition('permit:d1', 'project:old', '2020-02-24');
    const d2 = demolition('permit:d2', 'project:old', '2020-02-25');
    const named = (things: Thing[]) => {
      const r = recordOf(things);
      r.projects.find((p) => p.id === 'project:old')!.name = '1 Old St';
      return r;
    };
    const entry = {
      building: 'permit:new',
      address: '1 New St',
      demolitions: '1 Old St',
      count: 1,
      reason: 'A test.'
    };

    it("writes the building's demolitions by the project's address or a demolition's id", () => {
      const r = named([n, d1, d2]);
      const both = { ...entry, count: 2 };
      expect(shapesOf(r, lots, tiles, 'v1', { outlives: [both] }).shapes.outlives).toEqual({
        'permit:new': ['permit:d1', 'permit:d2']
      });
      const one = { ...entry, demolitions: 'permit:d2' };
      const { shapes, notes } = shapesOf(named([n, d2]), lots, tiles, 'v1', { outlives: [one] });
      expect(shapes.outlives).toEqual({ 'permit:new': ['permit:d2'] });
      expect(notes.outlives).toEqual([{ ...one, ids: ['permit:d2'] }]);
      expect(shapesOf(r, lots, tiles, 'v1').shapes.outlives).toBeUndefined();
    });

    it('refuses an entry whose building or demolition is not in the file', () => {
      const r = named([n, d1]);
      expect(() =>
        shapesOf(r, lots, tiles, 'v1', { outlives: [{ ...entry, building: 'permit:gone' }] })
      ).toThrow(/outliving building permit:gone \(1 New St\) is not in the file/);
      expect(() =>
        shapesOf(r, lots, tiles, 'v1', { outlives: [{ ...entry, demolitions: '2 Gone St' }] })
      ).toThrow(/no demolition 2 Gone St on the lots of permit:new \(1 New St\)/);
    });

    it('refuses an entry whose demolitions end nothing', () => {
      // Issued before the delivery: the demolition ends nothing that rose after it.
      const early = { ...d1, issued: '2015-01-01', completed: '2015-06-01' } as Thing;
      expect(() => shapesOf(named([n, early]), lots, tiles, 'v1', { outlives: [entry] })).toThrow(
        /permit:new \(1 New St\): 1 Old St ends nothing/
      );
    });

    it('refuses an entry that names another number of demolitions than it states', () => {
      // A third project of the same name on the lot would be taken silently without the count.
      const other = demolition('permit:d3', 'project:other', '2020-03-01');
      const r = named([n, d1, other]);
      r.projects.find((p) => p.id === 'project:other')!.name = '1 Old St';
      expect(() => shapesOf(r, lots, tiles, 'v1', { outlives: [entry] })).toThrow(
        /1 Old St names 2 demolitions on the lots of permit:new \(1 New St\), not 1/
      );
    });

    it('names 2800 Arelious Walker Dr and 3251 26th St, each with a reason (R88)', () => {
      expect(OUTLIVES.map((o) => o.building)).toEqual(['permit:201608296272', 'permit:8401156']);
      for (const o of OUTLIVES) {
        expect(o.address).not.toBe('');
        expect(o.demolitions).not.toBe('');
        expect(o.reason).not.toBe('');
      }
      // R87: Arelious Walker stays drawn; its lot's tile parts are not it.
      expect(OUTLIVES.filter((o) => o.staysDrawn).map((o) => o.building)).toEqual([
        'permit:201608296272'
      ]);
    });

    it('R87: keeps an entry marked to stay drawn in its own shape, never handed over', () => {
      const r = named([n, d1]);
      const kept = { ...entry, staysDrawn: true as const };
      const { shapes } = shapesOf(r, lots, tiles, 'v1', { outlives: [kept] });
      expect(shapes.buildings['permit:new'].by).not.toBe('lot');
      expect(shapes.buildings['permit:new'].staysDrawn).toBe(true);
      expect(
        shapesOf(r, lots, tiles, 'v1', { outlives: [entry] }).shapes.buildings['permit:new']
          .staysDrawn
      ).toBeUndefined();
    });

    it('R87: refuses to keep drawn a building with no shape of its own, or one that would not hand over', () => {
      // No homes or stories on a lot with no tile: a footprint.
      const flat = building('permit:new', ['3512019'], {
        workBegan: '2016-01-01',
        delivered: '2017-06-01',
        homes: null,
        homesPermitted: null,
        stories: null
      });
      const flatDemolition = { ...d1, lots: ['3512019'] } as Thing;
      const kept = { ...entry, staysDrawn: true as const };
      const flatFile = named([flat, flatDemolition]);
      expect(shapesOf(flatFile, lots, tiles, 'v1').shapes.buildings['permit:new'].by).toBe('lot');
      expect(() => shapesOf(flatFile, lots, tiles, 'v1', { outlives: [kept] })).toThrow(
        /permit:new \(1 New St\) has no shape of its own to keep drawn/
      );
      // Delivered after the survey: it never hands over, so the mark changes nothing.
      const late = building('permit:new', ['3512001'], {
        workBegan: '2023-06-01',
        delivered: '2024-01-01'
      });
      const lateDemolition = { ...d1, issued: '2024-06-01', completed: '2024-08-01' } as Thing;
      expect(() =>
        shapesOf(named([late, lateDemolition]), lots, tiles, 'v1', { outlives: [kept] })
      ).toThrow(/permit:new \(1 New St\) would not hand over: keeping it drawn changes nothing/);
    });
  });

  describe('R86: a massing ten times as tall as it is thick, on a piece under 100 m², is flat', () => {
    const r = recordOf([building('permit:tall', ['3512019'], { delivered: '2024-06-01' })]);
    const massing = (part: { ring: [number, number][]; topM: number }) => () => ({
      typology: 'tower' as const,
      stories: 20,
      parts: [{ footprint: part.ring, topM: part.topM }]
    });
    const shapeOf = (part: { ring: [number, number][]; topM: number }) =>
      shapesOf(r, lots, tiles, 'v1', {
        generate: massing(part) as unknown as typeof generateForUnits
      });

    it('takes the flat footprint and notes it, for a needle', () => {
      // 3 m by 30 m (90 m²), 60 m tall: twenty times its thickness.
      const { shapes, notes } = shapeOf(rect('3512019', 3, 30, 60));
      expect(shapes.buildings['permit:tall'].by).toBe('lot');
      expect(notes.needles.map((x) => x.id)).toEqual(['permit:tall']);
    });

    it('keeps the massing on a piece of 100 m² or more, or under ten times as tall', () => {
      // 3 m by 40 m (120 m²), 60 m tall.
      expect(shapeOf(rect('3512019', 3, 40, 60)).shapes.buildings['permit:tall'].by).toBe(
        'generator'
      );
      // 3 m by 30 m, 25 m tall: under ten times its thickness (2.7 m, as `largestOf` measures).
      expect(shapeOf(rect('3512019', 3, 30, 25)).shapes.buildings['permit:tall'].by).toBe(
        'generator'
      );
    });
  });

  it('R81: the hand list names 2500 Turk, 2701 15th Av and 901 Rankin, each with a reason', () => {
    expect(CAMPUS_LOTS.map((c) => c.lot)).toEqual(['1107008', '1107009', '2540102', '5281020']);
    for (const c of CAMPUS_LOTS) {
      expect(c.address).not.toBe('');
      expect(c.reason).not.toBe('');
    }
  });

  it('R65: shares a tile lot between buildings that rise on it together, by the record’s days, before any is shaped', () => {
    const r = recordOf([
      building('permit:40', ['3512010'], { workBegan: '2024-01-01', delivered: '2025-06-01' }),
      building('permit:41', ['3512010'], { workBegan: '2025-01-01', homes: 30, homesPermitted: 30 })
    ]);
    const { notes } = shapesOf(r, lots, tiles, 'v1');
    expect(notes.sharedLots).toEqual([{ lot: '3512010', buildings: ['permit:40', 'permit:41'] }]);
  });
});

/** The area of an encoded ring, m². */
function polygonArea(encoded: number[]): number {
  const points: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < encoded.length; i += 2) {
    x += encoded[i] / 10;
    y += encoded[i + 1] / 10;
    points.push([x, y]);
  }
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    sum += ax * by - bx * ay;
  }
  return Math.abs(sum) / 2;
}
