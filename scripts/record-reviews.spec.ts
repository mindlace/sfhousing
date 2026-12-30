// The rules by which the verdicts of the full review go into the shape files, on made files.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Packet } from '../pipeline/assayer/review-file';
import type { Duck } from '../pipeline/lib/duck';
import { canonicalJson } from '../pipeline/lib/lock';
import { reviewHashes, type ReviewHashes } from '../pipeline/lib/towers/review-hashes';
import {
  formatShapeFile,
  parseShapeFile,
  type ReviewedPatch,
  type ShapeFile,
  type ShapeReview
} from '../pipeline/lib/towers/shape';
import type { RawFiles } from '../pipeline/lib/towers/site';
import { latest, record, type Case } from './record-reviews';

// no city and no survey is read: the points of every made building are the same
vi.mock('../pipeline/lib/towers/site', () => ({ siteOf: async () => ({}), replacedBy: () => [] }));
vi.mock('../pipeline/lib/towers/review-hashes', async () => {
  const { shapeHash } = await import('../pipeline/lib/towers/shape');
  const { outsideHash } = await import('../pipeline/lib/towers/review');
  return {
    reviewHashes: (_: unknown, file: ShapeFile) => ({
      shape: shapeHash(file),
      outside: outsideHash(file),
      points: 'c'.repeat(64)
    })
  };
});

const NAME = '0001_a.json';
const O = {} as RawFiles;
const sha256 = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');

const FILE: ShapeFile = {
  format: 'sfh-shape/2',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [1, 2], angle: 0 },
  shape: { solids: [{ name: 'hall', box: [0, 0, 0, 10, 10, 8] }] }
};
/** The file as it was when it was judged, with the keys of then. */
const THEN = { ...FILE, pastFootprintM: 1.2, scores: { points: 5 } };
const { scores: _, ...HASHED } = THEN;
const PLACE: ReviewedPatch = { kind: 'missing', areaM2: 20, bounds: [0, 0, 4, 5] };
const TREE = { ...PLACE, named: { what: 'tree', share: 0.97 } };
const WING = { ...PLACE, areaM2: 9, named: { what: 'annex', share: 0.4 } };
const PACKET: Packet = {
  bid: 'a',
  evidence: 'lidar',
  hashes: { shape: sha256(HASHED), outside: sha256([]), points: 'c'.repeat(64) },
  patches: [
    { ...TREE, asked: true, excused: true },
    { ...WING, asked: true, excused: false }
  ]
};
const SAID = { verdict: 'draw', why: 'It is the building.' } as const;
const caseOf = (over: Partial<Case> = {}): Case => ({
  name: NAME,
  judged: JSON.stringify(THEN),
  packet: PACKET,
  said: SAID,
  ...over
});
const ownerReview = (hashes: ReviewHashes, over: Partial<ShapeReview> = {}): ShapeReview => ({
  verdict: 'draw',
  by: 'owner',
  date: '2026-12-23',
  why: "accepted, in the owner's words",
  evidence: 'lidar',
  hashes,
  ...over
});
const hashesOf = (file: ShapeFile) => reviewHashes(O, file, {} as never);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'record-reviews-'));
});
afterEach(() => rmSync(dir, { recursive: true }));

/** Writes the file, records the case, and gives what is said and the file after it. */
async function recorded(file: ShapeFile, of: Case) {
  const before = formatShapeFile(file);
  writeFileSync(join(dir, NAME), before);
  const said = await record(O, {} as Duck, dir, of);
  const after = readFileSync(join(dir, NAME), 'utf8');
  return { said, untouched: after === before, review: parseShapeFile(after, NAME).review };
}

describe('record', () => {
  it('records the verdict with the places of the packet, of the shape as it is hashed now', async () => {
    const { said, review } = await recorded(FILE, caseOf());
    expect(said).toMatchObject({ recorded: 'draw by agent' });
    expect(review).toEqual({
      ...{ verdict: 'draw', by: 'agent', date: '2026-12-29', why: 'It is the building.' },
      evidence: 'lidar',
      excused: [TREE],
      unexplained: [WING],
      hashes: hashesOf(FILE)
    });
    expect(review!.hashes.shape).not.toBe(PACKET.hashes.shape);
  });

  const moved = { ...FILE, shape: { solids: [{ name: 'hall', box: [0, 0, 0, 10, 10, 9] }] } };
  it.each<[string, ShapeFile, Partial<Case>, RegExp]>([
    ['the shape', moved as ShapeFile, {}, /changed since it was judged: shape$/],
    ['outside', { ...FILE, outside: [{ part: 'hall', why: 'x' }] }, {}, /judged: outside$/],
    ['a guess', { ...FILE, guesses: [{ what: 'a', why: 'b' }] }, {}, /judged: guesses$/],
    [
      'the points',
      FILE,
      { packet: { ...PACKET, hashes: { ...PACKET.hashes, points: 'd'.repeat(64) } } },
      /the points/
    ],
    [
      'the text that the packet was made of',
      FILE,
      { judged: JSON.stringify({ ...THEN, pastFootprintM: 1.3 }) },
      /not the file that the packet was made of/
    ]
  ])('records nothing when %s is not as it was judged', async (_, file, over, why) => {
    const { said, untouched } = await recorded(file, caseOf(over));
    expect(said).toEqual({ not: expect.stringMatching(why) });
    expect(untouched).toBe(true);
  });

  it('keeps the owner’s verdict word for word, and gives it the two lists alone', async () => {
    const own = ownerReview(hashesOf(FILE));
    for (const said of [undefined, { verdict: 'fix', why: 'a wing is missing' } as const]) {
      const { said: line, review } = await recorded({ ...FILE, review: own }, caseOf({ said }));
      const kept = said && 'the owner said draw on 2026-12-23; the reader said fix';
      expect(line).toEqual({
        ...{ recorded: 'places of draw by owner', kept },
        line: expect.any(String)
      });
      expect(review).toEqual({ ...own, excused: [TREE], unexplained: [WING] });
      // one that has its lists is left alone
      const listed = { ...own, excused: [], unexplained: [] };
      const again = await recorded({ ...FILE, review: listed }, caseOf({ said }));
      expect(again.untouched).toBe(true);
    }
    const change = { kind: 'gone', note: 'Demolished.' };
    const { review } = await recorded({ ...FILE, review: own }, caseOf({ change }));
    expect(review).toMatchObject({ verdict: 'draw', why: own.why });
  });

  it('gives no lists to an owner’s verdict of another shape, and takes the reader’s in its place', async () => {
    const old = ownerReview({ ...hashesOf(FILE), shape: 'e'.repeat(64) });
    const without = await recorded({ ...FILE, review: old }, caseOf({ said: undefined }));
    expect(without.untouched).toBe(true);
    const { review } = await recorded({ ...FILE, review: old }, caseOf());
    expect(review).toMatchObject({ verdict: 'draw', by: 'agent' });
  });

  it.each(['gone', 'replaced', 'rebuilt', 'part added', 'part removed'])(
    'records a building that is %s in the newer photo as fix, with the note',
    async (kind) => {
      const change = { kind, note: 'The hall is gone.' };
      const { said, review } = await recorded(FILE, caseOf({ change }));
      expect(said).toMatchObject({ recorded: 'fix by agent' });
      expect(review!.verdict).toBe('fix');
      expect(review!.why).toBe(
        `It is the building. By the photos of 2023 and 2025 (${kind}): The hall is gone.`
      );
      // nobody reviewed it
      const none = await recorded(FILE, caseOf({ change, said: undefined }));
      expect(none.said).toEqual({ not: `${kind} by the photos, and nobody has reviewed it` });
      expect(none.untouched).toBe(true);
    }
  );

  it('changes no verdict of a building under construction', async () => {
    const change = { kind: 'under construction', note: 'Finished by 2025.' };
    const { review } = await recorded(FILE, caseOf({ change }));
    expect(review).toMatchObject({ verdict: 'draw', why: 'It is the building.' });
  });

  it('says nothing of a building that nobody reviewed', async () => {
    const { said, untouched } = await recorded(FILE, caseOf({ said: undefined }));
    expect(said).toBeNull();
    expect(untouched).toBe(true);
  });
});

describe('latest', () => {
  it('takes the second look for the first, whatever the order of the sets', () => {
    const first = { case: 'case-1', verdict: 'fix', why: 'a' } as const;
    const second = { case: 'case-1', verdict: 'draw', why: 'b' } as const;
    const other = { case: 'case-2', verdict: 'draw', why: 'c' } as const;
    const sets: Parameters<typeof latest>[0][] = [
      { '101': [first, other], '180': [second] },
      { '180': [second], '101': [first, other] }
    ];
    for (const of of sets)
      expect(latest(of)).toEqual(
        new Map<string, unknown>([
          ['case-1', second],
          ['case-2', other]
        ])
      );
  });

  it('refuses a case judged twice by first looks', () => {
    const said = { case: 'case-1', verdict: 'draw', why: 'a' } as const;
    expect(() => latest({ '101': [said], '102': [said] })).toThrow(/case-1/);
  });
});
