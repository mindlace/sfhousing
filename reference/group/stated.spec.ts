import { describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, kase, linkClaim, permit } from './fixture';
import { stated } from './stated';
import { buildIndex } from './things';

const NO_LOTS = new Map<string, string>();
const run = (cs: Claim[]) => stated(buildIndex(cs, NO_LOTS));
const P = '201910073782';

describe('stated', () => {
  it('joins a record to the parent it names', () => {
    const rec = kase('2015-000453CUA');
    const prj = kase('2015-000453PRJ');
    const s = run([
      claim('datasf-planning-records', rec, 'filed'),
      claim('datasf-planning-projects', prj, 'filed'),
      linkClaim('datasf-planning-records', rec, prj, 'parent_id', { id: 'r#1' })
    ]);
    expect(s.joins).toEqual([
      { a: 'case:2015-000453CUA', b: 'case:2015-000453PRJ', kind: 'parent', claims: ['r#1'] }
    ]);
    expect(s.joined.find('case:2015-000453PRJ')).toBe('case:2015-000453CUA');
    expect(s.dangling).toEqual([]);
  });

  it('does not join a record to itself', () => {
    const rec = kase('2015-000453CUA');
    const s = run([
      claim('s', rec, 'filed'),
      linkClaim('s', rec, kase(' 2015-000453cua '), 'parent_id')
    ]);
    expect(s.joins).toEqual([]);
    expect(s.dangling).toEqual([]);
  });

  it('joins a permit to the one case that names it, through either source', () => {
    const s = run([
      claim('datasf-permits-newcon', permit(P), 'filed'),
      claim('datasf-planning-projects', kase('2015-000453PRJ'), 'filed'),
      claim('datasf-dev-pipeline', kase('2016-000001PRJ'), 'filed'),
      claim('datasf-permits-newcon', permit('201910073783'), 'filed'),
      linkClaim('datasf-planning-projects', kase('2015-000453PRJ'), permit(P), 'building_permits', {
        id: 'p#1'
      }),
      linkClaim('datasf-dev-pipeline', kase('2016-000001PRJ'), permit('201910073783'), 'bpa_no', {
        id: 'q#1'
      })
    ]);
    expect(s.joins).toEqual([
      { a: 'case:2015-000453PRJ', b: 'permit:201910073782', kind: 'permit', claims: ['p#1'] },
      { a: 'case:2016-000001PRJ', b: 'permit:201910073783', kind: 'permit', claims: ['q#1'] }
    ]);
    expect(s.contested.size).toBe(0);
  });

  it('keeps one join for a case that names a permit through both sources', () => {
    const k = kase('2015-000453PRJ');
    const s = run([
      claim('a', permit(P), 'filed'),
      claim('a', k, 'filed'),
      linkClaim('datasf-planning-projects', k, permit(P), 'building_permits', { id: 'p#1' }),
      linkClaim('datasf-dev-pipeline', k, permit(P), 'bpa_no', { id: 'q#1' })
    ]);
    expect(s.joins).toEqual([
      { a: 'case:2015-000453PRJ', b: 'permit:201910073782', kind: 'permit', claims: ['p#1', 'q#1'] }
    ]);
    expect(s.contested.size).toBe(0);
  });

  const contest = (): Claim[] => [
    claim('datasf-permits-newcon', permit(P), 'filed'),
    claim('datasf-planning-projects', kase('2015-000453PRJ'), 'filed'),
    claim('datasf-planning-projects', kase('2019-021884PRJ'), 'filed'),
    linkClaim('datasf-planning-projects', kase('2015-000453PRJ'), permit(P), 'building_permits'),
    linkClaim('datasf-planning-projects', kase('2019-021884PRJ'), permit(P), 'building_permits')
  ];

  it('does not join a permit two cases name; both are kept as contested', () => {
    const s = run(contest());
    expect(s.joins).toEqual([]);
    expect(s.contested.get('permit:201910073782')).toEqual([
      'case:2015-000453PRJ',
      'case:2019-021884PRJ'
    ]);
    expect(s.raw.find('case:2019-021884PRJ')).toBe(s.raw.find('case:2015-000453PRJ'));
    expect(s.joined.find('case:2019-021884PRJ')).not.toBe(s.joined.find('case:2015-000453PRJ'));
    expect(s.joined.find('permit:201910073782')).toBe('permit:201910073782');
  });

  it("contests a permit that a pipeline row's case and a Planning project both name", () => {
    const s = run([
      claim('datasf-permits-newcon', permit(P), 'filed'),
      claim('datasf-planning-projects', kase('2015-000453PRJ'), 'filed'),
      claim('datasf-dev-pipeline', kase('2015-000999PRJ'), 'filed'),
      linkClaim('datasf-planning-projects', kase('2015-000453PRJ'), permit(P), 'building_permits'),
      linkClaim('datasf-dev-pipeline', kase('2015-000999PRJ'), permit(P), 'bpa_no')
    ]);
    expect(s.joins).toEqual([]);
    expect(s.contested.get('permit:201910073782')).toEqual([
      'case:2015-000453PRJ',
      'case:2015-000999PRJ'
    ]);
  });

  it('compares permit numbers after trimming and upper-casing', () => {
    const s = run([
      claim('s', permit('9005216S'), 'filed'),
      claim('s', kase('2015-000453PRJ'), 'filed'),
      linkClaim('s', kase('2015-000453PRJ'), permit(' 9005216s '), 'building_permits')
    ]);
    expect(s.joins.map((j) => [j.a, j.b])).toEqual([['case:2015-000453PRJ', 'permit:9005216S']]);
    expect(s.dangling).toEqual([]);
  });

  it('keeps a link to a permit no claim is about, and a parent that is not held, as dangling', () => {
    const k = kase('2015-000453PRJ');
    const s = run([
      claim('s', k, 'filed'),
      linkClaim('s', k, permit('201412234418'), 'building_permits', { id: 'p#1' }),
      linkClaim('s', k, kase('1234_ENF'), 'parent_id', { id: 'r#1' })
    ]);
    expect(s.joins).toEqual([]);
    expect(s.dangling).toEqual([
      { from: 'case:2015-000453PRJ', to: 'case:1234_ENF', kind: 'parent', claim: 'r#1' },
      { from: 'case:2015-000453PRJ', to: 'permit:201412234418', kind: 'permit', claim: 'p#1' }
    ]);
    expect(s.raw.has('permit:201412234418')).toBe(false);
  });

  it('holds every thing in raw and joined', () => {
    const s = run(contest());
    const total = (u: typeof s.joined) =>
      [...u.groups().values()].reduce((n, g) => n + g.length, 0);
    expect(total(s.joined)).toBe(3);
    expect(total(s.raw)).toBe(3);
    expect([...s.raw.groups().values()]).toEqual([
      ['case:2015-000453PRJ', 'case:2019-021884PRJ', 'permit:201910073782']
    ]);
  });

  it('gives the same result whatever the order of the claims', () => {
    const cs = [
      ...contest(),
      claim('s', kase('2015-000453CUA'), 'filed'),
      linkClaim('s', kase('2015-000453CUA'), kase('2015-000453PRJ'), 'parent_id'),
      linkClaim('s', kase('2015-000453CUA'), kase('1234_ENF'), 'parent_id')
    ];
    const a = run(cs);
    const b = run([...cs].reverse());
    expect(b.joins).toEqual(a.joins);
    expect(b.dangling).toEqual(a.dangling);
    expect([...b.contested]).toEqual([...a.contested]);
    expect([...b.raw.groups()]).toEqual([...a.raw.groups()]);
    expect([...b.joined.groups()]).toEqual([...a.joined.groups()]);
  });
});
