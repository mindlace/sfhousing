// The review a hand-made tower's file keeps: when it is old, and when it keeps today's shape on the
// map; the measures and the mesh a verdict rests on; and that every committed file has the format.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../lib/lock';
import { pastFootprint, roofedCourts } from '../lib/towers/check';
import { placesOf } from '../lib/towers/comparison';
import { shapeMesh } from '../lib/towers/join';
import {
  isReviewed,
  outsideHash,
  pointsHash,
  reviewFallback,
  REVIEW_RULES
} from '../lib/towers/review';
import {
  OLD_KEYS,
  parseShapeFile,
  readShapeFiles,
  shapeFileName,
  shapeHash,
  TOWERS_DIR,
  type Point2,
  type ShapeFile,
  type ShapeReview,
  type ShapeSolid,
  type Verdict
} from '../lib/towers/shape';

const POINTS = 'b'.repeat(64);

const made = (over: Partial<ShapeFile> = {}): ShapeFile => ({
  format: 'sfh-shape/2',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
  shape: { solids: [{ name: 'tower', box: [0, 0, 0, 10, 10, 30] }] },
  ...over
});

/** What a review of the file would be held to now. */
const hashesOf = (file: ShapeFile, points = POINTS) => ({
  shape: shapeHash(file),
  outside: outsideHash(file),
  points
});

/** The file with a review of it as it is. */
function reviewed(verdict: Verdict, file = made(), over: Partial<ShapeReview> = {}): ShapeFile {
  const review: ShapeReview = {
    verdict,
    by: 'agent',
    date: '2026-12-26',
    why: 'the north wing is missing',
    evidence: 'lidar',
    hashes: hashesOf(file),
    ...over
  };
  return { ...file, review };
}

describe('reviewFallback', () => {
  it.each(['draw', 'fix', 'unsure', undefined] as const)(
    'draws a model whose verdict is %s',
    (verdict) => {
      expect(reviewFallback(verdict ? reviewed(verdict) : made())).toBeNull();
    }
  );

  it("keeps today's shape for worse, and still after the shape and the points changed", () => {
    const worse = reviewed('worse');
    const told = {
      fallback: 'worse',
      why: 'the review by agent of 2026-12-26: the north wing is missing'
    };
    expect(reviewFallback(worse)).toEqual(told);
    const changed: ShapeFile = {
      ...worse,
      shape: { solids: [{ name: 'tower', box: [0, 0, 0, 10, 12, 30] }] }
    };
    expect(isReviewed(changed, hashesOf(changed, 'x'))).toBe(false);
    expect(reviewFallback(changed)).toEqual(told);
  });
});

describe('isReviewed', () => {
  it('counts a review as old when the shape, outside or the points change', () => {
    const file = reviewed('draw');
    expect(isReviewed(file, hashesOf(file))).toBe(true);
    const changed: ShapeFile[] = [
      { ...file, shape: { solids: [{ name: 'tower', box: [0, 0, 0, 10, 10, 31] }] } },
      { ...file, outside: [{ part: 'tower', why: 'the map is wrong' }] }
    ];
    for (const now of changed) expect(isReviewed(now, hashesOf(now))).toBe(false);
    expect(isReviewed(file, hashesOf(file, 'c'.repeat(64)))).toBe(false);
  });

  it('takes a file with no review as not reviewed', () => {
    expect(isReviewed(made(), hashesOf(made()))).toBe(false);
  });
});

describe('the hashes', () => {
  it('the points hash changes with everything that says which points count', () => {
    const square = (at: number): [number, number][] => [[at, 0], [at + 1, 0], [at + 1, 1]]; // prettier-ignore
    const given = {
      lidar: 'l',
      shift: [0.1, 0.2] as [number, number],
      groundM: 5,
      footprint: [square(0)],
      neighbours: [{ bid: 'n', rings: [square(4)], topM: 9 }]
    };
    const hashes = [
      given,
      { ...given, lidar: 'm' },
      { ...given, shift: [0.1, 0.3] as [number, number] },
      { ...given, groundM: 5.1 },
      { ...given, footprint: [square(0.001)] },
      { ...given, neighbours: [] },
      { ...given, neighbours: [{ bid: 'n', rings: [square(5)], topM: 9 }] }
    ].map(pointsHash);
    expect(new Set(hashes).size).toBe(hashes.length);
    // a neighbour's height decides no point
    const taller = { ...given, neighbours: [{ ...given.neighbours[0], topM: 90 }] };
    expect(pointsHash(taller)).toBe(hashes[0]);
  });

  /** Lengths as PROJ gives them, each `by` metres further. */
  const placed = (by: number) => {
    const ring = (x: number): Point2[] => [[x + by, 21.4 + by], [x + 9 + by, 21.4 + by], [x + by, 33.7 + by]]; // prettier-ignore
    return {
      lidar: 'l',
      shift: [0.4123 + by, -0.2871 + by] as Point2,
      groundM: 17.3042 + by,
      footprint: [ring(49677.9293)],
      neighbours: [{ bid: 'n', rings: [ring(49690.1182)] }]
    };
  };
  const LENGTHS = ['shift', 'groundM', 'footprint', 'neighbours'] as const;

  it.each(LENGTHS)('the points hash does not see a nanometre in %s, and sees 2 mm', (of) => {
    const moved = (by: number) => pointsHash({ ...placed(0), [of]: placed(by)[of] });
    const as = pointsHash(placed(0));
    expect([moved(1e-9), moved(-1e-9)]).toEqual([as, as]);
    expect(moved(0.002)).not.toBe(as);
    expect(moved(-0.002)).not.toBe(as);
  });

  it('the points hash takes -0, and what rounds to it, as 0', () => {
    const at = (zero: number) =>
      pointsHash({
        lidar: 'l',
        shift: [zero, zero],
        groundM: zero,
        footprint: [[[zero, zero], [1, zero], [1, 1]]], // prettier-ignore
        neighbours: [{ bid: 'n', rings: [[[zero, 4], [1, 4], [1, 5]]] }] // prettier-ignore
      });
    expect([at(-0), at(-1e-9), at(1e-9)]).toEqual([at(0), at(0), at(0)]);
  });

  it('leaves the geometry it is given as it was', () => {
    const given = placed(1e-9);
    pointsHash(given);
    expect(given).toEqual(placed(1e-9));
  });
});

describe('the mesh that is reviewed', () => {
  const ring = (radius: number, corners: number, x = 0): Point2[] =>
    Array.from({ length: corners }, (_, k) => {
      const angle = (2 * Math.PI * k) / corners;
      return [x + radius * Math.cos(angle), radius * Math.sin(angle)];
    });
  /** Every kind of solid, and what the mesher treats apart: a court, a slope, a ledge, round walls. */
  const solids: ShapeSolid[] = [
    {
      name: 'court block',
      levels: [
        { z: 0, rect: [-12, -9, 12, 9], holes: [ring(4, 8)] },
        { z: 20 },
        { z: 20, rect: [-10, -7, 10, 7], holes: [ring(4, 8)] },
        { z: 26, rect: [-8, -6, 8, 6], holes: [ring(5, 8)] }
      ]
    },
    { name: 'drum', levels: [{ z: 0, outline: ring(5, 16) }, { z: 33 }], curved: true },
    { name: 'bow', levels: [{ z: 3, outline: ring(14, 12) }, { z: 7 }], curved: [[0, 3]] },
    { name: 'annexe', box: [9, -3, 0, 19, 4, 11] },
    { name: 'annexe, flush', box: [19, -3, 0, 24, 4, 11] },
    // a round court: with every wall curved, a hole's walls are too
    {
      name: 'gasholder',
      levels: [{ z: 0, outline: ring(9, 12, 40), holes: [ring(6, 9, 40)] }, { z: 15 }],
      curved: true
    },
    { name: 'brace', bar: { from: [-15, 2, 1], to: [3, -1, 40], width: 0.8 } }
  ];
  const every = made({ shape: { solids } });

  /** The triangles to 1 mm with their curved groups, in an order of their own. */
  async function digest(file: ShapeFile) {
    const { positions, indices, groups } = await shapeMesh(file);
    const corner = (v: number) =>
      [...positions.subarray(3 * v, 3 * v + 3)].map((m) => Math.round(m * 1000) + 0).join();
    const triangles = [...groups].map((group, t) => {
      const corners = [0, 1, 2].map((k) => corner(indices[3 * t + k]));
      const first = corners.indexOf([...corners].sort()[0]);
      return [group, ...corners.slice(first), ...corners.slice(0, first)].join(' ');
    });
    const text = triangles.sort().join('\n');
    return { triangles: triangles.length, mesh: createHash('sha256').update(text).digest('hex') };
  }

  it('is the one REVIEW_RULES names', async () => {
    const now = {
      rules: REVIEW_RULES,
      joined: await digest(every),
      apart: await digest({ ...every, join: false })
    };
    expect(
      now,
      'a shape file no longer makes the mesh it was reviewed on (solids.ts, join.ts): raise ' +
        'REVIEW_RULES, which makes every review old, then pin the new values here'
    ).toEqual({
      rules: 4,
      joined: {
        triangles: 328,
        mesh: '5b6a04dbc7c332c84710c3fb02bae1b1dc54ef147ed8fe1a7d2dc56afb75cc6f'
      },
      apart: {
        triangles: 304,
        mesh: '878f0ab1aeebc9084c6af6727178958483538dce698d2fcf39d308178fed7734'
      }
    });
  });
});

describe('pastFootprint', () => {
  const box = (...sides: [number, number, number, number, number, number]): ShapeFile =>
    made({ shape: { solids: [{ name: 'tower', box: sides }] } });
  // 20 by 10 m, with a notch 6 m wide and 4 m deep in its +y side
  const notched: Point2[] = [[0, 0], [20, 0], [20, 10], [13, 10], [13, 6], [7, 6], [7, 10], [0, 10]]; // prettier-ignore

  it('finds a wall that crosses a notch between two corners on the footprint', async () => {
    const { corners, furthestM, at } = pastFootprint(await shapeMesh(box(0, 0, 0, 20, 10, 30)), [
      notched
    ]);
    expect(corners).toBe(0);
    // halfway across, 3 m from the notch's sides and 4 m from its end
    expect(Math.abs(furthestM - 3)).toBeLessThanOrEqual(0.01);
    expect(at[0]).toBeCloseTo(10, 1);
    expect(at[1]).toBe(10);
  });

  it('finds nothing past where the walls stand on the footprint or inside it', async () => {
    const square: Point2[] = [[0, 0], [20, 0], [20, 10], [0, 10]]; // prettier-ignore
    const boxes: Parameters<typeof box>[] = [
      [0, 0, 0, 20, 10, 30],
      [2, 2, 0, 9, 9, 30]
    ];
    for (const sides of boxes)
      expect(pastFootprint(await shapeMesh(box(...sides)), [square]).furthestM).toBe(0);
  });

  const rect = (x0: number, y0: number, x1: number, y1: number): Point2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; // prettier-ignore

  it('counts a court the footprint encloses as inside it, whichever way it is wound', async () => {
    const roofed = await shapeMesh(box(0, 0, 0, 40, 30, 12));
    const court = rect(10, 5, 30, 25);
    for (const ring of [court, court.toReversed()])
      expect(pastFootprint(roofed, [ring, rect(0, 0, 40, 30)])).toMatchObject({
        corners: 0,
        furthestM: 0
      });
    // a building of its own in the court changes nothing
    const island = rect(18, 13, 22, 17);
    expect(pastFootprint(roofed, [rect(0, 0, 40, 30), court, island]).furthestM).toBe(0);
  });

  it('still measures a yard that is open on one side, and the ground between two buildings', async () => {
    const roofed = await shapeMesh(box(0, 0, 0, 40, 30, 12));
    const horseshoe: Point2[] = [[0, 0], [40, 0], [40, 30], [30, 30], [30, 10], [10, 10], [10, 30], [0, 30]]; // prettier-ignore
    expect(Math.abs(pastFootprint(roofed, [horseshoe]).furthestM - 10)).toBeLessThanOrEqual(0.01);
    const apart = [rect(0, 0, 10, 30), rect(30, 0, 40, 30)];
    expect(Math.abs(pastFootprint(roofed, apart).furthestM - 10)).toBeLessThanOrEqual(0.01);
  });
});

describe('roofedCourts', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number): Point2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; // prettier-ignore
  // 40 by 30 m, with a court of 20 by 12 and one of 4 by 4
  const footprint = [rect(0, 0, 40, 30), rect(10, 10, 30, 22).toReversed(), rect(33, 3, 37, 7)];
  const courtsOf = async (...solids: ShapeSolid[]) =>
    roofedCourts(await shapeMesh(made({ shape: { solids } })), footprint);
  const round = (holes: Point2[][]): ShapeSolid => ({
    name: 'wings',
    levels: [{ z: 0, rect: [0, 0, 40, 30], holes }, { z: 20 }]
  });
  const open = round([rect(10, 10, 30, 22), rect(33, 3, 37, 7)]);

  it('gives the area a roof covers of each court, and how far from its walls it reaches', async () => {
    const roof: ShapeSolid = { name: 'court roof', box: [9, 9, 12, 31, 23, 13] };
    const [whole, ...more] = await courtsOf(open, roof);
    expect(more).toEqual([]);
    expect(whole.areaM2).toBeCloseTo(240, 1);
    expect(Math.abs(whole.furthestM - 6)).toBeLessThanOrEqual(0.02);
    expect(whole.at[1]).toBeCloseTo(16, 0);
    // one end of it, 3 m in
    const [end] = await courtsOf(open, { name: 'canopy', box: [9, 9, 12, 13, 23, 13] });
    expect(end.areaM2).toBeCloseTo(36, 1);
    expect(Math.abs(end.furthestM - 3)).toBeLessThanOrEqual(0.02);
    // a block with no court drawn in it covers both
    expect((await courtsOf(round([]))).map((c) => Math.round(c.areaM2))).toEqual([240, 16]);
  });

  it('gives none for a court left open, or walls half a metre into it', async () => {
    expect(await courtsOf(open)).toEqual([]);
    expect(await courtsOf(round([rect(10.4, 10.4, 29.6, 21.6), rect(33, 3, 37, 7)]))).toEqual([]);
    expect(roofedCourts(await shapeMesh(made()), [rect(0, 0, 10, 10)])).toEqual([]);
  });
});

describe('the committed files', () => {
  const namesIn = (dir: string) => fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  /** What is wrong with the files of a folder, a line each. */
  const faultsIn = (dir: string): string[] =>
    namesIn(dir).flatMap((name) => {
      try {
        parseShapeFile(fs.readFileSync(path.join(dir, name), 'utf8'), name);
        return [];
      } catch (error) {
        return [(error as Error).message];
      }
    });

  it('are each in the format', () => {
    expect(namesIn(TOWERS_DIR).length).toBeGreaterThan(0);
    expect(faultsIn(TOWERS_DIR)).toEqual([]);
  });

  it('would each be named with a key of the format before', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'towers-review-'));
    try {
      const [name] = namesIn(TOWERS_DIR);
      const file = JSON.parse(fs.readFileSync(path.join(TOWERS_DIR, name), 'utf8'));
      const put = (key: string, of: object) =>
        fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(of));
      put('sound', file);
      for (const key of OLD_KEYS) put(key, { ...file, [key]: {} });
      const old = faultsIn(dir).filter((line) => line.includes('the old format'));
      const named = old.map((line) => line.slice(0, line.indexOf('.json')));
      expect(named.sort()).toEqual([...OLD_KEYS].sort());
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  it('each have a comparison of the shape they hold, without the trees that their review names', () => {
    const hashOf = (value: unknown) =>
      createHash('sha256').update(canonicalJson(value)).digest('hex');
    const old = [...readShapeFiles(TOWERS_DIR).values()].filter((file) => {
      const held = file.comparison?.hashes;
      if (!held) return true;
      const { trees } = placesOf(file, hashesOf(file, held.points));
      return held.shape !== shapeHash(file) || held.trees !== hashOf(trees);
    });
    expect(old.map(shapeFileName)).toEqual([]);
  });
});
