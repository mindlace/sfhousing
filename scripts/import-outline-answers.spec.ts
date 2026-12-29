import { describe, expect, it } from 'vitest';
import type { MultiPoly } from '../pipeline/geom';
import type { Lock, LockEntry } from '../pipeline/lib/lock';
import { seenHash } from '../pipeline/lib/outlines/answers';
import { answerOf, changedSources, entryHash, type LookRow } from './import-outline-answers';

const at = (x: number): MultiPoly => [
  [
    [
      [x, 37.79],
      [x + 0.0001, 37.79],
      [x + 0.0001, 37.7901]
    ]
  ]
];
const outlines = {
  overture: new Map([
    ['o1', { shape: at(-122.41) }],
    ['o2', { shape: at(-122.42) }]
  ]),
  city: new Map([
    ['201006.0000001', { shape: at(-122.43), areaM2: 80 }],
    ['201006.0000002', { shape: at(-122.44), areaM2: 9.99 }],
    ['201006.0000003', { shape: at(-122.45), areaM2: 10 }]
  ])
};

/** The words for a building only the City has. */
const ONLY_CITY = ['missing', 'misplaced', 'shed', 'drawn', 'none'];
const lookRow = (row: Partial<LookRow>): LookRow => ({
  bids: ONLY_CITY.includes(row.choice ?? '') ? [] : ['o1'],
  city: ['201006.0000001'],
  choice: 'City',
  better: '',
  sure: 'high',
  why: 'Follows the walls',
  reader: 'r1',
  ...row
});

describe('answerOf', () => {
  it.each([
    ['City', 'city'],
    ['Overture', 'overture'],
    ['same', 'same'],
    ['gone', 'gone'],
    ['missing', 'add'],
    ['misplaced', 'add'],
    ['shed', 'not-add'],
    ['drawn', 'not-add'],
    ['none', 'not-add']
  ])('takes %s as %s', (from, to) => {
    expect(answerOf(lookRow({ choice: from }), outlines).choice).toBe(to);
  });

  it('takes unclear as not-add for a building only the City has', () => {
    expect(answerOf(lookRow({ choice: 'unclear', bids: [] }), outlines).choice).toBe('not-add');
    expect(answerOf(lookRow({ choice: 'unclear' }), outlines).choice).toBe('unclear');
  });

  it('keeps the first word in the reason when the choice was another', () => {
    const reason = (choice: string) => answerOf(lookRow({ choice }), outlines).reason;
    expect(reason('misplaced')).toBe('misplaced: Follows the walls');
    expect(reason('shed')).toBe('shed: Follows the walls');
    expect(reason('City')).toBe('Follows the walls');
  });

  it('keeps the better one only with neither', () => {
    const better = (choice: string) =>
      answerOf(lookRow({ choice, better: 'Overture' }), outlines).better;
    expect([better('neither'), better('Overture')]).toEqual(['overture', '']);
  });

  it('sorts the ids, leaves out City pieces under 10 m2 and hashes the others', () => {
    const row = lookRow({
      bids: ['o2', 'o1'],
      city: ['201006.0000003', '201006.0000002', '201006.0000001']
    });
    const answer = answerOf(row, outlines);
    expect(answer.overture).toEqual(['o1', 'o2']);
    expect(answer.city).toEqual(['201006.0000001', '201006.0000003']);
    expect(answer.seen).toBe(
      seenHash(
        [
          { id: 'o1', shape: at(-122.41) },
          { id: 'o2', shape: at(-122.42) }
        ],
        [
          { id: '201006.0000001', shape: at(-122.43) },
          { id: '201006.0000003', shape: at(-122.45) }
        ]
      )
    );
  });

  it('refuses a word it does not know and an outline that is not there', () => {
    expect(() => answerOf(lookRow({ choice: 'yellow' }), outlines)).toThrow(/yellow/);
    expect(() => answerOf(lookRow({ choice: 'missing', bids: ['o1'] }), outlines)).toThrow(
      /missing/
    );
    expect(() => answerOf(lookRow({ bids: ['o7'] }), outlines)).toThrow(/o7/);
  });
});

it('names each source whose lock entry is not the one the readers saw', () => {
  const entry = (id: string): LockEntry => ({
    id,
    files: [],
    retrievedAt: '',
    upstreamVersion: '1',
    rowCount: 1,
    license: '',
    homepage: ''
  });
  const [buildings, footprints] = ['overture-buildings', 'datasf-footprints'].map(entry);
  const seen = {
    'overture-buildings': entryHash(buildings),
    'datasf-footprints': entryHash(footprints)
  };
  const changed = (...sources: LockEntry[]) => changedSources({ sources } as Lock, seen);
  expect(changed(buildings, footprints)).toEqual([]);
  expect(changed(buildings, { ...footprints, rowCount: 2 })).toEqual(['datasf-footprints']);
  expect(changed(footprints)).toEqual(['overture-buildings']);
});
