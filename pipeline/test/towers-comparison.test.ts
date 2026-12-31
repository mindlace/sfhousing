// Which of a hand-made tower's two shapes is drawn, when its comparison is out of date, and which
// places of its review are left out of the points.
import { describe, expect, it } from 'vitest';
import type { SolidMesh } from '../../src/lib/solids/piece';
import {
  describePoints,
  drawnShape,
  staleComparison,
  todayHash,
  placesOf
} from '../lib/towers/comparison';
import { outsideHash } from '../lib/towers/review';
import {
  shapeHash,
  type Comparison,
  type ReviewedPatch,
  type ShapeErrors,
  type ShapeFile,
  type ShapeReview
} from '../lib/towers/shape';

const POINTS = 'b'.repeat(64);
const errors = (wallM: number | null, roofM: number): ShapeErrors => ({
  wallM,
  roofM,
  triangles: 60
});
const TODAY = errors(0.5, 0.8);

function made(model = errors(0.4, 0.7), today = TODAY): ShapeFile {
  const file: ShapeFile = {
    format: 'sfh-shape/2',
    bid: 'a',
    lots: ['0001'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
    shape: { solids: [{ name: 'tower', box: [0, 0, 0, 10, 10, 30] }] }
  };
  const hashes = { shape: shapeHash(file), today: 'a'.repeat(64), points: POINTS, trees: '0' };
  return { ...file, comparison: { hashes, points: 9000, trees: null, today, model } };
}

const hashesOf = (file: ShapeFile) => ({
  shape: shapeHash(file),
  outside: outsideHash(file),
  points: POINTS
});
const reviewed = (over: Partial<ShapeReview>, file = made()): ShapeFile => ({
  ...file,
  review: {
    verdict: 'draw',
    by: 'agent',
    date: '2026-12-29',
    why: 'it is the building',
    evidence: 'lidar',
    hashes: hashesOf(file),
    ...over
  }
});
const FARTHER = errors(0.9, 0.9);

describe('drawnShape', () => {
  it.each([
    ['closer on both', errors(0.4, 0.7), TODAY, null],
    ['closer on the walls alone', errors(0.4, 0.9), TODAY, /its roof error$/],
    ['closer on the roofs alone', errors(0.6, 0.7), TODAY, /its wall error$/],
    ['closer on neither', FARTHER, TODAY, /its wall and roof error$/],
    ['as close on the walls', errors(0.5, 0.7), TODAY, /its wall error$/],
    ['as close on the roofs', errors(0.4, 0.8), TODAY, /its roof error$/],
    ['with no wall error and closer on the roofs', errors(null, 0.7), errors(null, 0.8), null],
    ['with no wall error and as close', errors(null, 0.8), errors(null, 0.8), /its roof error$/]
  ])('a model that is %s', (_, model, today, why) => {
    const { fallback } = drawnShape(made(model, today));
    expect(fallback?.fallback).toBe(why ? 'score' : undefined);
    expect(fallback?.why ?? '').toMatch(why ?? /^$/);
  });

  it("lets the owner's draw decide while it is in date, and nobody else's", () => {
    const of = (over: Partial<ShapeReview>) =>
      drawnShape(reviewed(over, made(FARTHER))).fallback?.fallback;
    expect(of({ by: 'owner' })).toBeUndefined();
    expect(of({ by: 'agent' })).toBe('score');
    for (const verdict of ['fix', 'unsure'] as const)
      expect(of({ by: 'owner', verdict })).toBe('score');
    const file = made(FARTHER);
    for (const of_ of ['shape', 'outside', 'points'] as const)
      expect(of({ by: 'owner', hashes: { ...hashesOf(file), [of_]: 'c'.repeat(64) } })).toBe(
        'score'
      );
  });

  it('keeps the plain shape for worse, whatever the comparison says', () => {
    for (const by of ['agent', 'owner'] as const)
      expect(drawnShape(reviewed({ verdict: 'worse', by })).fallback?.fallback).toBe('worse');
  });

  it('has nothing to say of a file that nobody scored', () => {
    expect(() => drawnShape({ ...made(), comparison: undefined })).toThrow(/a\.json: not scored/);
  });
});

describe('placesOf', () => {
  const place = (areaM2: number, what?: string): ReviewedPatch => ({
    kind: 'missing',
    areaM2,
    bounds: [0, 0, areaM2, 1],
    ...(what ? { named: { what, share: 0.9 } } : {})
  });
  const file = reviewed({
    excused: [
      place(20, 'tree'),
      place(30, 'bridge_or_freeway'),
      place(40, 'crane_ship_or_vehicle')
    ],
    unexplained: [place(50, 'tree'), place(60)]
  });

  it('takes the excused places with the name of a tree, and no other', () => {
    const { trees, others } = placesOf(file, hashesOf(file));
    expect(trees).toEqual([{ kind: 'missing', areaM2: 20, bounds: [0, 0, 20, 1] }]);
    expect(others.map(({ areaM2 }) => areaM2)).toEqual([30, 40, 50, 60]);
  });

  it('takes none from an old review, or with no review', () => {
    const none = { trees: [], others: [] };
    expect(placesOf(file, { ...hashesOf(file), points: 'c'.repeat(64) })).toEqual(none);
    expect(placesOf(made(), hashesOf(made()))).toEqual(none);
  });
});

describe('staleComparison', () => {
  const file = made();
  const now = file.comparison!.hashes;

  it('is null while nothing changed, and names what did', () => {
    expect(staleComparison(file, now)).toBeNull();
    expect(staleComparison({ ...file, comparison: undefined }, now)).toBe('not scored');
    const says = (over: Partial<Comparison['hashes']>) =>
      staleComparison(file, { ...now, ...over });
    expect(says({ shape: 'x' })).toBe('scored before a change of its shape');
    expect(says({ today: 'x', trees: 'x' })).toBe(
      "scored before a change of today's mesh and the trees that its review excuses"
    );
    expect(says({ points: 'x' })).toMatch(/the source of its points$/);
  });
});

describe('todayHash', () => {
  const mesh = (zDm = 0): SolidMesh => ({
    x: Int32Array.of(0, 100, 0),
    y: Int32Array.of(0, 0, 100),
    zDm: Uint16Array.of(0, 0, zDm),
    normals: new Int8Array(9),
    gradient: new Uint8Array(3),
    indices: Uint32Array.of(0, 1, 2)
  });
  const piece = (ordinal = 0, parcelId = '0001', zDm = 0) => ({
    parcelId,
    ordinal,
    mesh: mesh(zDm)
  });
  it('is of each piece in order: its lot, its number and its mesh', () => {
    const [one, two] = [piece(), piece(1)];
    expect(todayHash([one, two])).toBe(todayHash([piece(), piece(1)]));
    const all = [
      [one, two],
      [two, one],
      [one],
      [one, piece(1, '0002')],
      [one, piece(1, '0001', 1)]
    ].map(todayHash);
    expect(new Set(all).size).toBe(all.length);
  });
});

it('says which points the errors rest on', () => {
  const { comparison } = made();
  expect(describePoints(comparison!)).toBe('9000 points');
  expect(describePoints({ ...comparison!, trees: { places: 2, points: 40 } })).toBe(
    '9000 points, 40 more left out as trees at 2 places that the review excuses'
  );
});
