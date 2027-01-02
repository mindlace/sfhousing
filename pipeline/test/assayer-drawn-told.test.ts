// What `score` and a packet say of which shape the map draws: the rule is `drawnShape`'s, the words
// call the program's shape the plain shape.
import { describe, expect, it } from 'vitest';
import { drawnLine, drawnTold, errorsTold, staleTold } from '../assayer/drawn-told';
import { outsideHash } from '../lib/towers/review';
import { drawnShape } from '../lib/towers/comparison';
import { shapeHash, type Comparison, type ShapeFile } from '../lib/towers/shape';
import type { Reviewer, Verdict } from '../lib/towers/review-form';
import { TOWERS } from '../solids-config';

const errors = (wallM: number | null, roofM: number, triangles = 12) => ({
  wallM,
  roofM,
  triangles
});
const POINTS = 'b'.repeat(64);

function fileOf(
  model: ReturnType<typeof errors>,
  said?: { verdict: Verdict; by: Reviewer; why?: string }
): ShapeFile & { comparison: Comparison } {
  const file = {
    format: 2,
    bid: 'b1',
    lots: ['0001001'],
    replaces: [],
    frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
    sources: ['LiDAR'],
    guesses: [],
    solids: []
  } as unknown as ShapeFile;
  const hashes = { shape: shapeHash(file), today: 'a'.repeat(64), points: POINTS, trees: 'c' };
  const comparison = { hashes, points: 9, trees: null, today: errors(0.5, 0.5), model };
  const review = said && {
    ...{ why: 'a look', date: '2026-12-30', evidence: 'lidar' as const, ...said },
    hashes: { shape: hashes.shape, outside: outsideHash(file), points: POINTS }
  };
  return { ...file, comparison, review };
}
const closer = errors(0.1, 0.1);
const further = errors(0.1, 0.9);

describe('which shape is drawn', () => {
  it.each([
    [
      'closer',
      fileOf(closer),
      'the model',
      'the model is closer to the points than the plain shape'
    ],
    [
      'no closer',
      fileOf(further),
      'the plain shape',
      'the model is no closer to the points than the plain shape on its roof error'
    ],
    [
      "the owner's draw",
      fileOf(further, { verdict: 'draw', by: 'owner' }),
      'the model',
      'the owner said draw on 2026-12-30'
    ],
    [
      // a reviewer's own words are left as they are
      'worse',
      fileOf(closer, { verdict: 'worse', by: 'agent', why: "today's shape is nearer" }),
      'the plain shape',
      "the review by agent of 2026-12-30: today's shape is nearer"
    ]
  ])('is told by the rule of `solids`: %s', (_, file, drawn, why) => {
    expect(drawnTold(file)).toMatchObject({ drawn, why });
    expect(drawn === 'the model').toBe(drawnShape(file).fallback === null);
    expect(drawnLine(file, file.comparison.hashes)).toBe(`The map draws ${drawn}: ${why}`);
  });

  it('is the plain one for a model of too many triangles, whoever said draw', () => {
    const many = errors(0.1, 0.1, TOWERS.triangles + 1);
    const told = drawnTold(fileOf(many, { verdict: 'draw', by: 'owner' }));
    expect(told.drawn).toBe('the plain shape');
    expect(told.against.map(({ fallback }) => fallback)).toEqual(['triangles']);
  });

  it('is open without a score, and told as of then with an old one', () => {
    const file = fileOf(closer);
    const { hashes } = file.comparison;
    const now = { ...hashes, today: 'd'.repeat(64) };
    expect(drawnLine({ ...file, comparison: undefined }, hashes)).toBe(
      'Which of the two the map draws is open, as nobody has scored it: ' +
        'scripts/assay score b1 settles it'
    );
    expect(staleTold(file, hashes)).toBeNull();
    expect(staleTold(file, now)).toBe('scored before a change of the plain shape');
    expect(drawnLine(file, now)).toBe(
      'By its last score the map draws the model: the model is closer to the points than the ' +
        'plain shape. That is old, scored before a change of the plain shape: ' +
        'scripts/assay score b1 settles it'
    );
  });

  it('is settled by `worse`, with no score or an old one', () => {
    const file = fileOf(closer, { verdict: 'worse', by: 'agent', why: 'it is another building' });
    const { hashes } = file.comparison;
    const line =
      'The map draws the plain shape: the review by agent of 2026-12-30: it is another building';
    expect(drawnLine({ ...file, comparison: undefined }, hashes)).toBe(line);
    expect(drawnLine(file, { ...hashes, today: 'd'.repeat(64) })).toBe(line);
  });

  it('names both errors', () => {
    expect(errorsTold(fileOf(closer).comparison)).toBe('plain 0.500 / 0.500, model 0.100 / 0.100');
  });
});
