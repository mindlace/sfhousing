import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  parseRefiles,
  RefilesFormatError,
  REFILES_JSON,
  type RefileLabel,
  type RefileReview
} from '../../enrichment/refiles-schema';

const hash = 'a'.repeat(64);
const r = (o: Partial<RefileReview> = {}): RefileReview => ({
  earlier: 'PRJ:2019-000101PRJ',
  later: 'PRJ:2021-000102PRJ',
  label: 'refile',
  confidence: 'high',
  reason: 'Same site, larger programme.',
  inputHash: hash,
  ...o
});

describe('parseRefiles', () => {
  it('parses a valid array to the same values', () => {
    const json = [r(), r({ earlier: 'PRJ:2017-000100PRJ', later: 'PRJ:2023-000103PRJ' })];
    expect(parseRefiles(json)).toEqual(json);
  });

  it('parses the shipped file to its own reviews, at least one', () => {
    const json = JSON.parse(readFileSync(REFILES_JSON, 'utf8'));
    expect(parseRefiles(json)).toEqual(json);
    expect(json.length).toBeGreaterThan(0);
  });

  it.each([
    ['equal ids', [r({ later: 'PRJ:2019-000101PRJ' })], 'review 0', /earlier/],
    ['unknown label', [r({ label: 'duplicate' as RefileLabel })], 'review 0', /label/],
    // Owner's ruling 18: two labels only; no label removes a record.
    ['not-a-project', [r({ label: 'not-a-project' as RefileLabel })], 'review 0', /label/],
    ['empty reason', [r({ reason: '' })], 'review 0', /reason/],
    ['hash not 64 hex', [r({ inputHash: 'abc' })], 'review 0', /inputHash/],
    [
      'two refiles share an earlier',
      [r(), r({ later: 'PRJ:2023-000103PRJ' })],
      'review 1',
      /earlier/
    ],
    ['two refiles share a later', [r(), r({ earlier: 'PRJ:2017-000100PRJ' })], 'review 1', /later/],
    [
      'two additions share a later',
      [r({ label: 'addition' }), r({ earlier: 'PRJ:2017-000100PRJ', label: 'addition' })],
      'review 1',
      /later/
    ],
    [
      "an addition whose later is a refile's later",
      [r(), r({ earlier: 'PRJ:2017-000100PRJ', label: 'addition' })],
      'review 1',
      /refile/
    ],
    [
      "an addition whose later is a refile's earlier",
      [r(), r({ earlier: 'PRJ:2017-000100PRJ', later: 'PRJ:2019-000101PRJ', label: 'addition' })],
      'review 1',
      /refile/
    ],
    [
      'a refile after an addition on its later',
      [r({ earlier: 'PRJ:2017-000100PRJ', label: 'addition' }), r()],
      'review 1',
      /refile/
    ]
  ])('rejects %s', (_, json, index, rule) => {
    expect(() => parseRefiles(json)).toThrow(RefilesFormatError);
    expect(() => parseRefiles(json)).toThrow('pipeline/enrichment/refiles.json');
    expect(() => parseRefiles(json)).toThrow(index);
    expect(() => parseRefiles(json)).toThrow(rule);
  });

  it('allows additions that share an earlier', () => {
    expect(
      parseRefiles([
        r({ label: 'addition' }),
        r({ later: 'PRJ:2023-000103PRJ', label: 'addition' })
      ])
    ).toHaveLength(2);
  });

  it('allows a refile and an unrelated review that share an earlier', () => {
    expect(
      parseRefiles([r(), r({ later: 'PRJ:2023-000103PRJ', label: 'unrelated' })])
    ).toHaveLength(2);
  });
});
