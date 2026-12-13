import { describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Claim } from '../lib/claim';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import type { Questions } from './questions';
import { pairState, stateHash, type Hide } from './state';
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

  it('does not change the hash when a claim the state does not show changes', () => {
    const h = stateHash(state(base(), PK, CK), Q);
    const more = [
      ...base(),
      claim(NEW, permit(P), 'inspection', { day: '2020-01-02', values: { note: 'x' } })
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
    expect(st.later.with[0].description).toBe('The other case');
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

  it('shows the lots a tied record stands on, the first 6 sorted', () => {
    const c1 = kase('2015-000001PRJ');
    const c2 = kase('2015-000002PRJ');
    const cs = [
      claim(NEW, permit(P), 'filed'),
      site(NEW, permit(P), 'Z1'),
      claim(PRJ, c1, 'filed'),
      site(PRJ, c1, 'Z1'),
      linkClaim(PRJ, c1, permit(P), 'building_permits'),
      claim(PRJ, c2, 'filed'),
      ...['L9', 'L8', 'L7', 'L6', 'L5', 'L4', 'L3', 'L2'].map((l) => site(PRJ, c2, l)),
      linkClaim(PRJ, c2, permit(P), 'building_permits')
    ];
    const st = state(cs, PK, 'case:2015-000001PRJ');
    const p = st.earlier.id === P ? st.earlier : st.later;
    expect(p.sites).toEqual(['Z1']);
    expect(p.with).toHaveLength(1);
    expect(p.with[0].sites).toEqual(['L2', 'L3', 'L4', 'L5', 'L6', 'L7']);
    expect(p.with[0].sites).not.toContain('Z1');
  });

  it('bounds the state: descriptions cut, at most 12 companions, the count of the rest stated', () => {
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
        linkClaim(PRJ, kase('2015-000001PRJ'), permit(n), 'building_permits')
      );
    }
    const st = state(cs, 'case:2015-000001PRJ', 'case:2015-000002PRJ');
    const side = st.earlier.id === '2015-000001PRJ' ? st.earlier : st.later;
    expect(side.with).toHaveLength(12);
    expect(side.more).toBe(3);
    expect(side.with[0].homes).toBe(15);
    expect(side.with[0].description).toHaveLength(300);
    expect(side.descriptions[0]).toHaveLength(600);
    expect(side.with[0].days.length).toBeLessThanOrEqual(6);
  });

  it('orders companions: Planning projects first, then by homes, then key; no homes is null', () => {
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
    expect(side.with.map((w) => w.homes)).toEqual([null, 90, null]);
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
    expect(permitSide.descriptions[0]).toBe('Permit [permit] for case [case]');
    expect(projSide.descriptions[0]).toBe('Building under [permit] ([case])');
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
    expect(hidden.earlier.with.map((w) => [w.id, w.tie])).toEqual([['2015-000453CUA', 'child']]);
    expect(hidden.earlier.descriptions[0]).toBe('Project of permit [permit]');
    const open = state(cs, PK, CK);
    expect(open.later.with.map((w) => [w.id, w.tie])).toEqual([['2015-000453CUA', 'named-by']]);
  });

  it('leaves no fragment of a hidden number where a cut would fall', () => {
    const lead = 'y'.repeat(296);
    const cs = [
      claim(NEW, permit(P), 'filed', { day: '2019-10-07' }),
      claim(PRJ, kase('2015-000453PRJ'), 'filed', { day: '2015-03-01' }),
      claim(PRJ, kase('2015-000777PRJ'), 'filed', {
        day: '2016-01-01',
        values: { description: `${lead}${P} tail` }
      }),
      linkClaim(PRJ, kase('2015-000453PRJ'), kase('2015-000777PRJ'), 'parent_id')
    ];
    const st = state(cs, CK, PK, { permit: PK, cases: [CK] });
    const brief = st.earlier.with[0];
    expect(brief.id).toBe('2015-000777PRJ');
    expect(brief.description!.length).toBeLessThanOrEqual(300);
    const text = JSON.stringify(st.earlier);
    expect(text).not.toContain(P.slice(0, 4));
    expect(text).not.toContain(P.slice(-4));
    expect(brief.description).toBe(`${lead}[permit] tail`.slice(0, 300));
  });

  it('masks the start of a hidden number that a 600-character description ends in', () => {
    const cs = [
      claim(NEW, permit(P), 'filed', { day: '2019-10-07' }),
      claim(PRJ, kase('2015-000453PRJ'), 'filed', {
        day: '2015-03-01',
        values: { description: `${'y'.repeat(596)}${P}` }
      })
    ];
    const st = state(cs, PK, CK, { permit: PK, cases: [CK] });
    const side = st.earlier.id === '2015-000453PRJ' ? st.earlier : st.later;
    expect(JSON.stringify(side.descriptions)).not.toContain(P.slice(0, 4));
    expect(side.descriptions[0].endsWith('y[permit]')).toBe(true);
  });

  it('sends ids as text and no row key, claim id or building_permits text', () => {
    const cs = base();
    const st = state(cs, PK, CK);
    const text = JSON.stringify(st);
    for (const side of [st.earlier, st.later]) expect(typeof side.id).toBe('string');
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('Applicant');
    expect(text).not.toContain('building_permits');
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
