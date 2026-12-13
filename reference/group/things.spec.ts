import { describe, expect, it } from 'vitest';
import type { Claim, Subject } from '../lib/claim';
import { building, claim, kase, linkClaim, lot, permit } from './fixture';
import { addsHomes, buildIndex, homesOf, thingKey, type Thing } from './things';

const NO_LOTS = new Map<string, string>();
const one = (claims: Claim[], lots = NO_LOTS): Thing => {
  const t = [...buildIndex(claims, lots).things.values()];
  expect(t).toHaveLength(1);
  return t[0];
};
const P = '201910073782';

describe('thingKey', () => {
  it('writes each type its own way', () => {
    expect(thingKey(permit(' 201910073782 '))).toBe('permit:201910073782');
    expect(thingKey(permit(' 9005216s '))).toBe('permit:9005216S');
    expect(thingKey(permit(' odd id '))).toBe('permit:ODD ID');
    expect(thingKey(kase(' 2015-000453prj '))).toBe('case:2015-000453PRJ');
    expect(thingKey(building(' Academe 198 '))).toBe('building:Academe 198');
  });
});

describe('buildIndex', () => {
  it('makes one thing of one id from several sources', () => {
    const idx = buildIndex(
      [
        claim('datasf-permits-newcon', permit(' 201910073782 '), 'filed', {
          day: '2019-10-07',
          id: 'n#1'
        }),
        claim('datasf-housing-production', permit(P), 'completed', {
          day: '2021-01-02',
          id: 'h#1'
        })
      ],
      NO_LOTS
    );
    expect([...idx.things.keys()]).toEqual(['permit:201910073782']);
    const t = idx.things.get('permit:201910073782')!;
    expect(t.key).toBe('permit:201910073782');
    expect(t.subject).toEqual({ type: 'permit', id: '201910073782' });
    expect(t.sources).toEqual(['datasf-housing-production', 'datasf-permits-newcon']);
    expect(t.firstClaim).toBe('h#1');
  });

  it('reads the kind from the sources and the permit type', () => {
    const k = (source: string, about: Subject, v?: Record<string, string>) =>
      one([claim(source, about, 'status', { values: v })]).kind;
    expect(k('datasf-permits-newcon', permit(P))).toBe('new-building permit');
    expect(k('x', permit(P), { permitType: '2' })).toBe('new-building permit');
    expect(k('datasf-permits-named', permit(P))).toBe('alteration permit');
    expect(k('x', permit(P), { permitType: '8' })).toBe('alteration permit');
    expect(k('x', permit(P), { permitType: '4' })).toBe('permit');
    expect(k('datasf-planning-projects', kase('2015-000453PRJ'))).toBe('Planning project');
    expect(k('datasf-planning-records', kase('2015-000453CUA'))).toBe('Planning record');
    expect(k('datasf-dev-pipeline', kase('2015-000453PRJ'))).toBe('Planning case');
    expect(k('datasf-housing-production', building('Academe 198'))).toBe('named building');
    const rec = one([
      claim('datasf-planning-records', kase('2015-000453CUA'), 'status', {
        values: { recordType: 'CUA' }
      })
    ]);
    expect(rec.recordType).toBe('CUA');
    const prj = one([claim('datasf-planning-projects', kase('2015-000453PRJ'), 'status')]);
    expect(prj.recordType).toBe(null);
  });

  it('maps lots to sites and leaves an unmapped lot as itself', () => {
    const p = permit(P);
    const idx = buildIndex(
      [
        linkClaim('s', p, lot('3702392'), 'block'),
        linkClaim('s', p, lot('3702392'), 'lot'),
        linkClaim('s', p, lot('370 2001'), 'blklot'),
        linkClaim('s', p, lot(' 0099x '), 'blklot'),
        linkClaim('s', permit('201910073783'), lot('3702392'), 'block')
      ],
      new Map([
        ['3702392', '3702392'],
        ['3702392A', '3702392'],
        ['370 2001', '3702001']
      ])
    );
    const t = idx.things.get('permit:201910073782')!;
    expect(t.lots).toEqual([' 0099x ', '370 2001', '3702392']);
    expect(t.sites).toEqual(['0099X', '3702001', '3702392']);
    expect(idx.bySite.get('3702392')).toEqual(['permit:201910073782', 'permit:201910073783']);
    expect(idx.bySite.get('0099X')).toEqual(['permit:201910073782']);
  });

  it('leaves out a day marked implausible and an event that is not a stage', () => {
    const t = one([
      claim('s', permit(P), 'filed', { day: '2019-10-07' }),
      claim('s', permit(P), 'filed', { day: '2019-10-07' }),
      claim('s', permit(P), 'issued', { day: '2999-01-01', implausible: true }),
      claim('s', permit(P), 'inspection', { day: '2020-01-01' }),
      claim('s', permit(P), 'activity', { day: '2020-02-01' }),
      claim('s', permit(P), 'completed', { day: '2021-01-02' }),
      claim('s', permit(P), 'created')
    ]);
    expect(t.days).toEqual([
      { event: 'filed', day: '2019-10-07', source: 's' },
      { event: 'completed', day: '2021-01-02', source: 's' }
    ]);
  });

  it('keeps at most 40 days, earliest first', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      claim('s', permit(P), 'closed', {
        day: `20${10 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`
      })
    );
    const t = one(many.reverse());
    expect(t.days).toHaveLength(40);
    expect(t.days[0].day).toBe('2010-01-01');
    expect(t.days[39].day).toBe('2013-04-01');
  });

  it('cuts a description at 600 characters and keeps at most three, in source order', () => {
    const k = kase('2015-000453PRJ');
    const c = (source: string, text: string, id: string) =>
      claim(source, k, 'status', { values: { description: text }, id });
    const t = one([
      c('datasf-dev-pipeline', 'from the pipeline', 'p#1'),
      c('datasf-planning-projects', 'x'.repeat(700), 'b#1'),
      c('datasf-permits-cited', 'cited text', 'z#1'),
      c('datasf-planning-projects', 'x'.repeat(700), 'b#2'),
      c('datasf-planning-projects', 'second', 'b#3'),
      c('datasf-planning-projects', '', 'b#4'),
      c('other', 'other source', 'a#1')
    ]);
    expect(t.descriptions).toEqual(['cited text', 'x'.repeat(600), 'second']);
    const few = one([c('datasf-dev-pipeline', 'p', 'p#1'), c('other', 'o', 'a#1')]);
    expect(few.descriptions).toEqual(['p', 'o']);
  });

  it('reads the address from Planning, then the permit row, then the pipeline name', () => {
    const k = kase('2015-000453PRJ');
    const both = one([
      claim('datasf-dev-pipeline', k, 'status', { values: { name: 'Pipeline Name' } }),
      claim('datasf-planning-projects', k, 'status', { values: { address: '1 MAIN ST' } })
    ]);
    expect(both.address).toBe('1 MAIN ST');
    const named = one([claim('datasf-dev-pipeline', k, 'status', { values: { name: 'Pipe' } })]);
    expect(named.address).toBe('Pipe');
    expect(one([claim('s', k, 'filed')]).address).toBe(null);
    const row = (id: string, n: string, primary?: string) =>
      claim('datasf-permits-named', permit(P), 'status', {
        id,
        values: {
          streetNumber: n,
          streetName: 'Mission',
          streetSuffix: 'St',
          ...(primary ? { primaryAddress: primary } : {})
        }
      });
    expect(one([row('b', '20'), row('a', '10', 'N'), row('c', '30', 'Y')]).address).toBe(
      '30 Mission St'
    );
    expect(one([row('b', '20'), row('a', '10')]).address).toBe('10 Mission St');
    const bare = claim('datasf-permits-named', permit(P), 'status', {
      values: { streetNumber: '5', streetName: 'Oak' }
    });
    expect(one([bare]).address).toBe('5 Oak');
  });

  it("keeps each source's figures apart and counts homes from the largest proposed", () => {
    const k = kase('2015-000453PRJ');
    const t = one([
      claim('b', k, 'status', { figures: { proposedHomes: 10, existingHomes: 2, stories: 5 } }),
      claim('b', k, 'status', { figures: { proposedHomes: 12, existingHomes: 1 } }),
      claim('a', k, 'status', { figures: { proposedHomes: 8 } }),
      claim('datasf-dev-pipeline', k, 'status', { figures: { newHomes: 40, existingHomes: 3 } }),
      claim('c', k, 'status', { figures: {} })
    ]);
    expect(t.figures).toEqual([
      { source: 'a', proposedHomes: 8 },
      { source: 'b', proposedHomes: 12, existingHomes: 2, stories: 5 },
      { source: 'datasf-dev-pipeline', existingHomes: 3, netHomes: 40 }
    ]);
    expect(homesOf(t)).toBe(12);
    expect(addsHomes(t)).toBe(true);
  });

  it('prefers the pipeline net homes to its new homes', () => {
    const t = one([
      claim('datasf-dev-pipeline', kase('2015-000453PRJ'), 'status', {
        figures: { netHomes: 7, newHomes: 40 }
      })
    ]);
    expect(t.figures).toEqual([{ source: 'datasf-dev-pipeline', netHomes: 7 }]);
    expect(homesOf(t)).toBe(7);
  });

  it('counts a permit that swaps homes, or has only a net figure', () => {
    const f = (fig: Record<string, number>) =>
      one([claim('s', permit(P), 'status', { figures: fig })]);
    expect(addsHomes(f({ proposedHomes: 4, existingHomes: 4 }))).toBe(false);
    expect(addsHomes(f({ proposedHomes: 5, existingHomes: 4 }))).toBe(true);
    expect(addsHomes(f({ proposedHomes: 1 }))).toBe(true);
    expect(addsHomes(f({ netHomes: 0 }))).toBe(false);
    expect(addsHomes(f({ netHomes: 3 }))).toBe(true);
    expect(addsHomes(one([claim('s', permit(P), 'filed')]))).toBe(false);
    expect(homesOf(f({ netHomes: 3 }))).toBe(3);
    expect(homesOf(f({}))).toBe(0);
  });

  it('lists statuses, with a decision for a decided claim, sorted and at most 12', () => {
    const k = kase('2015-000453PRJ');
    const t = one([
      claim('s', k, 'status', { values: { status: 'Open' } }),
      claim('s', k, 'status', { values: { status: 'Open' } }),
      claim('a', k, 'decided', { values: { decision: 'Approved', status: 'Closed' } }),
      claim('a', k, 'filed')
    ]);
    expect(t.statuses).toEqual(['a: Closed', 'a: decided Approved', 's: Open']);
    const many = Array.from({ length: 20 }, (_, i) =>
      claim('s', k, 'status', { values: { status: `S${String(i).padStart(2, '0')}` } })
    );
    expect(one(many).statuses).toHaveLength(12);
  });

  it('does not make a thing of a lot or of the city', () => {
    const idx = buildIndex(
      [
        claim('s', lot('3702392'), 'year-built'),
        claim('s', { type: 'city', id: 'sf' }, 'yearly-total'),
        claim('s', { type: 'project', id: 'p' }, 'project'),
        claim('s', building('Academe 198'), 'status')
      ],
      NO_LOTS
    );
    expect([...idx.things.keys()]).toEqual(['building:Academe 198']);
  });

  it('records the statements a case makes and leaves the rest', () => {
    const k = kase('2015-000453PRJ');
    const idx = buildIndex(
      [
        linkClaim('datasf-planning-records', kase('2015-000453CUA'), k, 'parent_id', {
          id: 'r#1'
        }),
        linkClaim('datasf-planning-projects', k, permit(' 9005216s '), 'building_permits', {
          id: 'p#1'
        }),
        linkClaim('datasf-dev-pipeline', k, permit(P), 'bpa_no', { id: 'q#1' }),
        linkClaim('datasf-dev-pipeline', k, lot('3702392'), 'blklot'),
        linkClaim('datasf-permits-newcon', permit(P), k, 'parent_id')
      ],
      NO_LOTS
    );
    expect(idx.statements).toEqual([
      {
        from: 'case:2015-000453CUA',
        to: 'case:2015-000453PRJ',
        kind: 'parent',
        claim: 'r#1',
        source: 'datasf-planning-records'
      },
      {
        from: 'case:2015-000453PRJ',
        to: 'permit:201910073782',
        kind: 'permit',
        claim: 'q#1',
        source: 'datasf-dev-pipeline'
      },
      {
        from: 'case:2015-000453PRJ',
        to: 'permit:9005216S',
        kind: 'permit',
        claim: 'p#1',
        source: 'datasf-planning-projects'
      }
    ]);
  });

  it('gives the same index whatever the order of the claims', () => {
    const k = kase('2015-000453PRJ');
    const cs = [
      claim('b', k, 'status', { values: { description: 'two', address: 'B' } }),
      claim('a', k, 'status', { values: { description: 'one', address: 'A' } }),
      claim('a', k, 'filed', { day: '2019-01-01' }),
      linkClaim('a', k, lot('1'), 'block'),
      linkClaim('a', k, permit(P), 'building_permits'),
      claim('s', permit(P), 'filed', { day: '2019-01-01' })
    ];
    const fwd = buildIndex(cs, NO_LOTS);
    const rev = buildIndex([...cs].reverse(), NO_LOTS);
    expect([...rev.things.keys()]).toEqual([...fwd.things.keys()]);
    expect([...rev.things.values()]).toEqual([...fwd.things.values()]);
    expect(rev.statements).toEqual(fwd.statements);
    expect([...rev.bySite]).toEqual([...fwd.bySite]);
  });
});
