// The scores of the hand-made towers: when they are old, and which version they have drawn.
import { describe, expect, it } from 'vitest';
import type { ArtifactPiece } from '../lib/solids/assemble';
import {
  drawnVersions,
  pointsHash,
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
  type ShapeFile
} from '../lib/towers/shape';

const now = { today: 'a'.repeat(64), points: 'b'.repeat(64) };
type Errors = [wallM: number, roofM: number];

/** A file whose shapes scored these errors, its scores in date. */
function scored(today: Errors, plain: Errors, detailed: Errors | null): ShapeFile {
  const box = { solids: [{ name: 'tower', box: [0, 0, 0, 10, 10, 30] }] } as ShapeFile['plain'];
  const file: ShapeFile = {
    format: 'sfh-shape/1',
    bid: 'a',
    lots: ['0001'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
    pastFootprintM: 0,
    plain: box,
    detailed: detailed && box,
    ...(detailed ? {} : { accepted: 'owner, 2026-12-22' })
  };
  const version = ([wallM, roofM]: Errors) => ({ wallM, roofM, triangles: 12 });
  const scores: ShapeScores = {
    hashes: { shape: shapeHash(file), ...now },
    points: 5000,
    today: version(today),
    plain: version(plain),
    detailed: detailed && version(detailed),
    pastFootprintM: 0,
    pastSupportM: null
  };
  return { ...file, scores };
}

describe('drawnVersions', () => {
  it.each<[Errors, Errors, Errors, string, string]>([
    // today, plain, detailed [wall, roof] -> far, near
    [[1, 1], [0.5, 0.5], [0.3, 0.3], 'plain', 'detailed'],
    [[1, 1], [0.5, 0.5], [0.3, 1.0], 'plain', 'plain'], // a tie is not a win
    [[1, 1], [0.5, 1.2], [0.3, 0.3], 'today', 'today'], // plain fails: today's stays
    [[1, 1], [0.5, 0.5], [0.6, 0.6], 'plain', 'detailed'] // detailed has to beat today, not plain
  ])('draws by both errors: %j %j %j', (today, plain, detailed, far, near) => {
    expect(drawnVersions(scored(today, plain, detailed))).toMatchObject({ far, near });
  });

  it('says which error lost', () => {
    expect(drawnVersions(scored([1, 1], [0.5, 1.2], [0.3, 0.3])).why).toMatch(/plain.*roof/);
    expect(drawnVersions(scored([1, 1], [0.5, 0.5], [1, 0.3])).why).toMatch(/detailed.*wall/);
  });

  it('an accepted landmark skips the contest', () => {
    const losing = scored([1, 1], [4, 4], null);
    expect(drawnVersions(losing)).toMatchObject({ far: 'plain', near: 'plain' });
    expect(drawnVersions(losing).why).toMatch(/owner, 2026-12-22/);
  });

  it('will not choose without scores', () => {
    const { scores, ...file } = scored([1, 1], [0.5, 0.5], [0.3, 0.3]);
    expect(scores).toBeDefined();
    expect(() => drawnVersions(file)).toThrow(/0001_a\.json.*not scored/);
  });
});

describe('staleScores', () => {
  const file = scored([1, 1], [0.5, 0.5], [0.3, 0.3]);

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

describe('the committed scores', () => {
  const files = [...readShapeFiles(TOWERS_DIR).values()].map(
    (file) => [file.lots[0], file] as const
  );

  it.each(files)('%s is scored on the shape it holds', (_, file) => {
    expect(file.scores?.hashes.shape).toBe(shapeHash(file));
    expect(file.scores?.pastFootprintM).toBe(file.pastFootprintM);
  });
});
