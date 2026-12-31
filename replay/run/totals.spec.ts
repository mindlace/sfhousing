import { describe, expect, it } from 'vitest';
import type { UnderWay } from '../lib/form';
import { measure } from '../measures';
import { runsOf } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { authorisedByOrigin, windowTotals } from './totals';

const built = (id: string, homes: number, year: number) =>
  building({ id, homes, events: { authorised: `${year}-03-01`, completed: `${year + 1}-03-01` } });
const underWay = (id: string, building: string | null): UnderWay => ({
  project: {
    id,
    things: historyOf([building === null ? caseOf(id) : built(building, 5, 2004)]).projects[0]
      .things
  },
  quiet: false,
  sizes: building === null ? [] : [{ building, homes: null, floor: null }],
  plan: null
});
const caseOf = (id: string) => building({ id, kind: 'planning-case', events: { filed: '2004' } });
const start = { underWay: [underWay('permit:a', 'permit:a'), underWay('case:b', null)] };

/** One building under way, one of a Planning case, and one begun later, each year apart. */
const history = historyOf([], {
  projects: [
    { id: 'a', things: [built('permit:a', 5, 2006)] },
    { id: 'case:b', things: [caseOf('case:b'), built('case:b/building', 40, 2007)] },
    { id: 'new', things: [built('new', 3, 2008), built('without', 0, 2008)] },
    { id: 'early', things: [built('early', 100, 2003)] }
  ]
});
const YEARS = Array.from({ length: 21 }, (_, i) => 2005 + i);

describe('the totals over the window', () => {
  it('parts what was authorised in the years by how its project stood at the start', () => {
    expect(authorisedByOrigin(history, start, YEARS)).toEqual({
      building: { buildings: 1, homes: 5 },
      case: { buildings: 1, homes: 40 },
      later: { buildings: 1, homes: 3 }
    });
  });

  const small = historyOf([built('x', 2, 2010)]);
  const runs = runsOf('tried', [small, history, history], CONTEXT);
  const of = authorisedByOrigin(history, start, YEARS);

  it("sets the middle run of each beside the record's", () => {
    const rows = windowTotals({
      truth: measure(history, CONTEXT),
      runs,
      record: of,
      engine: [authorisedByOrigin(small, start, YEARS), of, of]
    });
    expect(rows.map((r) => [r.what, r.part, r.engine, r.record])).toEqual([
      ['buildings authorised', false, 3, 3],
      ['of projects with a building under way at the start', true, 1, 1],
      ['of projects with only a Planning case at the start', true, 1, 1],
      ['of projects begun later', true, 1, 1],
      ['homes authorised', false, 48, 48],
      ['of projects with a building under way at the start', true, 5, 5],
      ['of projects with only a Planning case at the start', true, 40, 40],
      ['of projects begun later', true, 3, 3],
      ['buildings completed', false, 3, 3],
      ['homes completed', false, 48, 48]
    ]);
  });

  it('has no figure where a run gives none, never 0', () => {
    const silent = { id: 'silent', cells: new Map(), cannotSay: [] };
    const rows = windowTotals({
      truth: measure(history, CONTEXT),
      runs: silent,
      record: of,
      engine: null
    });
    expect(rows.map((r) => r.engine)).toEqual(Array(10).fill(null));
    expect(rows[0].record).toBe(3);
  });
});
