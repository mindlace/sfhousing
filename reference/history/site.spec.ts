import { describe, expect, it } from 'vitest';
import { evidenceSchema, type When } from '../lib/claim';
import type { HistoryEvent, HistoryKind } from './kinds';
import type { ResolvedEvent } from './events';
import type { ThingHistory } from './resolve';
import { siteItem, sitesOf, type SiteEntry } from './site';

const day = (d: string): When => ({ day: d });
function history(
  key: string,
  kind: HistoryKind,
  lots: string[],
  dated: [HistoryEvent, When, string?][],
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
    events: dated.map(([event, when, suffix]) => ({
      id: `event#${key}:${event}${suffix ? `:${suffix}` : ''}`,
      thing: key,
      event,
      when,
      picked: 'c',
      support: 'single',
      measures: ['permit-desk'],
      from: ['c'],
      claimed: [{ claim: 'c', ...when }],
      rule: { id: `history/events/${kind}/${event}`, version: 1 },
      how: null
    })),
    figures: []
  };
}
const keysOf = (sites: SiteEntry[]) =>
  sites.map((s) => ({ lot: s.lot, things: s.things.map((t) => t.key) }));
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
    expect(keysOf(sitesOf([hb, hd]))).toEqual([{ lot: 'L', things: [D, B] }]);
    expect(eventOf(hd, 'permit-completed').when).toEqual({ day: '2012-03-01' });
    expect(eventOf(hb, 'work-began').when).toEqual({ day: '2017-02-10' });
    expect(eventOf(hb, 'first-certificate').when).toEqual({ day: '2019-11-20' });
  });

  it('places a demolition with no completed day by its first day and gives no cleared day', () => {
    const hd = history(D, 'demolition', ['L'], [['permit-issued', day('2014-05-01')]]);
    const early = history('permit:B0', 'building', ['L'], [['permit-filed', day('2013-01-01')]]);
    const late = history(B, 'building', ['L'], [['work-began', day('2016-01-01')]]);
    expect(keysOf(sitesOf([late, hd, early]))).toEqual([{ lot: 'L', things: ['permit:B0', D, B] }]);
    expect(hd.events.some((e) => e.event === 'permit-completed')).toBe(false);
  });

  it('puts a building filed before the demolitions but authorised after their completion after them (399 Fremont)', () => {
    const building = history(
      B,
      'building',
      ['L'],
      [
        ['permit-filed', day('2006-05-16')],
        ['permit-issued', day('2014-02-10')],
        ['authorised', day('2014-02-10')]
      ]
    );
    const first = history(
      'permit:D1',
      'demolition',
      ['L'],
      [
        ['permit-filed', day('2007-01-10')],
        ['permit-completed', day('2008-11-24')]
      ]
    );
    const second = history(
      'permit:D2',
      'demolition',
      ['L'],
      [
        ['permit-filed', day('2007-01-11')],
        ['permit-completed', day('2008-11-24')]
      ]
    );
    expect(keysOf(sitesOf([building, second, first]))).toEqual([
      { lot: 'L', things: ['permit:D1', 'permit:D2', B] }
    ]);
  });

  it('puts a building filed before the demolitions but begun after them after them, by its work-began day (65 Ocean)', () => {
    const building = history(
      B,
      'building',
      ['L'],
      [
        ['permit-filed', day('2019-12-03')],
        ['authorised', day('2021-03-01')],
        ['work-began', day('2021-08-06')]
      ]
    );
    // Authorised before the second demolition's completion; work began after it: work began places it.
    const late = history(
      'permit:D2',
      'demolition',
      ['L'],
      [
        ['permit-filed', day('2020-01-01')],
        ['permit-completed', day('2021-06-16')]
      ]
    );
    const early = history(
      'permit:D1',
      'demolition',
      ['L'],
      [
        ['permit-filed', day('2020-02-01')],
        ['permit-completed', day('2021-06-09')]
      ]
    );
    expect(keysOf(sitesOf([building, late, early]))).toEqual([
      { lot: 'L', things: ['permit:D1', 'permit:D2', B] }
    ]);
  });

  it('places a demolition by its completed day, not by its filing', () => {
    const hd = history(
      D,
      'demolition',
      ['L'],
      [
        ['permit-filed', day('2001-01-01')],
        ['permit-completed', day('2012-03-01')]
      ]
    );
    const hb = history(B, 'building', ['L'], [['work-began', day('2005-01-01')]]);
    expect(keysOf(sitesOf([hd, hb]))).toEqual([{ lot: 'L', things: [B, D] }]);
  });

  it('places a building with neither work began nor authorised by its first day, and a year after the days of its year', () => {
    const filedOnly = history(
      'permit:B2',
      'building',
      ['L'],
      [['permit-filed', day('2010-06-01')]]
    );
    const yearBegan = history('permit:B3', 'building', ['L'], [['work-began', { year: 2010 }]]);
    const hd = history(D, 'demolition', ['L'], [['permit-completed', day('2010-12-31')]]);
    expect(keysOf(sitesOf([yearBegan, hd, filedOnly]))).toEqual([
      { lot: 'L', things: ['permit:B2', D, 'permit:B3'] }
    ]);
  });

  it('keeps a site cleared with nothing built after it', () => {
    const hd = history(D, 'demolition', ['L'], [['permit-completed', day('2012-03-01')]]);
    expect(keysOf(sitesOf([hd]))).toEqual([{ lot: 'L', things: [D] }]);
  });

  it('puts a year after the days of that year and a thing with no day last, ties by key', () => {
    const year = history('permit:Y', 'building', ['L'], [['reported', { year: 2012 }]]);
    const dayOf = history('permit:Z', 'building', ['L'], [['permit-filed', day('2012-12-31')]]);
    const none = history('permit:A', 'demolition', ['L'], []);
    const tieB = history('permit:T2', 'building', ['L'], [['permit-filed', day('2010-01-01')]]);
    const tieA = history('permit:T1', 'building', ['L'], [['permit-filed', day('2010-01-01')]]);
    expect(sitesOf([year, dayOf, none, tieB, tieA])[0].things.map((t) => t.key)).toEqual([
      'permit:T1',
      'permit:T2',
      'permit:Z',
      'permit:Y',
      'permit:A'
    ]);
  });

  it('lists a thing on several lots on each of them', () => {
    const hb = history(B, 'building', ['L1', 'L2'], [['permit-filed', day('2015-06-01')]]);
    expect(keysOf(sitesOf([hb]))).toEqual([
      { lot: 'L1', things: [B] },
      { lot: 'L2', things: [B] }
    ]);
  });

  it('makes no site from an unmatched lot', () => {
    const hb = history(B, 'building', [], [['permit-filed', day('2015-06-01')]], ['9999001']);
    expect(keysOf(sitesOf([hb]))).toEqual([]);
  });

  it('leaves alterations, Planning cases and unresolved things off the site', () => {
    const others = (['alteration', 'planning-case', 'unresolved'] as const).map((kind, i) =>
      history(`permit:O${i}`, kind, ['L'], [['permit-filed', day('2015-06-01')]])
    );
    expect(keysOf(sitesOf(others))).toEqual([]);
  });
});

describe('the site item', () => {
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
      ['certificate', day('2019-11-20'), '2019-11-20:doc1'],
      ['first-certificate', day('2019-11-20'), '2019-11-20:doc1'],
      ['permit-completed', day('2020-01-05')]
    ]
  );

  it('names the lot, the order, the three days and their supports, and the items they come from', () => {
    const [site] = sitesOf([hb, hd]);
    const item = siteItem(site);
    expect(item).toMatchObject({
      id: 'site#L',
      about: { type: 'lot', id: 'L' },
      event: 'history-site',
      when: null,
      rule: { id: 'history/site', version: 2 }
    });
    expect(JSON.parse(item.values.order)).toEqual([
      {
        key: D,
        kind: 'demolition',
        events: [
          {
            id: `event#${D}:permit-completed`,
            event: 'permit-completed',
            when: day('2012-03-01'),
            support: 'single'
          }
        ]
      },
      {
        key: B,
        kind: 'building',
        events: [
          {
            id: `event#${B}:work-began`,
            event: 'work-began',
            when: day('2017-02-10'),
            support: 'single'
          },
          {
            id: `event#${B}:first-certificate:2019-11-20:doc1`,
            event: 'first-certificate',
            when: day('2019-11-20'),
            support: 'single'
          },
          {
            id: `event#${B}:permit-completed`,
            event: 'permit-completed',
            when: day('2020-01-05'),
            support: 'single'
          }
        ]
      }
    ]);
    expect(item.from).toEqual([
      `thing#${D}`,
      `thing#${B}`,
      `event#${D}:permit-completed`,
      `event#${B}:work-began`,
      `event#${B}:first-certificate:2019-11-20:doc1`,
      `event#${B}:permit-completed`
    ]);
    expect(evidenceSchema.safeParse(item).success).toBe(true);
  });

  it('gives a demolition with no completed day no permit-completed entry', () => {
    const open = history(D, 'demolition', ['L'], [['permit-issued', day('2014-05-01')]]);
    const [site] = sitesOf([open]);
    expect(site.things[0].events).toEqual([]);
    const item = siteItem(site);
    expect(JSON.parse(item.values.order)).toEqual([{ key: D, kind: 'demolition', events: [] }]);
    expect(item.from).toEqual([`thing#${D}`]);
  });

  it('keeps a year-only day as a year', () => {
    const yearOnly = history(B, 'building', ['L'], [['work-began', { year: 2017 }]]);
    expect(JSON.parse(siteItem(sitesOf([yearOnly])[0]).values.order)[0].events[0].when).toEqual({
      year: 2017
    });
  });
});

describe('the lots of a site', () => {
  it('makes a site of a lot with only buildings', () => {
    const hb = history(B, 'building', ['L'], [['permit-filed', day('2015-06-01')]]);
    expect(keysOf(sitesOf([hb]))).toEqual([{ lot: 'L', things: [B] }]);
  });

  it('puts a thing with a matched and an unmatched lot on the matched lot only', () => {
    const hb = history(B, 'building', ['L'], [['permit-filed', day('2015-06-01')]], ['9999001']);
    expect(keysOf(sitesOf([hb]))).toEqual([{ lot: 'L', things: [B] }]);
  });

  it('places a demolition whose only dated event is its ending by that day', () => {
    const ended = history(D, 'demolition', ['L'], [['ended', day('2014-01-01')]]);
    const other = history(B, 'building', ['L'], [['permit-filed', day('2013-01-01')]]);
    const later = history('permit:C', 'building', ['L'], [['permit-filed', day('2015-01-01')]]);
    expect(keysOf(sitesOf([later, ended, other]))).toEqual([
      { lot: 'L', things: [B, D, 'permit:C'] }
    ]);
  });
});
