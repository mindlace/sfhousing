import { describe, expect, it } from 'vitest';
import type { DerivedItem } from '../lib/claim';
import { CannotRun } from '../lib/cannot-run';
import { against, projectsOfMembers } from './against';

/** The thing keys here, each with its project. */
const HERE = new Map<string, string>([
  ['case:2015-000001PRJ', 'case:2015-000001PRJ'],
  ['permit:201901010001', 'case:2015-000001PRJ'],
  ['permit:201902020002', 'permit:201902020002'],
  ['case:2016-000003PRJ', 'case:2016-000003PRJ'],
  ['permit:201903030003', 'case:2016-000003PRJ'],
  ['permit:201904040004', 'case:2016-000003PRJ'],
  ['permit:8308598', 'permit:8308598']
]);
const of = (k: string): string | null => HERE.get(k) ?? null;

const src = (dataset: string, id: string, key?: string) => ({
  dataset,
  id,
  ...(key ? { key } : {})
});
const file = (histories: { id: string; sources: ReturnType<typeof src>[] }[]) => ({
  schema: 1,
  asOf: 20791,
  histories
});

describe('against', () => {
  it('counts a history whose things are in one project here as agreeing', () => {
    const r = against(
      file([
        {
          id: 'PRJ:2015-000001PRJ',
          sources: [
            src('planning', '2015-000001PRJ'),
            src('i98e-djp9', '201901010001', 'permit_number')
          ]
        }
      ]),
      of
    );
    expect(r).toEqual({
      histories: 1,
      matched: 1,
      agree: 1,
      splitHere: 0,
      joinedHere: 0,
      examples: []
    });
  });

  it('counts a history split here, and a project here that joins two histories', () => {
    const r = against(
      file([
        // Split: P2 is its own project here.
        {
          id: 'PRJ:2015-000001PRJ',
          sources: [src('planning', '2015-000001PRJ'), src('newcon', '201902020002')]
        },
        // Two histories whose things are one project here.
        { id: 'BP:201903030003', sources: [src('a', '201903030003'), src('b', '2016-000003PRJ')] },
        { id: 'BP:201904040004', sources: [src('a', '201904040004'), src('b', '2016-000003PRJ')] }
      ]),
      of
    );
    expect(r.histories).toBe(3);
    expect(r.matched).toBe(3);
    expect(r.agree).toBe(2);
    expect(r.splitHere).toBe(1);
    expect(r.joinedHere).toBe(1);
    expect(r.examples).toEqual([
      'BP:201903030003 joined here with BP:201904040004 in case:2016-000003PRJ',
      'PRJ:2015-000001PRJ split here: case:2015-000001PRJ (case:2015-000001PRJ), permit:201902020002 (permit:201902020002)'
    ]);
  });

  it('reads a source as a permit when its id reads as a permit number, else as a case', () => {
    const r = against(
      file([
        // 8308598 is a permit by its form; 2015-000001prj is the case, upper-cased.
        { id: 'h1', sources: [src('x', '8308598'), src('y', '2015-000001prj')] },
        // '201901010001-01' reads as permit 201901010001; with the case, one project.
        { id: 'h2', sources: [src('x', '201901010001-01'), src('y', '2015-000001PRJ')] }
      ]),
      of
    );
    expect(r.matched).toBe(2);
    expect(r.agree).toBe(1);
    expect(r.splitHere).toBe(1);
    const split = r.examples.find((e) => e.startsWith('h1 split here'));
    expect(split).toContain('permit:8308598 (permit:8308598)');
    expect(split).toContain('case:2015-000001PRJ (case:2015-000001PRJ)');
  });

  it('leaves out a history with fewer than two things held here', () => {
    const r = against(
      file([
        { id: 'h1', sources: [src('x', '201901010001')] },
        { id: 'h2', sources: [src('x', '201901010001'), src('y', '209901010001')] },
        { id: 'h3', sources: [src('x', '201901010001'), src('x', '201901010001')] }
      ]),
      of
    );
    expect(r).toMatchObject({ histories: 3, matched: 0, agree: 0, splitHere: 0, joinedHere: 0 });
    expect(() => against({ schema: 2, histories: [] }, of)).toThrow(CannotRun);
    expect(() => against(null, of)).toThrow(CannotRun);
  });
});

describe('projectsOfMembers', () => {
  it('maps each member thing to its project', () => {
    const m = (type: 'permit' | 'case', id: string, project: string) =>
      ({ about: { type, id }, link: { type: 'project', id: project } }) as unknown as DerivedItem;
    const map = projectsOfMembers([
      m('permit', '201901010001', 'case:K'),
      m('case', 'k', 'case:K')
    ]);
    expect(map.get('permit:201901010001')).toBe('case:K');
    expect(map.get('case:K')).toBe('case:K');
  });
});
