import { describe, expect, it } from 'vitest';
import { claim, kase, lot, permit } from '../group/fixture';
import { HELD_VALUES, gather } from './gather';

describe('gather', () => {
  it('holds every claim about a thing, by key, sorted by id, and none about a lot or the city', () => {
    const things = gather([
      claim('s', permit('P1'), 'filed', { id: 'b' }),
      claim('s', permit('P1'), 'issued', { id: 'a' }),
      claim('s', kase('2015-1PRJ'), 'filed', { id: 'c' }),
      claim('s', lot('0001001'), 'activity'),
      claim('s', { type: 'city', id: 'sf' }, 'yearly-total'),
      claim('s', permit('P2'), 'link', { id: 'd', link: lot('0001001'), field: 'lot' })
    ]);
    expect([...things.keys()].sort()).toEqual(['case:2015-1PRJ', 'permit:P1', 'permit:P2']);
    expect(things.get('permit:P1')?.claims.map((c) => c.id)).toEqual(['a', 'b']);
    expect(things.get('permit:P2')?.claims[0].link).toEqual(lot('0001001'));
  });

  it('keeps only the held values: no description reaches a held claim', () => {
    const things = gather([
      claim('s', permit('P1'), 'status', {
        values: { description: 'a long text', status: 'issued', permitType: '3', address: 'x' },
        figures: { proposedHomes: 2 },
        day: '2020-01-02'
      }),
      claim('s', permit('P1'), 'inspection', { implausible: true, measure: 'inspection-schedule' })
    ]);
    const [first, second] = things.get('permit:P1')!.claims;
    expect(HELD_VALUES).not.toContain('description');
    expect(first.values).toEqual({ status: 'issued', permitType: '3' });
    expect(first.figures).toEqual({ proposedHomes: 2 });
    expect(first.when).toEqual({ day: '2020-01-02' });
    expect(second.implausible).toBe('days/v1/test');
    expect(second.measure).toBe('inspection-schedule');
  });

  it("keys a permit's older forms and a case's case as thingKey does", () => {
    const things = gather([
      claim('s', permit('201910073782'), 'filed'),
      claim('s', permit('201910073782'), 'issued'),
      claim('s', kase('2015-000453prj'), 'filed'),
      claim('s', kase('2015-000453PRJ'), 'closed')
    ]);
    expect(things.size).toBe(2);
    expect(things.get('case:2015-000453PRJ')?.claims).toHaveLength(2);
    expect(things.get('permit:201910073782')?.claims).toHaveLength(2);
  });
});
