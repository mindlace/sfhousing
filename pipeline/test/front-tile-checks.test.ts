import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { FRONT_KIND } from '../../src/lib/data/front-faces';
import { groundAt, type GroundGrid } from '../../src/lib/data/ground-codec';
import { gridTileOf, lngLatToGrid } from '../../src/lib/data/mesh-grid';
import { decodeMeshTile, encodeMeshTile, type MeshTile } from '../../src/lib/data/mesh-tile';
import { pieceSolid } from '../../src/lib/solids/piece';
import type { Ring } from '../../src/lib/solids/rings';
import { FRONT_KIT } from '../front-kit-config';
import { openDuck } from '../lib/duck';
import { houseFront } from '../lib/front-kit/house';
import { createFrontBuilder } from '../lib/front-kit/join';
import { lngLatOf } from '../lib/fronts/place';
import type { FrontRecord } from '../lib/fronts/record';
import { StreetsByFace, streetSides } from '../lib/fronts/sides';
import { groundFileOf } from '../lib/ground/artifact';
import { readLock } from '../lib/lock';
import { solidsFilesOf } from '../lib/solids/artifact';
import { frontsRecordCounts, frontsReportCounts } from '../lib/fronts/artifact';
import { FrontChecks, type FrontFaults } from '../steps/front-tile-checks';
import { readGroundBin } from '../steps/ground-files';
import {
  meshTilesFromPieces,
  readPieces,
  type ArtifactPieceRow,
  type HousePiece
} from '../steps/mesh-tiles';
import { MINI } from './helpers';

const CLEAN: FrontFaults = {
  open: 0,
  offPavement: 0,
  inNeighbour: 0,
  overLimit: 0,
  bare: 0,
  mismatched: 0,
  lotsMissing: 0
};
const NO_NEIGHBOURS: ReadonlyMap<string, Ring[]> = new Map();

let rows: ArtifactPieceRow[];
let grid: GroundGrid;
beforeAll(async () => {
  const lock = readLock(join(MINI, 'sources.lock.json'));
  const raw = join(MINI, 'raw');
  grid = await readGroundBin(groundFileOf(lock, raw, true)!);
  const db = await openDuck();
  try {
    rows = await readPieces(db, solidsFilesOf(lock, raw, true)!);
  } finally {
    db.close();
  }
});

const reread = (t: MeshTile) => decodeMeshTile(encodeMeshTile(t));
const z15Of = (packed: ArtifactPieceRow[]) =>
  meshTilesFromPieces(packed)
    .filter((t) => t.z === 15)
    .map(reread);

/** The check over some rows' zoom 15 tiles, held to `artifact`. */
function checksOf(
  packed: ArtifactPieceRow[],
  artifact: ArtifactPieceRow[] = packed,
  neighbours = NO_NEIGHBOURS,
  ground = grid
): FrontChecks {
  const checks = new FrontChecks({ ground, around: () => neighbours });
  checks.add(z15Of(packed), artifact);
  checks.judge();
  return checks;
}
const faults = (...o: Parameters<typeof checksOf>): FrontFaults => checksOf(...o).faults;
/** The same with the rows of each zoom 14 tile handed over apart, as `build` does. */
function faultsByParent(packed: ArtifactPieceRow[]): FrontFaults {
  const parents = Map.groupBy(packed, (p) => `${p.tileX >> 1}/${p.tileY >> 1}`);
  expect(parents.size).toBe(2);
  const checks = new FrontChecks({ ground: grid, around: () => NO_NEIGHBOURS });
  for (const own of parents.values()) {
    checks.add(z15Of(own), own);
    checks.judge((bid) => bid !== own[0].bid);
    expect(checks.tally.houses).toBe(0);
  }
  checks.judge();
  expect(checks.tally.houses).toBe(1);
  return checks.faults;
}
/** The rows with the house on `bid` changed. */
const withHouse = (bid: string, change: (h: HousePiece) => Partial<HousePiece>) =>
  rows.map((p) =>
    p.bid === bid && p.house ? { ...p, house: { ...p.house, ...change(p.house) } } : p
  );

type Opening = 'door' | 'garage' | 'steps';
const zeroOf = (f: { zeroCm: number }): number => f.zeroCm;
const has = (p: ArtifactPieceRow, what: Opening): boolean =>
  p.house?.front.faces.some((f) => f.kind === FRONT_KIND[what]) ?? false;
const raisedFaces = (bid: string, what: Opening, byCm: number) =>
  withHouse(bid, ({ front }) => ({
    front: {
      ...front,
      faces: front.faces.map((f) =>
        f.kind === FRONT_KIND[what] ? { ...f, zeroCm: f.zeroCm + byCm } : f
      )
    }
  }));

/**
 * A house 15 m deep that the kit builds on an even slope, metres of rise a metre, its front 5 m or
 * more from a street to its south; `lot` in metres east and north of its south-west corner.
 */
async function houseOnSlope(o: {
  widthM: number;
  lot: Ring;
  riseNorth?: number;
  riseEast?: number;
  record: Partial<FrontRecord>;
}): Promise<{ piece: ArtifactPieceRow & { house: HousePiece }; slope: GroundGrid }> {
  const [x, y] = [50_700, 25_100];
  const ring = (pts: Ring): Ring => pts.map(([u, v]) => [x + u, y + v]);
  const { widthM, riseNorth = 0, riseEast = 0 } = o;
  const plan = ring([
    [0, 0],
    [widthM, 0],
    [widthM, 15],
    [0, 15]
  ]);
  const TILE = 256;
  /** A ground sample's side here, metres. */
  const SAMPLE_M = 3.8;
  const [i0, j0] = lngLatToGrid(...lngLatOf([x, y])).map((v) => Math.floor(v / 32) - TILE);
  const slope: GroundGrid = {
    ...{ x0: i0, y0: j0, width: 2 * TILE, height: 2 * TILE },
    dm: Int16Array.from({ length: 4 * TILE * TILE }, (_, n) => {
      const [east, north] = [(n % (2 * TILE)) - TILE, TILE - Math.floor(n / (2 * TILE))];
      return Math.round(10 * (300 + SAMPLE_M * (riseEast * east + riseNorth * north)));
    })
  };
  const sides = streetSides({
    bid: 'slope',
    footprint: [plan],
    lots: [[ring(o.lot)]],
    streets: new StreetsByFace([
      {
        cnn: '1',
        name: 'A ST',
        line: ring([
          [-90, -9],
          [90, -9]
        ])
      }
    ]),
    addresses: new Map(),
    readCnn: null,
    inOtherLot: () => false,
    inOtherBuilding: () => false,
    groundAt: (p) => groundAt(slope, ...lngLatOf(p))
  });
  const toGrid = (r: Ring): Ring => r.map((p) => lngLatToGrid(...lngLatOf(p)));
  const onGrid = toGrid(plan).map(([px, py]): [number, number] => [Math.round(px), Math.round(py)]);
  const groundM = sides[0].pavementM[4];
  const mesh = pieceSolid([{ rings: [onGrid], baseM: 0, heightM: 9 }]);
  const [centreX, centreY] = [onGrid[0][0] + 30, onGrid[0][1] - 60];
  const [tileX, tileY] = gridTileOf(centreX, centreY, 15);
  const { house: _house, ...template } = rows.find((p) => p.bid === 'b01')!;
  const piece: ArtifactPieceRow = {
    ...{ ...template, bid: 'slope', parcelId: 'S', ordinal: 0, groundM, groundMinM: groundM },
    ...{ mesh, centreX, centreY, tileX, tileY, triangles: mesh.indices.length / 3 }
  };
  const got = houseFront(await createFrontBuilder(), {
    record: {
      ...{ bid: 'slope', lot: 'S', source: 'read', type: 'FCB', floors: 2, roof: 'cornice' },
      ...{ bay: 'square', bays: 1, doorSide: 'left', doorLevel: 'ground', entry: 'recessed' },
      ...{ stair: 'none', garage: 'single', shop: false, overhang: false, tone: 'light' },
      ...o.record
    } as FrontRecord,
    sides,
    pieces: [{ ...piece, fitFallback: null, stage1Triangles: 0 }],
    lots: new Map([['S', [toGrid(ring(o.lot))]]]),
    neighbours: [],
    otherLots: []
  });
  if ('fallback' in got) throw new Error(got.why);
  const [{ body, front }] = got.pieces.values();
  const { levelM, door, garage } = got;
  return { piece: { ...piece, house: { body, front, levelM, door, garage } }, slope };
}

describe('FrontChecks', () => {
  it('takes only the type of a row from the packer', () => {
    const source = readFileSync(join(import.meta.dirname, '../steps/front-tile-checks.ts'), 'utf8');
    const imports = source.match(/^import [^;]*;$/gm)!;
    expect(imports.filter((line) => line.includes("'./"))).toEqual([
      "import type { ArtifactPieceRow } from './mesh-tiles';"
    ]);
    expect(imports.join()).not.toContain('front-kit/');
    expect(imports.join()).not.toContain('mesh-weld');
  });

  it("finds nothing in the mini's fronts", () => {
    const houses = [...new Set(rows.filter((p) => p.house).map((p) => p.bid))];
    expect(houses.sort()).toEqual(['b01', 'b02', 'b03', 'b04', 'b06', 'b10', 'b13']);
    expect(faults(rows)).toEqual(CLEAN);
  });

  it('finds a piece whose body and front do not close', () => {
    const torn = withHouse('b01', ({ front }) => ({
      front: { ...front, indices: front.indices.slice(3) }
    }));
    expect(faults(torn)).toEqual({ ...CLEAN, open: 1 });
  });

  it('finds a house on the pavement where its lot line jumps on a slope', async () => {
    // 0.3 m a metre down to the street; the lot runs 2 m out, and 4 m from the fourth metre on
    const { piece, slope } = await houseOnSlope({
      widthM: 7.6,
      lot: [
        [0, 20],
        [0, -2],
        [4, -2],
        [4, -4],
        [7.6, -4],
        [7.6, 20]
      ],
      riseNorth: 0.3,
      record: {}
    });
    expect([piece.house.door, piece.house.garage]).not.toContain(null);
    expect(faults([piece], [piece], NO_NEIGHBOURS, slope)).toEqual(CLEAN);
  });

  it('holds each garage to the pavement before it, the second one too', async () => {
    // 0.1 m a metre along the street, so the garages' pavements lie apart
    const { piece, slope } = await houseOnSlope({
      widthM: 12,
      lot: [
        [0, 20],
        [0, -4],
        [12, -4],
        [12, 20]
      ],
      riseEast: 0.1,
      record: { type: 'AP', doorSide: 'centre', garage: 'more' }
    });
    const { faces } = piece.house.front;
    const levels = [...new Set(faces.filter((f) => f.kind === FRONT_KIND.garage).map(zeroOf))];
    expect(levels).toHaveLength(2);
    expect(Math.abs(levels[0] - levels[1])).toBeGreaterThan(45);
    expect(faults([piece], [piece], NO_NEIGHBOURS, slope)).toEqual(CLEAN);
    for (const zeroCm of levels) {
      const moved = faces.map((f) =>
        f.kind === FRONT_KIND.garage && f.zeroCm === zeroCm ? { ...f, zeroCm: zeroCm + 45 } : f
      );
      const wrong = {
        ...piece,
        house: { ...piece.house, front: { ...piece.house.front, faces: moved } }
      };
      expect(faults([wrong], [wrong], NO_NEIGHBOURS, slope)).toEqual({ ...CLEAN, offPavement: 1 });
    }
    // on the other's level: right for one garage of the house, wrong for this one
    const swapped = faces.map((f) =>
      f.kind === FRONT_KIND.garage ? { ...f, zeroCm: levels[0] } : f
    );
    const one = {
      ...piece,
      house: { ...piece.house, front: { ...piece.house.front, faces: swapped } }
    };
    expect(faults([one], [one], NO_NEIGHBOURS, slope)).toEqual({ ...CLEAN, offPavement: 1 });
  });

  it.each(['door', 'garage'] as const)('finds a %s drawn off the pavement', (what) => {
    const bid = rows.find((p) => has(p, what) && !has(p, 'steps'))!.bid;
    expect(faults(raisedFaces(bid, what, 20))).toEqual(CLEAN);
    expect(faults(raisedFaces(bid, what, 300))).toEqual({ ...CLEAN, offPavement: 1 });
  });

  it('holds a door over a flight of stairs to the head of it', () => {
    expect(rows.find((p) => p.bid === 'b01')!).toSatisfy((p) => has(p, 'steps') && has(p, 'door'));
    expect(faults(raisedFaces('b01', 'door', 300))).toEqual({ ...CLEAN, offPavement: 1 });
  });

  it.each(['door', 'garage', 'steps'] as const)(
    'finds a %s drawn with no place recorded',
    (what) => {
      const p = rows.find((p) => has(p, what) && has(p, 'steps') === (what === 'steps'))!;
      const none = withHouse(p.bid, () => ({ [what === 'garage' ? 'garage' : 'door']: null }));
      // a flight's door is drawn too
      expect(faults(none)).toEqual({ ...CLEAN, offPavement: what === 'steps' ? 2 : 1 });
    }
  );

  it.each(['door', 'garage'] as const)('finds a %s off the pavement', (what) => {
    const bid = rows.find((p) => p.house?.[what])!.bid;
    const lifted = (byM: number) =>
      withHouse(bid, (h) => ({ [what]: { ...h[what]!, zeroM: h[what]!.zeroM + byM } }));
    expect(faults(lifted(0.2))).toEqual(CLEAN);
    expect(faults(lifted(0.45))).toEqual({ ...CLEAN, offPavement: 1 });
  });

  it('finds a stair whose foot is off the pavement', () => {
    expect(faults(raisedFaces('b01', 'steps', 20))).toEqual(CLEAN);
    // the door is off its head then
    expect(faults(raisedFaces('b01', 'steps', -45))).toEqual({ ...CLEAN, offPavement: 2 });
  });

  it("finds a front in a neighbour's building, over the builder's own limit", () => {
    const { front } = rows.find((p) => p.bid === 'b01')!.house!;
    const [xs, ys] = [[...front.x], [...front.y]];
    const around = (pastSteps: number): Ring => [
      [Math.min(...xs) - pastSteps, Math.min(...ys) - pastSteps],
      [Math.max(...xs) + pastSteps, Math.min(...ys) - pastSteps],
      [Math.max(...xs) + pastSteps, Math.max(...ys) + pastSteps],
      [Math.min(...xs) - pastSteps, Math.max(...ys) + pastSteps]
    ];
    expect(faults(rows, rows, new Map([['b01', [around(5)]]]))).toEqual({
      ...CLEAN,
      inNeighbour: 1
    });
    // the grid moves a wall by less than a step: a long sliver is no building in the way
    const { mesh } = rows.find((p) => p.bid === 'b01')!;
    const facesDown = Math.max(...ys) > Math.max(...mesh.y);
    const tip = facesDown ? Math.max(...ys) : Math.min(...ys);
    const before = (inSteps: number): Ring => {
      const [near, far] = facesDown ? [tip - inSteps, tip + 200] : [tip + inSteps, tip - 200];
      const [west, east] = [Math.min(...xs) - 200, Math.max(...xs) + 200];
      return [
        [west, near],
        [east, near],
        [east, far],
        [west, far]
      ];
    };
    expect(faults(rows, rows, new Map([['b01', [before(0.9)]]]))).toEqual(CLEAN);
    expect(faults(rows, rows, new Map([['b01', [before(3)]]]))).toEqual({
      ...CLEAN,
      inNeighbour: 1
    });
    const elsewhere = around(5).map(([x, y]): [number, number] => [x + 5000, y]);
    expect(faults(rows, rows, new Map([['b01', [elsewhere]]]))).toEqual(CLEAN);
  });

  it('finds a tall part of a front that stands away from the house', () => {
    /** The front of b01 with a closed post beside it, this many steps past its east end. */
    const withPost = (pastSteps: number, highM: number) =>
      withHouse('b01', ({ front, body }) => {
        const x0 = Math.max(...front.x, ...body.x) + pastSteps;
        const y0 = front.y[0];
        const ring: Ring = [
          [x0, y0],
          [x0 + 4, y0],
          [x0 + 4, y0 + 4],
          [x0, y0 + 4]
        ];
        const post = pieceSolid([{ rings: [ring], baseM: 0, heightM: highM }]);
        const wall = front.faces.findIndex((f) => f.kind === FRONT_KIND.wall);
        const [had, more] = [front.x.length, post.x.length];
        const same = (value: number) => Array.from({ length: more }, () => value);
        return {
          front: {
            ...front,
            x: Int32Array.from([...front.x, ...post.x]),
            y: Int32Array.from([...front.y, ...post.y]),
            zDm: Int16Array.from([...front.zDm, ...post.zDm]),
            normals: Int8Array.from([...front.normals, ...post.normals]),
            gradient: Uint8Array.from([...front.gradient, ...post.gradient]),
            alongCm: Uint16Array.from([...front.alongCm, ...same(0)]),
            faceOf: Uint32Array.from([...front.faceOf, ...same(wall)]),
            indices: Uint32Array.from([...front.indices, ...post.indices.map((v) => v + had)])
          }
        };
      });
    expect(faults(withPost(40, 6))).toEqual({ ...CLEAN, bare: 1 });
    // near the house, as a bay is, and a low wall further off
    expect(faults(withPost(5, 6))).toEqual(CLEAN);
    expect(faults(withPost(40, 3))).toEqual(CLEAN);
  });

  it('finds a front that adds more triangles than the limit', () => {
    const padded = (added: number) =>
      withHouse('b01', ({ body }) => {
        const now = rows.find((p) => p.bid === 'b01')!;
        const front = now.house!.front.indices.length;
        const missing = added * 3 - (body.indices.length + front - now.mesh.indices.length);
        // the same triangle there and back: it closes
        const [a, b, c] = body.indices;
        const pairs = Array.from({ length: Math.ceil(missing / 6) }, () => [a, b, c, a, c, b]);
        return { body: { ...body, indices: Uint32Array.from([...body.indices, ...pairs.flat()]) } };
      });
    const { mostTriangles } = FRONT_KIT.join;
    expect(faults(padded(mostTriangles - 1)).overLimit).toBe(0);
    expect(faults(padded(mostTriangles + 1))).toEqual({ ...CLEAN, overLimit: 1 });
  });

  it('judges a house over the edge of a zoom 14 tile once, by all of its pieces', () => {
    const { mostTriangles } = FRONT_KIT.join;
    const [one, two] = rows.filter((p) => p.bid === 'b06' && p.house);
    const addedOf = (p: ArtifactPieceRow) =>
      (p.house!.body.indices.length + p.house!.front.indices.length - p.mesh.indices.length) / 3;
    /** Its two pieces in two tiles, the second padded until both together add this many. */
    const split = (added: number) => {
      const { body } = two.house!;
      const [a, b, c] = body.indices;
      const pairs = Array.from(
        { length: Math.ceil((added - addedOf(one) - addedOf(two)) / 2) },
        () => [a, b, c, a, c, b]
      );
      const indices = Uint32Array.from([...body.indices, ...pairs.flat()]);
      const padded = {
        ...two,
        tileX: two.tileX + 1,
        house: { ...two.house!, body: { ...body, indices } }
      };
      for (const p of [one, padded]) expect(addedOf(p)).toBeLessThan(mostTriangles);
      return [one, padded];
    };
    const within = split(mostTriangles - 1);
    expect(faultsByParent(within)).toEqual(CLEAN);
    expect(faultsByParent(split(mostTriangles + 1))).toEqual({ ...CLEAN, overLimit: 1 });
    const lifted = within.map((p) => {
      const door = { ...p.house!.door!, zeroM: p.house!.door!.zeroM + 0.45 };
      return { ...p, house: { ...p.house!, door } };
    });
    expect(faultsByParent(lifted)).toEqual({ ...CLEAN, offPavement: 1 });
  });

  it.each<[string, (h: HousePiece) => Partial<HousePiece>]>([
    ['moved', ({ front }) => ({ front: { ...front, x: front.x.map((x) => x + 1) } })],
    [
      'of another tone',
      ({ front }) => ({
        front: { ...front, faces: front.faces.map((f) => ({ ...f, tone: f.tone + 1 })) }
      })
    ],
    [
      'with another place along its walls',
      ({ front }) => ({ front: { ...front, alongCm: front.alongCm.map((cm) => cm + 1) } })
    ],
    ['on another level', ({ levelM }) => ({ levelM: levelM + 0.2 })],
    ['left out', ({ front }) => ({ front: { ...front, indices: new Uint32Array() } })]
  ])("finds a front that is not the artifact's: %s", (_what, change) => {
    expect(faults(withHouse('b01', change), rows)).toEqual({ ...CLEAN, mismatched: 1 });
  });

  it('finds a front that the artifact does not have', () => {
    const today = rows.map(({ house, ...p }) => (p.bid === 'b01' || !house ? p : { ...p, house }));
    expect(faults(rows, today)).toEqual({ ...CLEAN, mismatched: 1 });
  });

  it('counts the houses it saw, one with nothing to draw too, and what the tiles drop', () => {
    const { tally } = checksOf(rows);
    expect(tally).toMatchObject({ houses: 7, pieces: 8, bodiesEmptied: 0 });
    expect(tally.triangles).toBeGreaterThan(0);

    const bid = 'b01';
    const none = new Uint32Array();
    const empty = checksOf(
      withHouse(bid, ({ body, front }) => ({
        body: { ...body, indices: none },
        front: { ...front, indices: none }
      }))
    );
    expect(empty.tally).toMatchObject({ houses: 7, pieces: 7, bodiesEmptied: 1 });

    // a corner three times over has no area
    const flapped = checksOf(
      withHouse(bid, ({ body, front }) => ({
        body: { ...body, indices: Uint32Array.from([...body.indices, 0, 0, 0]) },
        front: { ...front, indices: Uint32Array.from([...front.indices, 1, 1, 1, 2, 2, 2]) }
      }))
    );
    expect(flapped.tally.bodiesFlat).toBe(tally.bodiesFlat + 1);
    expect(flapped.tally.frontsFlat).toBe(tally.frontsFlat + 2);
  });

  it('finds the fronts of a tile that was not made', () => {
    const checks = new FrontChecks({ ground: grid, around: () => NO_NEIGHBOURS });
    checks.add([], rows);
    expect(checks.faults.mismatched).toBe(8);
  });

  it('finds a piece whose lot no zoom 15 part holds, a house or not', () => {
    for (const bid of ['b01', 'b14'])
      expect(
        faults(
          rows.filter((p) => p.bid !== bid),
          rows
        ).lotsMissing,
        bid
      ).toBe(1);
  });

  it('passes over a strip on no lot that the front has taken whole', () => {
    const own = rows.find((p) => p.bid === 'b06' && p.parcelId === null)!;
    const empty = <T extends { indices: Uint32Array }>(m: T): T => ({
      ...m,
      indices: new Uint32Array()
    });
    const taken = (parcelId: string | null) => {
      const { body, front } = rows.find((p) => p.house)!.house!;
      const house = {
        ...rows.find((p) => p.house)!.house!,
        body: empty(body),
        front: empty(front)
      };
      return [{ ...own, parcelId, house }];
    };
    const other = rows.filter((p) => p.bid !== 'b06');
    // or left as a flap with no area, which the tile drops
    const flat = (parcelId: string | null) =>
      taken(parcelId).map((p) => {
        const { body } = p.house;
        const at = (of: Int32Array) => new Int32Array(of.length).fill(of[0]);
        const house = { ...p.house, body: { ...body, x: at(body.x), y: at(body.y), indices } };
        return { ...p, house };
      });
    const indices = Uint32Array.from([0, 1, 2, 0, 2, 1]);
    expect(faults([...other, ...flat(null)]).lotsMissing).toBe(0);
    expect(faults([...other, ...flat('nowhere')]).lotsMissing).toBe(1);
    expect(faults([...other, ...taken(null)]).lotsMissing).toBe(0);
    expect(faults([...other, ...taken('nowhere')]).lotsMissing).toBe(1);
  });
});

describe('frontsRecordCounts', () => {
  it('gives the houses with a record of the locked fronts, and none without the entry', () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    expect(frontsRecordCounts(lock)).toEqual({ 'fronts.records': 7 });
    expect(frontsRecordCounts({ sources: [] })).toEqual({});
  });
});

describe('frontsReportCounts', () => {
  it("reads V47's two numbers from the locked report, and none without the entry", () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const raw = join(MINI, 'raw');
    const report = JSON.parse(readFileSync(join(raw, 'building-fronts/report.json'), 'utf8')) as {
      heldOutTypePct: number;
      worstMixPoints: number;
    };
    expect(frontsReportCounts(lock, raw, true)).toEqual({
      'fronts.held_out_type_pct': report.heldOutTypePct,
      'fronts.worst_mix_points': report.worstMixPoints
    });
    expect(frontsReportCounts({ sources: [] }, raw, true)).toEqual({});
  });

  it.each(['heldOutTypePct', 'worstMixPoints'])('refuses a report with no %s', (name) => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const dir = mkdtempSync(join(tmpdir(), 'sfh-fronts-report-'));
    try {
      const file = 'building-fronts/report.json';
      const report = JSON.parse(readFileSync(join(MINI, 'raw', file), 'utf8')) as object;
      mkdirSync(join(dir, 'building-fronts'));
      for (const value of [undefined, null, 'none']) {
        writeFileSync(join(dir, file), JSON.stringify({ ...report, [name]: value }));
        expect(() => frontsReportCounts(lock, dir, true)).toThrow(`has no ${name}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
