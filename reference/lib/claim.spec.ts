import { describe, expect, it } from 'vitest';
import { citingClaims } from '../test/cited';
import {
  citedPermitNumbers,
  claimId,
  commit,
  committedId,
  evidenceSchema,
  figuresOf,
  lotOf,
  lotOfText,
  permitNumberOf,
  sourceClaim,
  subjectOfId,
  valuesOf,
  type Claim,
  type DerivedItem,
  type RowRef
} from './claim';

const row: RowRef = {
  source: 'datasf-permits-newcon',
  file: 'ab12cd34'.padEnd(64, '0'),
  row: 7,
  key: 'x'
};

const aSourceClaim: Claim = {
  id: committedId({ source: row.source, key: 'x', n: 0 }, 'filed_date'),
  origin: 'source',
  about: { type: 'permit', id: '201910073782' },
  event: 'filed',
  when: { day: '2019-10-07' },
  rawWhen: '2019-10-07T15:23:39.000',
  implausible: null,
  figures: {},
  values: {},
  link: null,
  row: { source: row.source, key: 'x', n: 0 },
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

  it('accepts the imagery way of measuring and the four new claim kinds', () => {
    for (const event of ['image-reading', 'site-check', 'site-document', 'history-imagery']) {
      const c = { ...aSourceClaim, event, measure: 'imagery' };
      expect(evidenceSchema.safeParse(c).success).toBe(true);
    }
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

  it('accepts a derived item of each history kind', () => {
    for (const event of [
      'history-event',
      'history-figure',
      'history-thing',
      'history-site',
      'history-project'
    ])
      expect(evidenceSchema.safeParse({ ...aDerivedItem, event }).success).toBe(true);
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
    const { tag, ...rest } = c;
    expect(tag).toBe('filed_date');
    expect(c.id).toBe(claimId(row, 'filed_date'));
    expect(c.row).toEqual(row);
    expect(commit([c])).toEqual([{ ...rest, id: aSourceClaim.id, row: aSourceClaim.row }]);
    expect(commit([c])).toEqual([aSourceClaim]);
    expect(evidenceSchema.safeParse(commit([c])[0]).success).toBe(true);
  });

  it('names a committed claim by source, row key and tag', () => {
    expect(committedId({ source: 's', key: '201910073782', n: 0 }, 'filed')).toBe(
      's#201910073782:filed'
    );
    expect(committedId({ source: 's', key: '201910073782', n: 1 }, 'filed')).toBe(
      's#201910073782~1:filed'
    );
    expect(committedId({ source: 's', key: null, n: 0 }, 'status')).toBe('s#-:status');
  });

  const at = (key: string | null, rowNo: number, tag: string, file = 'f', values = {}) =>
    sourceClaim({
      row: { source: 's', file, row: rowNo, key },
      tag,
      about: { type: 'permit', id: 'P' },
      event: 'filed',
      day: null,
      field: null,
      measure: 'permit-desk',
      values
    });

  it('counts the rows of one key in the order the source gives them', () => {
    const out = commit([
      at('K', 3, 'a'),
      at('K', 3, 'b'),
      at('K', 5, 'a'),
      at('K', 5, 'b'),
      at('J', 4, 'a'),
      at('J', 4, 'b')
    ]);
    const K0 = { source: 's', key: 'K', n: 0 };
    const K1 = { source: 's', key: 'K', n: 1 };
    const J0 = { source: 's', key: 'J', n: 0 };
    expect(out.map((c) => c.row)).toEqual([K0, K0, K1, K1, J0, J0]);
    expect(out.map((c) => c.id)).toEqual([
      's#K:a',
      's#K:b',
      's#K~1:a',
      's#K~1:b',
      's#J:a',
      's#J:b'
    ]);
    expect(out.every((c) => !('tag' in c) && !('file' in c.row))).toBe(true);
  });

  it('does not change an id when another row changes', () => {
    const rows = (v: string) => [
      at('A', 0, 'a', 'f', { x: '1' }),
      at('B', 1, 'a', 'f', { x: v }),
      at('C', 2, 'a', 'f', { x: '1' })
    ];
    expect(commit(rows('2')).map((c) => c.id)).toEqual(commit(rows('3')).map((c) => c.id));
  });

  it("keeps the first row's id when a second row of its key appears", () => {
    const first = commit([at('K', 0, 'a')]);
    const both = commit([at('K', 0, 'a'), at('K', 1, 'a')]);
    expect(both[0].id).toBe(first[0].id);
    expect(both[1].id).toBe('s#K~1:a');
  });

  it('refuses two claims of one row with one tag, naming the id', () => {
    expect(() => commit([at('K', 0, 'filed'), at('K', 0, 'filed')])).toThrow('s#K:filed');
  });

  it('accepts a project as a subject and a judgment as an event, and refuses a file hash in a row', () => {
    const c: Claim = {
      ...aSourceClaim,
      about: { type: 'project', id: 'p1' },
      event: 'judgment'
    };
    expect(evidenceSchema.safeParse(c).success).toBe(true);
    const withFile = { ...c, row: { ...c.row, file: 'ab' } };
    expect(evidenceSchema.safeParse(withFile).success).toBe(false);
    expect(evidenceSchema.safeParse({ ...c, row: { ...c.row, n: -1 } }).success).toBe(false);
  });

  it('reads a permit number from a token and nothing else', () => {
    expect(permitNumberOf(' 201412234418_100% ')).toBe('201412234418');
    expect(permitNumberOf('9005216s')).toBe('9005216S');
    expect(permitNumberOf('20000109571')).toBe('20000109571');
    for (const t of ['N/A', "x' or 1=1 --", '2015-000453PRJ', '12345', '']) {
      expect(permitNumberOf(t)).toBeNull();
    }
  });

  it('asks only for tokens that read as permit numbers; a token with a quote never reaches the query', () => {
    // A case is not a permit token and is not counted as refused; each token counts once.
    expect(citedPermitNumbers(citingClaims())).toEqual({
      ids: ['201910073782', '9005216S'],
      refused: 2
    });
    expect(citedPermitNumbers([])).toEqual({ ids: [], refused: 0 });
  });
});
