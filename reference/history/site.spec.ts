import { describe, expect, it } from 'vitest';
import { evidenceSchema, type When } from '../lib/claim';
import type { HistoryEvent, HistoryKind } from './kinds';
import type { ResolvedEvent } from './events';
import type { ThingHistory } from './resolve';
import { siteItem, sitesOf } from './site';

const day = (d: string): When => ({ day: d });
function history(
  key: string,
  kind: HistoryKind,
  lots: string[],
  dated: [HistoryEvent, When][],
  unmatchedLots: string[] = []
): ThingHistory {
  return {
    entry: {
      key,
      subject: { type: 'permit', id: key.slice(key.indexOf(':') + 1) },
      kind,
      lots,
      unmatchedLots,
      state: 'open',
      endedHow: null,
      contradicted: null,
      firstHeardOf: null,
      lastHeardOf: null,
      values: {},
      unused: new Map(),
      from: ['c']
    },
    events: dated.map(([event, when]) => ({
      id: `event#${key}:${event}`,
      thing: key,
      event,
      when,
      picked: 'c',
      support: 'single',
      measures: ['permit-desk'],
      from: ['c'],
      rule: { id: `history/events/${kind}/${event}`, version: 1 },
      how: null
    })),
    figures: []
  };
}
const eventOf = (h: ThingHistory, event: HistoryEvent): ResolvedEvent =>
  h.events.find((e) => e.event === event)!;

const D = 'permit:D1';
const B = 'permit:B1';

describe('the site of a lot', () => {
  it('puts a demolition and a later building on one lot in day order with the three days of the cleared site', () => {
    const hd = history(
      D,
      'demolition',
      ['L'],
      [
        ['permit-filed', day('2011-09-01')],
        ['permit-completed', day('2012-03-01')]
      ]
    );
    const hb = history(
      B,
      'building',
      ['L'],
      [
        ['permit-filed', day('2015-06-01')],
        ['work-began', day('2017-02-10')],
        ['first-certificate', day('2019-11-20')]
      ]
    );
    expect(sitesOf([hb, hd])).toEqual([{ lot: 'L', things: [D, B] }]);
    expect(eventOf(hd, 'permit-completed').when).toEqual({ day: '2012-03-01' });
    expect(eventOf(hb, 'work-began').when).toEqual({ day: '2017-02-10' });
    expect(eventOf(hb, 'first-certificate').when).toEqual({ day: '2019-11-20' });
  });

  it('places a demolition with no completed day by its first day and gives no cleared day', () => {
    const hd = history(D, 'demolition', ['L'], [['permit-issued', day('2014-05-01')]]);
    const early = history('permit:B0', 'building', ['L'], [['permit-filed', day('2013-01-01')]]);
    const late = history(B, 'building', ['L'], [['work-began', day('2016-01-01')]]);
    expect(sitesOf([late, hd, early])).toEqual([{ lot: 'L', things: ['permit:B0', D, B] }]);
    expect(hd.events.some((e) => e.event === 'permit-completed')).toBe(false);
  });

  it('keeps a site cleared with nothing built after it', () => {
    const hd = history(D, 'demolition', ['L'], [['permit-completed', day('2012-03-01')]]);
    expect(sitesOf([hd])).toEqual([{ lot: 'L', things: [D] }]);
  });

  it('puts a year after the days of that year and a thing with no day last, ties by key', () => {
    const year = history('permit:Y', 'building', ['L'], [['reported', { year: 2012 }]]);
    const dayOf = history('permit:Z', 'building', ['L'], [['permit-filed', day('2012-12-31')]]);
    const none = history('permit:A', 'demolition', ['L'], []);
    const tieB = history('permit:T2', 'building', ['L'], [['permit-filed', day('2010-01-01')]]);
    const tieA = history('permit:T1', 'building', ['L'], [['permit-filed', day('2010-01-01')]]);
    expect(sitesOf([year, dayOf, none, tieB, tieA])[0].things).toEqual([
      'permit:T1',
      'permit:T2',
      'permit:Z',
      'permit:Y',
      'permit:A'
    ]);
  });

  it('lists a thing on several lots on each of them', () => {
    const hb = history(B, 'building', ['L1', 'L2'], [['permit-filed', day('2015-06-01')]]);
    expect(sitesOf([hb])).toEqual([
      { lot: 'L1', things: [B] },
      { lot: 'L2', things: [B] }
    ]);
  });

  it('makes no site from an unmatched lot', () => {
    const hb = history(B, 'building', [], [['permit-filed', day('2015-06-01')]], ['9999001']);
    expect(sitesOf([hb])).toEqual([]);
  });

  it('leaves alterations, Planning cases and unresolved things off the site', () => {
    const others = (['alteration', 'planning-case', 'unresolved'] as const).map((kind, i) =>
      history(`permit:O${i}`, kind, ['L'], [['permit-filed', day('2015-06-01')]])
    );
    expect(sitesOf(others)).toEqual([]);
  });
});

describe('the site item', () => {
  it('names the lot, the order and the thing items it comes from', () => {
    const item = siteItem({ lot: '3740035', things: [D, B] });
    expect(item).toMatchObject({
      id: 'site#3740035',
      about: { type: 'lot', id: '3740035' },
      event: 'history-site',
      when: null,
      values: { order: JSON.stringify([D, B]) },
      rule: { id: 'history/site', version: 1 },
      from: [`thing#${D}`, `thing#${B}`]
    });
    expect(evidenceSchema.safeParse(item).success).toBe(true);
  });
});
