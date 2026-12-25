import { readFileSync } from 'node:fs';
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
import { frontsReportCounts } from '../steps/build';
import { checkFronts, type FrontCheck } from '../steps/front-tile-checks';
import { readGroundBin } from '../steps/ground-files';
import {
  meshTilesFromPieces,
  readPieces,
  type ArtifactPieceRow,
  type HousePiece
} from '../steps/mesh-tiles';
import { MINI } from './helpers';

const CLEAN: FrontCheck = {
  open: 0,
  offPavement: 0,
  inNeighbour: 0,
  overLimit: 0,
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

/** The zoom 15 tiles of some rows as a reader decodes them, held to `artifact`, counted together. */
function faults(
  packed: ArtifactPieceRow[],
  artifact: ArtifactPieceRow[] = packed,
  neighbours = NO_NEIGHBOURS
): FrontCheck {
  const reread = (t: MeshTile) => decodeMeshTile(encodeMeshTile(t));
  const sum = { ...CLEAN };
  for (const tile of meshTilesFromPieces(packed).filter((t) => t.z === 15)) {
    const check = checkFronts(reread(tile), artifact, grid, neighbours);
    for (const key of Object.keys(sum) as (keyof FrontCheck)[]) sum[key] += check[key];
  }
  return sum;
}
/** The rows with the house on `bid` changed. */
const withHouse = (bid: string, change: (h: HousePiece) => Partial<HousePiece>) =>
  rows.map((p) =>
    p.bid === bid && p.house ? { ...p, house: { ...p.house, ...change(p.house) } } : p
  );

describe('checkFronts', () => {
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
    const [x, y] = [50_700, 25_100];
    const ring = (pts: Ring): Ring => pts.map(([u, v]) => [x + u, y + v]);
    const lot = ring([
      [0, 20],
      [0, -2],
      [4, -2],
      [4, -4],
      [7.6, -4],
      [7.6, 20]
    ]);
    const plan = ring([
      [0, 0],
      [7.6, 0],
      [7.6, 15],
      [0, 15]
    ]);
    const TILE = 256;
    const [i0, j0] = lngLatToGrid(...lngLatOf([x, y])).map((v) => Math.floor(v / 32) - TILE);
    const northOf = (j: number) => 1.2 * (TILE - j);
    const slope: GroundGrid = {
      ...{ x0: i0, y0: j0, width: 2 * TILE, height: 2 * TILE },
      dm: Int16Array.from({ length: 4 * TILE * TILE }, (_, n) =>
        Math.round(10 * (100 + northOf(Math.floor(n / (2 * TILE)))))
      )
    };
    const levelAt = (p: [number, number]) => groundAt(slope, ...lngLatOf(p));
    expect(levelAt([x, y - 3]) - levelAt([x, y - 5])).toBeGreaterThan(0.5);

    const sides = streetSides({
      bid: 'jump',
      footprint: [plan],
      lots: [[lot]],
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
      groundAt: levelAt
    });
    const toGrid = (r: Ring): Ring => r.map((p) => lngLatToGrid(...lngLatOf(p)));
    const flipped = toGrid(plan).map(([px, py]): [number, number] => [
      Math.round(px),
      Math.round(py)
    ]);
    const template = rows.find((p) => p.bid === 'b01')!;
    const groundM = sides[0].pavementM[4];
    const mesh = pieceSolid([{ rings: [flipped], baseM: 0, heightM: 9 }]);
    const [centreX, centreY] = [flipped[0][0] + 30, flipped[0][1] - 60];
    const [tileX, tileY] = gridTileOf(centreX, centreY, 15);
    const piece: ArtifactPieceRow = {
      ...{ ...template, bid: 'jump', parcelId: 'J', ordinal: 0, groundM, groundMinM: groundM },
      ...{ mesh, centreX, centreY, tileX, tileY, triangles: mesh.indices.length / 3 }
    };
    delete piece.house;
    const record: FrontRecord = {
      ...{ bid: 'jump', lot: 'J', source: 'read', type: 'FCB', floors: 2, roof: 'cornice' },
      ...{ bay: 'square', bays: 1, doorSide: 'left', doorLevel: 'ground', entry: 'recessed' },
      ...{ stair: 'none', garage: 'single', shop: false, overhang: false, tone: 'light' }
    };
    const got = houseFront(await createFrontBuilder(), {
      record,
      sides,
      pieces: [piece],
      lots: new Map([['J', [toGrid(lot)]]]),
      neighbours: [],
      otherLots: []
    });
    if ('fallback' in got) throw new Error(got.why);
    const [{ body, front }] = got.pieces.values();
    const { levelM, door, garage } = got;
    expect([door, garage]).not.toContain(null);
    const drawn = { ...piece, house: { body, front, levelM, door, garage } };
    const [tile] = meshTilesFromPieces([drawn]).filter((t) => t.z === 15);
    const reread = decodeMeshTile(encodeMeshTile(tile));
    expect(checkFronts(reread, [drawn], slope, NO_NEIGHBOURS)).toEqual(CLEAN);
  });

  it.each(['door', 'garage'] as const)('finds a %s off the pavement', (what) => {
    const bid = rows.find((p) => p.house?.[what])!.bid;
    const lifted = (byM: number) =>
      withHouse(bid, (h) => ({ [what]: { ...h[what]!, zeroM: h[what]!.zeroM + byM } }));
    expect(faults(lifted(0.2))).toEqual(CLEAN);
    expect(faults(lifted(0.45))).toEqual({ ...CLEAN, offPavement: 1 });
  });

  it('finds a stair whose foot is off the pavement', () => {
    const raised = (byCm: number) =>
      withHouse('b01', ({ front }) => ({
        front: {
          ...front,
          faces: front.faces.map((f) =>
            f.kind === FRONT_KIND.steps ? { ...f, zeroCm: f.zeroCm + byCm } : f
          )
        }
      }));
    expect(faults(raised(20))).toEqual(CLEAN);
    expect(faults(raised(-45))).toEqual({ ...CLEAN, offPavement: 1 });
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

describe('frontsReportCounts', () => {
  it("reads V45's two numbers from the locked report, and none without the entry", () => {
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
});
