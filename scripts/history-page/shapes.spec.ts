import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import {
  ringOf,
  type HistoryRecord,
  type NewBuilding,
  type Project,
  type Thing
} from '../../src/lib/history/file';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '../../src/lib/plan/geometry';
import { buildShapes, encodeRing, lotsWithoutRing, TILE_SURVEY_DAY } from './shapes';
import type { TileParts } from './tiles';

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

const tiles: TileParts = new Map([
  ['3512001', [square('3512001', 10, 12)]],
  ['3512002', [square('3512002', 10, 15), square('3512002', 4, 30)]],
  ['3512006', [square('3512006', 10, 9)]],
  ['3512010', [square('3512010', 10, 18)]],
  ['3512011', [square('3512011', 10, 18)]]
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
});
