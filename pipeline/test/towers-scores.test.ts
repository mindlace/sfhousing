// The scores of the hand-made towers: when they are old, and which version they have drawn.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ArtifactPiece } from '../lib/solids/assemble';
import { pastFootprint, roofedCourts } from '../lib/towers/check';
import { shapeMesh } from '../lib/towers/join';
import {
  drawnVersions,
  pointsHash,
  scoreFallbacks,
  SCORE_RULES,
  staleScores,
  todayHash,
  type ShapeScores
} from '../lib/towers/scores';
import {
  formatShapeFile,
  parseShapeFile,
  readShapeFiles,
  shapeHash,
  TOWERS_DIR,
  type Point2,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';

const now = { today: 'a'.repeat(64), points: 'b'.repeat(64) };
type Errors = [wallM: number | null, roofM: number];

/** A file whose shape scored these errors, its scores in date. */
function scored(today: Errors, model: Errors, accepted?: string): ShapeFile {
  const file: ShapeFile = {
    format: 'sfh-shape/2',
    bid: 'a',
    lots: ['0001'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
    pastFootprintM: 0,
    ...(accepted ? { accepted } : {}),
    shape: { solids: [{ name: 'tower', box: [0, 0, 0, 10, 10, 30] }] }
  };
  const version = ([wallM, roofM]: Errors) => ({ wallM, roofM, triangles: 12 });
  const scores: ShapeScores = {
    hashes: { shape: shapeHash(file), ...now },
    points: 5000,
    today: version(today),
    model: version(model),
    pastFootprintM: 0,
    pastSupportM: null,
    pastSilentShare: null
  };
  return { ...file, scores };
}

describe('drawnVersions', () => {
  it.each<[Errors, Errors, string]>([
    // today, model [wall, roof]
    [[1, 1], [0.5, 0.5], 'model'],
    [[1, 1], [0.3, 1.0], 'today'], // a tie is not a win
    [[1, 1], [0.5, 1.2], 'today'],
    [[1, 1], [1.2, 0.5], 'today']
  ])('draws the shape when both its errors are lower: %j %j', (today, model, drawn) => {
    expect(drawnVersions(scored(today, model)).drawn).toBe(drawn);
  });

  it('lets the roofs decide when no point measures a wall', () => {
    expect(drawnVersions(scored([null, 1], [null, 0.5])).drawn).toBe('model');
    expect(drawnVersions(scored([null, 1], [null, 1])).why).toMatch(/its roof error$/);
  });

  it('says which error lost', () => {
    expect(drawnVersions(scored([1, 1], [0.5, 1.2])).why).toMatch(/its roof error$/);
    expect(drawnVersions(scored([1, 1], [1, 2])).why).toMatch(/its wall and roof error$/);
  });

  it('an accepted landmark skips the contest', () => {
    const losing = scored([1, 1], [4, 4], 'owner, 2026-12-22');
    expect(drawnVersions(losing).drawn).toBe('model');
    expect(drawnVersions(losing).why).toMatch(/owner, 2026-12-22/);
  });

  it('will not choose without scores', () => {
    const { scores, ...file } = scored([1, 1], [0.5, 0.5]);
    expect(scores).toBeDefined();
    expect(() => drawnVersions(file)).toThrow(/0001_a\.json.*not scored/);
  });
});

describe('scoreFallbacks', () => {
  const near = scored([1, 1], [0.5, 0.5]);
  const withScores = (file: ShapeFile, change: Partial<ShapeScores>): ShapeFile => ({
    ...file,
    scores: { ...file.scores!, ...change }
  });
  const reasons = (file: ShapeFile) => scoreFallbacks(file).map((f) => f.fallback);

  it('finds nothing against a shape that the scores let be drawn', () => {
    expect(scoreFallbacks(near)).toEqual([]);
    expect(scoreFallbacks(withScores(near, { pastFootprintM: 8, pastSupportM: 1 }))).toEqual([]);
  });

  it('names every check the scores already say it fails, in the order they are made', () => {
    const model = { wallM: 0.5, roofM: 3, triangles: 25_001 };
    const all = withScores(near, { model, pastFootprintM: 8.4, pastSupportM: 1.4 });
    expect(reasons(all)).toEqual(['score', 'triangles', 'past', 'support']);
    expect(scoreFallbacks(all).map((f) => f.why)).toEqual([
      "it is no closer than today's shape on its roof error",
      '25001 triangles, 25000 at most',
      '8.40 m past the footprint, 8 m at most',
      'its walls past the footprint are 1.4 m from a point, 1 m at most'
    ]);
  });

  it('holds an accepted landmark to neither its errors nor its support', () => {
    const accepted = scored([1, 1], [4, 4], 'owner, 2026-12-22');
    expect(reasons(withScores(accepted, { pastSupportM: 3 }))).toEqual([]);
    expect(reasons(withScores(accepted, { pastFootprintM: 9 }))).toEqual(['past']);
  });
});

describe('staleScores', () => {
  const file = scored([1, 1], [0.5, 0.5]);

  it("a changed today's mesh is stale, and so is a changed shape or point source", () => {
    expect(staleScores(file, now)).toBeNull();
    expect(staleScores(file, { ...now, today: 'x' })).toMatch(/today/);
    expect(staleScores({ ...file, pastFootprintM: 3 }, now)).toMatch(/shape/);
    expect(staleScores(file, { ...now, points: 'x' })).toMatch(/points/);
    expect(staleScores({ ...file, scores: undefined }, now)).toBe('not scored');
  });

  it('writing the scores does not change the shape hash', () => {
    const written = parseShapeFile(formatShapeFile(file), 'x.json');
    expect(written.scores).toEqual(file.scores);
    expect(staleScores(written, now)).toBeNull();
  });
});

describe('the hashes', () => {
  const piece = (over: Partial<ArtifactPiece> = {}, x = 7): ArtifactPiece =>
    ({
      parcelId: '0001',
      ordinal: 0,
      mesh: {
        x: Int32Array.from([0, x, 0]),
        y: Int32Array.from([0, 0, 7]),
        zDm: Uint16Array.from([0, 0, 0]),
        normals: new Int8Array(9),
        gradient: new Uint8Array(3),
        indices: Uint32Array.from([0, 1, 2])
      },
      ...over
    }) as ArtifactPiece;

  it("today's hash changes with a piece's lot, its number, its mesh and the order", () => {
    const [one, two] = [piece(), piece({ ordinal: 1 }, 8)];
    const hashes = [
      todayHash([one, two]),
      todayHash([two, one]),
      todayHash([one]),
      todayHash([one, piece({ ordinal: 2 }, 8)]),
      todayHash([one, piece({ ordinal: 1, parcelId: '0002' }, 8)]),
      todayHash([one, piece({ ordinal: 1 }, 9)])
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
    expect(todayHash([piece(), piece({ ordinal: 1 }, 8)])).toBe(hashes[0]);
  });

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
});

describe('the mesh that is scored', () => {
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
  const made: ShapeFile = {
    ...scored([1, 1], [0.5, 0.5]),
    shape: { solids },
    accepted: 'owner, 2026-12-22'
  };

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

  it('is the one SCORE_RULES names', async () => {
    const now = {
      rules: SCORE_RULES,
      joined: await digest(made),
      apart: await digest({ ...made, join: false })
    };
    expect(
      now,
      'a shape file no longer makes the mesh it was scored on (solids.ts, join.ts): raise ' +
        'SCORE_RULES, score every tower again (towers score --all), then pin the new values here'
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
  const box = (...sides: [number, number, number, number, number, number]): ShapeFile => {
    const solids: ShapeSolid[] = [{ name: 'tower', box: sides }];
    return { ...scored([1, 1], [0.5, 0.5]), shape: { solids } };
  };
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
    roofedCourts(await shapeMesh({ ...scored([1, 1], [0.5, 0.5]), shape: { solids } }), footprint);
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
    expect(
      roofedCourts(await shapeMesh({ ...scored([1, 1], [0.5, 0.5]) }), [rect(0, 0, 10, 10)])
    ).toEqual([]);
  });
});

describe('the committed scores', () => {
  const files = [...readShapeFiles(TOWERS_DIR).values()].map(
    (file) => [file.lots[0], file] as const
  );

  it.each(files)('%s is scored on the shape it holds', (_, file) => {
    expect(file.scores?.hashes.shape).toBe(shapeHash(file));
    expect(file.scores?.pastFootprintM).toBe(file.pastFootprintM);
  });

  it.each(files)('%s still makes as many triangles as were scored', async (_, file) => {
    // the made shape above has few of the near-flat faces and close corners that cleaning settles
    expect(
      (await shapeMesh(file)).indices.length / 3,
      'the code no longer makes the mesh that was scored (solids.ts, join.ts): raise SCORE_RULES ' +
        'and score every tower again (towers score --all)'
    ).toBe(file.scores!.model.triangles);
  });
});
