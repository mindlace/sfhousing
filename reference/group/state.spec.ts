import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Claim } from '../lib/claim';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import { groupRepo } from './group-repo';
import type { Questions } from './questions';
import { load } from './run';
import { hider, mapStrings, pairState, stateHash, type Hide } from './state';
import { stated } from './stated';
import { buildIndex } from './things';

const PRJ = 'datasf-planning-projects';
const REC = 'datasf-planning-records';
const NEW = 'datasf-permits-newcon';
const P = '201910073782';
const PK = `permit:${P}`;
const CK = 'case:2015-000453PRJ';
const Q: Questions = { version: 1, model: 'jev-1.14.0', supportsVersion: 3, questions: {} };
const NO_LOTS = new Map<string, string>();

const world = (cs: Claim[]) => {
  const index = buildIndex(cs, NO_LOTS);
  return { index, s: stated(index) };
};
const state = (cs: Claim[], a: string, b: string, hide?: Hide) => {
  const { index, s } = world(cs);
  return pairState(index, s, a, b, hide);
};
const site = (source: string, about: ReturnType<typeof kase>, id: string): Claim =>
  linkClaim(source, about, lot(id), 'blklot');
const base = (): Claim[] => [
  claim(NEW, permit(P), 'filed', {
    day: '2019-10-07',
    values: { description: 'Build 40 homes', buildingPermits: 'SECRET', parentId: 'SECRETPARENT' },
    figures: { proposedHomes: 40 }
  }),
  site(NEW, permit(P), '0001/001'),
  claim(PRJ, kase('2015-000453PRJ'), 'filed', {
    day: '2015-03-01',
    values: { description: 'Project for 40 homes', applicant: 'Jane Applicant' }
  }),
  site(PRJ, kase('2015-000453PRJ'), '0001/001'),
  linkClaim(PRJ, kase('2015-000453PRJ'), permit(P), 'building_permits')
];
const PIPE = 'datasf-dev-pipeline';
const APR = 'hcd-apr-table-a2';
/** The base claims, with the pair's own ids written in every kind of string the state shows. */
const leaky = (): Claim[] => [
  ...base(),
  // The permit side: a State note, an address form, a lot as written, a status, a fact, a day.
  claim(APR, permit(P), 'completed', {
    day: '2022-01-01',
    values: { notes: 'Case 2015-000453PRJ, BPA 2019 1007 3782' }
  }),
  claim(NEW, permit(P), 'status', {
    values: {
      address: 'per 2015-000453prj',
      status: '2019-1007-3782 issued',
      documentTitle: 'BPA#2019-1007-3782'
    }
  }),
  linkClaim(NEW, permit(P), lot('2019 1007 3782'), 'blklot'),
  claim(NEW, permit(P), 'inspection', {
    day: '2021-01-01',
    values: { kind: 'Inspected 2019-1007-3782', result: 'ok' }
  }),
  // The case side: a decision, a note and a fact naming the permit; a pipeline row whose bpaNo
  // names it, with a name and a status that write it.
  claim(PRJ, kase('2015-000453PRJ'), 'decided', {
    day: '2016-01-01',
    values: {
      decision: 'Approved for 2019-1007-3782',
      notes: 'Tower 201910073782',
      projectType: 'Per 201910073782',
      buildingPermits: 'BPA#2019-1007-3782'
    }
  }),
  claim(PIPE, kase('2015-000453PRJ'), 'status', {
    values: {
      bpaNo: '201910073782',
      status: 'Filed under bpa 2019 1007 3782',
      name: 'BPA 201910073782 Tower'
    }
  }),
  linkClaim(PIPE, kase('2015-000453PRJ'), permit(P), 'bpa_no'),
  // The lot written with the permit's number is on both sides: a shared site.
  linkClaim(PIPE, kase('2015-000453PRJ'), lot('2019 1007 3782'), 'blklot'),
  // A tied record that writes both ids in every field it has.
  claim(PRJ, kase('2015-000999PRJ'), 'filed', {
    day: '2015-04-01',
    values: {
      description: 'Same work as BPA#2019-1007-3782, per 2015-000453prj',
      notes: 'Lot of 2015 000453 PRJ tower',
      address: '1 Main St, case 2015-000453PRJ',
      status: 'open with BPA#2019-1007-3782',
      documentTitle: 'Permit 2019.1007.3782'
    }
  }),
  linkClaim(PRJ, kase('2015-000999PRJ'), lot('2015.000453PRJ/1'), 'blklot'),
  claim(PRJ, kase('2015-000999PRJ'), 'milestone', {
    day: '2016-02-01',
    values: { milestone: 'Plans for 201910073782' }
  }),
  linkClaim(PRJ, kase('2015-000999PRJ'), permit(P), 'building_permits')
];
/** Calls back with every string in v and its path of keys and indices. */
function walkStrings(v: unknown, f: (path: string[], text: string) => void, path: string[] = []) {
  if (typeof v === 'string') f(path, v);
  else if (Array.isArray(v)) v.forEach((x, i) => walkStrings(x, f, [...path, String(i)]));
  else if (v !== null && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) walkStrings(x, f, [...path, k]);
}

describe('stateHash', () => {
  it('gives the same pair the same hash, whichever side is named first', () => {
    const { index, s } = world(base());
    expect(stateHash(pairState(index, s, PK, CK), Q)).toBe(
      stateHash(pairState(index, s, CK, PK), Q)
    );
  });

  it('cannot run on a pair with a side not held', () => {
    expect(() => state(base(), PK, 'permit:202001010001')).toThrow(CannotRun);
  });

  it('gives another hash for a changed description, a new questions version or another model', () => {
    const h = stateHash(state(base(), PK, CK), Q);
    const changed = base();
    changed[0] = claim(NEW, permit(P), 'filed', {
      day: '2019-10-07',
      values: { description: 'Build 41 homes' },
      figures: { proposedHomes: 40 }
    });
    expect(stateHash(state(changed, PK, CK), Q)).not.toBe(h);
    expect(stateHash(state(base(), PK, CK), { ...Q, version: 2 })).not.toBe(h);
    expect(stateHash(state(base(), PK, CK), { ...Q, model: 'jev-1.15.0' })).not.toBe(h);
    expect(stateHash(state(base(), PK, CK), Q)).toBe(h);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives another hash for a new fact, a day of any kind or a new tied record', () => {
    const h = stateHash(state(base(), PK, CK), Q);
    const fact = [
      ...base(),
      claim(NEW, permit(P), 'status', { values: { constructionType: '5' } })
    ];
    expect(stateHash(state(fact, PK, CK), Q)).not.toBe(h);
    const day = [
      ...base(),
      claim(NEW, permit(P), 'inspection', {
        day: '2021-02-03',
        values: { kind: 'framing', result: 'passed' }
      })
    ];
    expect(stateHash(state(day, PK, CK), Q)).not.toBe(h);
    const tied = [
      ...base(),
      claim(PRJ, kase('2016-000001PRJ'), 'filed', { day: '2016-01-01' }),
      linkClaim(PRJ, kase('2016-000001PRJ'), permit(P), 'building_permits')
    ];
    expect(stateHash(state(tied, PK, CK), Q)).not.toBe(h);
  });

  it('does not change the hash for a value no allow-list reads', () => {
    const h = stateHash(state(base(), PK, CK), Q);
    const more = [
      ...base(),
      claim(PRJ, kase('2015-000453PRJ'), 'status', {
        values: { applicant: 'Another Applicant', owner: 'An Owner', note: 'x' }
      })
    ];
    expect(stateHash(state(more, PK, CK), Q)).toBe(h);
  });
});

describe('pairState', () => {
  it('puts the side with the earlier first day first, and says when it went by id', () => {
    const st = state(base(), CK, PK);
    expect(st.earlier.id).toBe('2015-000453PRJ');
    expect(st.ordered_by).toBe('first day');

    const oneHas = state(
      [claim(NEW, permit(P), 'issued', { day: '2020-01-01' }), ...base().slice(2)],
      PK,
      CK
    );
    expect(oneHas.earlier.id).toBe('2015-000453PRJ');
    expect(oneHas.ordered_by).toBe('first day');

    const tie = state(
      [
        claim(NEW, permit(P), 'filed', { day: '2015-03-01' }),
        claim(PRJ, kase('2015-000453PRJ'), 'created', { day: '2015-03-01' })
      ],
      PK,
      CK
    );
    expect(tie.ordered_by).toBe('id');
    expect(tie.earlier.id).toBe('2015-000453PRJ');

    const neither = state(
      [claim(NEW, permit(P), 'issued'), claim(PRJ, kase('X-1PRJ'), 'issued')],
      PK,
      'case:X-1PRJ'
    );
    expect(neither.ordered_by).toBe('id');
    expect(neither.earlier.id).toBe('X-1PRJ');
  });

  it('lists the shared sites, sorted, possibly none', () => {
    expect(state(base(), PK, CK).shared_sites).toEqual(['0001/001']);
    const apart = [
      claim(NEW, permit(P), 'filed'),
      site(NEW, permit(P), 'A'),
      claim(PRJ, kase('2015-000453PRJ'), 'filed'),
      site(PRJ, kase('2015-000453PRJ'), 'B')
    ];
    expect(state(apart, PK, CK).shared_sites).toEqual([]);
  });

  it('shows what a source ties to each side, and not the other side', () => {
    const c1 = kase('2015-000001PRJ');
    const c2 = kase('2015-000002PRJ');
    const cs = [
      claim(NEW, permit(P), 'filed', { day: '2019-01-01' }),
      claim(PRJ, c1, 'filed', { day: '2015-01-01' }),
      claim(PRJ, c2, 'filed', { day: '2016-01-01', values: { description: 'The other case' } }),
      linkClaim(PRJ, c1, permit(P), 'building_permits'),
      linkClaim(PRJ, c2, permit(P), 'building_permits')
    ];
    const st = state(cs, PK, 'case:2015-000001PRJ');
    expect(st.later.id).toBe(P);
    expect(st.later.with.map((w) => [w.id, w.tie])).toEqual([['2015-000002PRJ', 'named-by']]);
    expect(st.later.with[0].descriptions.map((d) => d.text)).toEqual(['The other case']);
    expect(st.earlier.with).toEqual([]);
    const flip = state(cs, 'case:2015-000002PRJ', 'case:2015-000001PRJ');
    expect(flip.later.with.map((w) => [w.id, w.tie])).toEqual([[P, 'names']]);
  });

  it('says how a parent and its child are tied', () => {
    const cs = [
      claim(PRJ, kase('A-1PRJ'), 'filed', { day: '2015-01-01' }),
      claim(REC, kase('A-1CUA'), 'filed', { day: '2015-02-01' }),
      claim(REC, kase('B-1CUA'), 'filed', { day: '2015-03-01' }),
      linkClaim(REC, kase('A-1CUA'), kase('A-1PRJ'), 'parent_id'),
      linkClaim(REC, kase('A-1CUA'), kase('B-1CUA'), 'parent_id')
    ];
    const st = state(cs, 'case:A-1CUA', 'case:A-1PRJ');
    expect(st.later.id).toBe('A-1CUA');
    expect(st.later.with.map((w) => [w.id, w.tie])).toEqual([['B-1CUA', 'parent']]);
    const other = state(cs, 'case:B-1CUA', 'case:A-1PRJ');
    const b = other.earlier.id === 'B-1CUA' ? other.earlier : other.later;
    expect(b.with.map((w) => [w.id, w.tie])).toEqual([['A-1CUA', 'child']]);
  });

  it('shows each side whole: nothing cut, every tied record, no count of the rest', () => {
    const long = 'x'.repeat(900);
    const cs: Claim[] = [
      claim(PRJ, kase('2015-000001PRJ'), 'filed', { values: { description: long } }),
      claim(PRJ, kase('2015-000002PRJ'), 'filed')
    ];
    for (let i = 0; i < 15; i++) {
      const n = `2019100700${String(i).padStart(2, '0')}`;
      cs.push(
        claim(NEW, permit(n), 'filed', {
          values: { description: long },
          figures: { proposedHomes: i + 1 },
          day: '2020-01-01'
        }),
        ...['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'].map((l) => site(NEW, permit(n), l)),
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((m) =>
          claim(NEW, permit(n), 'status', {
            day: `2021-0${m}-01`,
            values: { status: `step ${m}` }
          })
        ),
        linkClaim(PRJ, kase('2015-000001PRJ'), permit(n), 'building_permits')
      );
    }
    const st = state(cs, 'case:2015-000001PRJ', 'case:2015-000002PRJ');
    const side = st.earlier.id === '2015-000001PRJ' ? st.earlier : st.later;
    expect(side.with).toHaveLength(15);
    expect(st.earlier).not.toHaveProperty('more');
    expect(st.later).not.toHaveProperty('more');
    expect(side.descriptions).toEqual([{ text: long, field: 'description', sources: [PRJ] }]);
    // Ordered by homes, most first; each tied record whole.
    expect(side.with[0].id).toBe('201910070014');
    expect(side.with[0].figures).toEqual([{ source: NEW, amounts: { proposedHomes: 15 } }]);
    for (const w of side.with) {
      expect(w.descriptions[0].text).toHaveLength(900);
      expect(w.sites).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8']);
      expect(w.days).toHaveLength(9);
      expect(w.statuses).toHaveLength(8);
    }
  });

  it('shows a tied record as a side is shown, less its own ties', () => {
    const c1 = kase('2015-000001PRJ');
    const t = '201910070001';
    const cs = [
      claim(PRJ, c1, 'filed', { day: '2015-01-01' }),
      claim(PRJ, kase('2015-000002PRJ'), 'filed', { day: '2015-02-01' }),
      claim(NEW, permit(t), 'filed', {
        day: '2019-10-07',
        values: {
          description: 'Erect a 5-story building',
          streetNumber: '10',
          streetName: 'Main',
          streetSuffix: 'St',
          permitType: '2',
          status: 'issued'
        },
        figures: { proposedHomes: 9 }
      }),
      linkClaim(NEW, permit(t), lot('0001/002'), 'blklot'),
      linkClaim(PRJ, c1, permit(t), 'building_permits'),
      // The tied permit's own tie to a third record is not shown.
      claim(PRJ, kase('2016-000009PRJ'), 'filed'),
      linkClaim(PRJ, kase('2016-000009PRJ'), permit(t), 'building_permits')
    ];
    const st = state(cs, 'case:2015-000001PRJ', 'case:2015-000002PRJ');
    expect(st.earlier.id).toBe('2015-000001PRJ');
    expect(st.earlier.with).toHaveLength(1);
    const w = st.earlier.with[0];
    expect(w).toEqual({
      id: t,
      kind: 'new-building permit',
      record_type: null,
      sources: [NEW],
      descriptions: [{ text: 'Erect a 5-story building', field: 'description', sources: [NEW] }],
      addresses: ['10 Main St'],
      lots: ['0001/002'],
      sites: ['0001/002'],
      figures: [{ source: NEW, amounts: { proposedHomes: 9 } }],
      facts: [{ name: 'permitType', value: '2', sources: [NEW] }],
      days: [{ event: 'filed', day: '2019-10-07', source: NEW }],
      statuses: [`${NEW}: issued`],
      tie: 'names'
    });
    expect(w).not.toHaveProperty('with');
    expect(Object.keys(st.earlier).sort()).toEqual(
      [...Object.keys(w).filter((k) => k !== 'tie'), 'with'].sort()
    );
  });

  it('says when a source states that the two go together, and when none does', () => {
    const c2 = kase('2016-000002PRJ');
    const cs = [
      ...base(),
      claim(PRJ, c2, 'filed', { day: '2016-01-01' }),
      linkClaim(PRJ, c2, permit(P), 'building_permits'),
      // A second row of the same statement is one tie.
      linkClaim(PRJ, kase('2015-000453PRJ'), permit(P), 'building_permits'),
      claim(PRJ, kase('2015-000777PRJ'), 'filed', { day: '2015-05-01' }),
      site(PRJ, kase('2015-000777PRJ'), '0001/001')
    ];
    const st = state(cs, PK, CK);
    expect(st.stated_tie).toEqual({
      stated: true,
      ties: [
        {
          record: '2015-000453PRJ',
          names: '201910073782',
          field: 'building_permits',
          source: 'datasf-planning-projects'
        }
      ]
    });
    // The statement to a third record is a tie in `with`, never in `stated_tie`.
    const permitSide = st.earlier.id === P ? st.earlier : st.later;
    expect(permitSide.with.map((w) => [w.id, w.tie])).toEqual([['2016-000002PRJ', 'named-by']]);
    const other = state(cs, CK, 'case:2015-000777PRJ');
    expect(other.shared_sites).toEqual(['0001/001']);
    expect(other.stated_tie).toEqual({ stated: false, ties: [] });
  });

  it('orders tied records: Planning projects first, then by homes, then key', () => {
    const c1 = kase('2015-000001PRJ');
    const cs = [
      claim(PRJ, c1, 'filed'),
      claim(PRJ, kase('2015-000002PRJ'), 'filed'),
      claim(NEW, permit('201910070001'), 'filed', { figures: { proposedHomes: 90 } }),
      claim(NEW, permit('201910070002'), 'filed'),
      claim(PRJ, kase('2014-000009PRJ'), 'filed'),
      linkClaim(PRJ, c1, permit('201910070001'), 'building_permits'),
      linkClaim(PRJ, c1, permit('201910070002'), 'building_permits'),
      linkClaim(PRJ, c1, kase('2014-000009PRJ'), 'parent_id')
    ];
    const st = state(cs, 'case:2015-000001PRJ', 'case:2015-000002PRJ');
    const side = st.earlier.id === '2015-000001PRJ' ? st.earlier : st.later;
    expect(side.with.map((w) => w.id)).toEqual(['2014-000009PRJ', '201910070001', '201910070002']);
    expect(side.with.map((w) => w.figures)).toEqual([
      [],
      [{ source: NEW, amounts: { proposedHomes: 90 } }],
      []
    ]);
  });

  it("does not hold the statement under test in a calibration pair's state", () => {
    const cs = [
      claim(NEW, permit(P), 'filed', {
        day: '2019-10-07',
        values: { description: `Permit ${P} for case 2015-000453PRJ` }
      }),
      claim(PRJ, kase('2015-000453PRJ'), 'filed', {
        day: '2015-03-01',
        values: { description: `Building under ${P} (2015-000453prj)` }
      }),
      claim(PRJ, kase('2015-000999PRJ'), 'filed', { day: '2015-04-01' }),
      linkClaim(PRJ, kase('2015-000453PRJ'), permit(P), 'building_permits'),
      linkClaim(PRJ, kase('2015-000999PRJ'), permit(P), 'building_permits')
    ];
    const st = state(cs, PK, CK, { permit: PK, cases: [CK] });
    const permitSide = st.earlier.id === P ? st.earlier : st.later;
    const projSide = permitSide === st.earlier ? st.later : st.earlier;
    expect(permitSide.with.map((w) => w.id)).toEqual(['2015-000999PRJ']);
    expect(JSON.stringify(permitSide)).not.toContain('2015-000453');
    expect(JSON.stringify(projSide)).not.toContain(P);
    expect(projSide.with).toEqual([]);
    expect(permitSide.descriptions[0].text).toBe('Permit [permit] for case [case]');
    expect(projSide.descriptions[0].text).toBe('Building under [permit] ([case])');
  });

  it('drops the hidden statement from the permit side and keeps its other ties', () => {
    const cs = [
      claim(NEW, permit(P), 'filed', { day: '2019-10-07' }),
      claim(PRJ, kase('2015-000453PRJ'), 'filed', {
        day: '2015-03-01',
        values: { description: `Project of permit ${P}` }
      }),
      claim(REC, kase('2015-000453CUA'), 'filed', { day: '2015-04-01' }),
      linkClaim(REC, kase('2015-000453CUA'), kase('2015-000453PRJ'), 'parent_id'),
      linkClaim(REC, kase('2015-000453CUA'), permit(P), 'building_permits')
    ];
    const cua = 'case:2015-000453CUA';
    const hidden = state(cs, PK, CK, { permit: PK, cases: [CK, cua] });
    expect(hidden.later.id).toBe(P);
    expect(hidden.later.with).toEqual([]);
    // The child case stays tied to the project; as one of the hidden cases its id is masked.
    expect(hidden.earlier.with.map((w) => [w.id, w.tie])).toEqual([['[case]', 'child']]);
    expect(hidden.earlier.descriptions[0].text).toBe('Project of permit [permit]');
    const open = state(cs, PK, CK);
    expect(open.later.with.map((w) => [w.id, w.tie])).toEqual([['2015-000453CUA', 'named-by']]);
  });

  it("shows a hidden pair's ids nowhere but in each side's own id, in any case or spelling", () => {
    const st = state(leaky(), PK, CK, { permit: PK, cases: [CK] });
    const hidden = ['201910073782', '2015000453prj'];
    const found: string[] = [];
    let strings = 0;
    walkStrings(st, (path, text) => {
      strings++;
      if (path.length === 2 && path[1] === 'id') return;
      const n = text.toLowerCase().replace(/[^a-z0-9]/g, '');
      for (const h of hidden) if (n.includes(h)) found.push(`${path.join('.')}: ${text}`);
    });
    expect(found).toEqual([]);
    expect(st.stated_tie).toEqual({ stated: false, ties: [] });
    // The leaky strings reached the state, masked: every kind of field was scrubbed, not dropped.
    const permitSide = st.earlier.id === P ? st.earlier : st.later;
    const caseSide = permitSide === st.earlier ? st.later : st.earlier;
    expect(caseSide.id).toBe('2015-000453PRJ');
    expect(permitSide.id).toBe(P);
    const tied = permitSide.with.find((w) => w.id === '2015-000999PRJ')!;
    expect(tied.descriptions.map((d) => d.text)).toEqual([
      'Same work as BPA#[permit], per [case]',
      'Lot of [case] tower'
    ]);
    expect(tied.addresses).toEqual(['1 Main St, case [case]']);
    expect(tied.lots).toEqual(['[case]/1']);
    expect(tied.statuses).toEqual([`${PRJ}: open with BPA#[permit]`]);
    expect(tied.facts).toEqual([
      { name: 'documentTitle', value: 'Permit [permit]', sources: [PRJ] }
    ]);
    expect(tied.days.map((d) => d.detail ?? null)).toEqual([null, 'Plans for [permit]']);
    expect(permitSide.descriptions.map((d) => d.text)).toEqual([
      'Build 40 homes',
      'Case [case], BPA [permit]'
    ]);
    expect(permitSide.addresses).toEqual(['per [case]']);
    expect(permitSide.lots).toEqual(['0001/001', '[permit]']);
    expect(permitSide.sites).toEqual(['0001/001', '[permit]']);
    expect(permitSide.statuses).toEqual([`${NEW}: [permit] issued`]);
    expect(permitSide.facts).toEqual([
      { name: 'documentTitle', value: 'BPA#[permit]', sources: [NEW] }
    ]);
    expect(permitSide.days.map((d) => d.detail ?? null)).toContain('Inspected [permit]: ok');
    expect(permitSide.with.map((w) => w.id)).toEqual(['2015-000999PRJ']);
    expect(caseSide.with).toEqual([]);
    expect(caseSide.descriptions.map((d) => d.text)).toEqual([
      'Project for 40 homes',
      'Tower [permit]'
    ]);
    expect(caseSide.addresses).toContain('BPA [permit] Tower');
    expect(caseSide.statuses).toContain(`${PRJ}: decided Approved for [permit]`);
    expect(caseSide.statuses).toContain(`${PIPE}: Filed under bpa [permit]`);
    expect(caseSide.facts).toEqual([
      { name: 'projectType', value: 'Per [permit]', sources: [PRJ] }
    ]);
    expect(st.shared_sites).toEqual(['0001/001', '[permit]']);
    expect(strings).toBeGreaterThan(40);

    // Without the hide, the same claims show the ids and the statement.
    const open = JSON.stringify(state(leaky(), PK, CK))
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    expect(open).toContain('2015000453prj');
    expect(state(leaky(), PK, CK).stated_tie.stated).toBe(true);
  });

  it('masks a hidden id written with a letter before it or with separators, and leaves a longer number alone', () => {
    const scrub = hider({ permit: 'permit:201910073782', cases: ['case:2006.1213'] });
    expect(scrub('BPA201910073782 and 2019-1007-3782')).toBe('BPA[permit] and [permit]');
    expect(scrub('case 2006.1213; permit 200612134567')).toBe('case [case]; permit 200612134567');
    expect(scrub('2019 / 1007 . 3782, 20061213, 2006-12-13')).toBe('[permit], [case], [case]');
    // More than three separators between two characters is not a spelling of the id.
    expect(scrub('2019    1007 3782')).toBe('2019    1007 3782');
    expect(scrub('12019100737825 and 0201910073782')).toBe('12019100737825 and 0201910073782');
    const named = hider({ permit: 'permit:201910073782', cases: ['case:2015-000453PRJ'] });
    expect(named('per 2015 000453 prj; 2015-000453PRJX; X2015-000453PRJ')).toBe(
      'per [case]; 2015-000453PRJX; X[case]'
    );
    expect(hider(undefined)('2019-1007-3782')).toBe('2019-1007-3782');
  });

  it('maps every string of a value but the kept paths, and leaves the keys alone', () => {
    const v = {
      id: 'a1',
      list: ['a2', { id: 'a3', n: 4, ok: true, none: null }],
      a4: { id: 'a5' }
    };
    const out = mapStrings(
      v,
      (s) => s.toUpperCase(),
      (p) => p.length === 3 && p[2] === 'id'
    );
    expect(out).toEqual({
      id: 'A1',
      list: ['A2', { id: 'a3', n: 4, ok: true, none: null }],
      a4: { id: 'A5' }
    });
    expect(v.list[0]).toBe('a2');
  });

  it('sends ids as text and no row key, claim id or building_permits text but the stated field', () => {
    const cs = base();
    const st = state(cs, PK, CK);
    const text = JSON.stringify(st);
    for (const side of [st.earlier, st.later]) expect(typeof side.id).toBe('string');
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('Applicant');
    // The field a statement was read from is named in `stated_tie`, and nowhere else.
    expect(st.stated_tie.ties.map((t) => t.field)).toEqual(['building_permits']);
    expect(JSON.stringify({ ...st, stated_tie: null })).not.toContain('building_permits');
    expect(text).not.toContain('buildingPermits');
    expect(text).not.toContain('parentId');
    expect(text).not.toContain('firstClaim');
    expect(text).not.toContain('permit:');
    expect(text).not.toContain('case:');
    for (const c of cs) {
      expect(text).not.toContain(c.id);
      expect(text).not.toContain(c.row.key);
    }
  });
});

describe('the pairs of the grouping', () => {
  it('asks the same of a permit whose use another source gives, and proposes no new one', () => {
    // Not linked to one another: the shared lot alone proposes them.
    const held = base().filter((c) => c.field !== 'building_permits');
    const newer = permit('202001010001');
    const space = [
      claim('datasf-permits-use', permit(P), 'status', {
        field: 'proposed_use',
        figures: { existingStories: 2 },
        values: { proposedUse: 'apartments', description: 'Erect 9 stories, 40 dwellings' }
      }),
      claim('datasf-permits-use', newer, 'status', {
        figures: { existingHomes: 2, proposedHomes: 2 },
        values: { permitType: '3', description: 'Vertical addition' }
      }),
      site('datasf-permits-use', newer, '0001/001'),
      claim('datasf-planning-floor-area', kase('2015-000453PRJ'), 'status', {
        figures: { 'floorArea.office.after': 5000 }
      }),
      linkClaim('hand-office-allocations', kase('2015-000453PRJ'), newer, 'building_permits')
    ];
    const root = mkdtempSync(join(tmpdir(), 'state-'));
    try {
      const pairsOf = (name: string, claims: Claim[]) => {
        const dir = join(root, name);
        const { input } = load(dir, groupRepo(dir, claims));
        return {
          things: [...input.index.things.keys()],
          pairs: input.pairs.map((p) => [p.a, p.b, input.hashOf(p)])
        };
      };
      const before = pairsOf('before', held);
      expect(before.pairs.map(([a, b]) => [a, b].sort())).toEqual([[CK, PK]]);
      expect(pairsOf('after', [...held, ...space])).toEqual(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
