import { describe, expect, it } from 'vitest';
import {
  claimId,
  evidenceSchema,
  figuresOf,
  lotOf,
  lotOfText,
  sourceClaim,
  subjectOfId,
  valuesOf,
  type DerivedItem,
  type RowRef,
  type SourceClaim
} from './claim';

const row: RowRef = {
  source: 'datasf-permits-newcon',
  file: 'ab12cd34'.padEnd(64, '0'),
  row: 7,
  key: 'x'
};

const aSourceClaim: SourceClaim = {
  id: claimId(row, 'filed_date'),
  origin: 'source',
  about: { type: 'permit', id: '201910073782' },
  event: 'filed',
  when: { day: '2019-10-07' },
  rawWhen: '2019-10-07T15:23:39.000',
  implausible: null,
  figures: {},
  values: {},
  link: null,
  row,
  field: 'filed_date',
  measure: 'permit-desk'
};

const aDerivedItem: DerivedItem = {
  id: 'derived#1',
  origin: 'derived',
  about: { type: 'case', id: '2015-000453PRJ' },
  event: 'link',
  when: null,
  rawWhen: null,
  implausible: null,
  figures: {},
  values: {},
  link: { type: 'permit', id: '201910073782' },
  rule: { id: 'group/permit-case', version: 1 },
  from: [aSourceClaim.id]
};

describe('claim form', () => {
  it('names a claim by source, file, row and tag', () => {
    expect(claimId(row, 'filed_date')).toBe('datasf-permits-newcon#ab12cd34:7:filed_date');
  });

  it('accepts a source claim and a derived item naming its rule and inputs', () => {
    expect(evidenceSchema.safeParse(aSourceClaim).success).toBe(true);
    expect(evidenceSchema.safeParse(aDerivedItem).success).toBe(true);
    expect(evidenceSchema.safeParse({ ...aSourceClaim, when: { year: 1925 } }).success).toBe(true);
  });

  it('rejects a derived item with no inputs, a source claim with no row, a bad day', () => {
    expect(evidenceSchema.safeParse({ ...aDerivedItem, from: [] }).success).toBe(false);
    expect(evidenceSchema.safeParse({ ...aSourceClaim, row: undefined }).success).toBe(false);
    expect(evidenceSchema.safeParse({ ...aSourceClaim, when: { day: '2023-2-1' } }).success).toBe(
      false
    );
  });

  it('keeps the two origins apart and refuses extra keys', () => {
    expect(evidenceSchema.safeParse({ ...aSourceClaim, rule: aDerivedItem.rule }).success).toBe(
      false
    );
    expect(evidenceSchema.safeParse({ ...aDerivedItem, measure: 'reviewer' }).success).toBe(false);
    expect(evidenceSchema.safeParse({ ...aSourceClaim, extra: 1 }).success).toBe(false);
    expect(evidenceSchema.safeParse({ ...aSourceClaim, when: { year: 1925.5 } }).success).toBe(
      false
    );
  });

  it('needs a link for a link event', () => {
    expect(evidenceSchema.safeParse({ ...aDerivedItem, link: null }).success).toBe(false);
    expect(evidenceSchema.safeParse({ ...aSourceClaim, event: 'link', link: null }).success).toBe(
      false
    );
  });

  it('reads ids without changing them', () => {
    expect(subjectOfId('201910073782')).toEqual({ type: 'permit', id: '201910073782' });
    expect(subjectOfId('201412234418_100%')).toEqual({ type: 'permit', id: '201412234418' });
    expect(subjectOfId('2015-000453PRJ')).toEqual({ type: 'case', id: '2015-000453PRJ' });
    expect(subjectOfId('2004.0055E')).toEqual({ type: 'case', id: '2004.0055E' });
    expect(subjectOfId(' 201910073782 ')).toEqual({ type: 'permit', id: '201910073782' });
    expect(subjectOfId('Academe 198')).toBeNull();
    expect(subjectOfId('')).toBeNull();
  });

  it("reads the permit desk's older forms as permits, anchored whole", () => {
    for (const id of ['8706635', '9005216S', '20000109571']) {
      expect(subjectOfId(id)).toEqual({ type: 'permit', id });
    }
    for (const id of ['600Minnesota', 'Academe 198', 'Manzanita_Sq', '1801Wedemeyer']) {
      expect(subjectOfId(id)).toBeNull();
    }
    for (const id of ['870663', '87066351', '9005216SS', '9005216s', '2000010957']) {
      expect(subjectOfId(id)).toBeNull();
    }
  });

  it('reads lots as written', () => {
    expect(lotOf(' 8719B', '002 ')).toEqual({ type: 'lot', id: '8719B002' });
    expect(lotOf('8719B', '')).toBeNull();
    expect(lotOfText(' 8719B002 ')).toEqual({ type: 'lot', id: '8719B002' });
    expect(lotOfText('')).toBeNull();
  });

  it('keeps only numbers as figures', () => {
    expect(
      figuresOf(
        { proposed_units: '283.0', stories: 'x' },
        { proposedHomes: 'proposed_units', stories: 'stories', existingHomes: 'existing_units' }
      )
    ).toEqual({ proposedHomes: 283 });
  });

  it('keeps only non-empty values, trimmed', () => {
    expect(
      valuesOf({ use: ' apartments ', status: '  ' }, { use: 'use', status: 'status', x: 'y' })
    ).toEqual({ use: 'apartments' });
  });

  it('builds a source claim from an input', () => {
    const c = sourceClaim({
      row,
      tag: 'filed_date',
      about: aSourceClaim.about,
      event: 'filed',
      day: { when: { day: '2019-10-07' }, rawWhen: '2019-10-07T15:23:39.000', implausible: null },
      field: 'filed_date',
      measure: 'permit-desk'
    });
    expect(c).toEqual(aSourceClaim);
    expect(evidenceSchema.safeParse(c).success).toBe(true);
  });
});
