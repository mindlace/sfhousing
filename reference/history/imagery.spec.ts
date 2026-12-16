import { describe, expect, it } from 'vitest';
import type { Ground, ImageSource, Work } from '../imagery/files';
import {
  orderReadings,
  siteEvents,
  type SiteDocumentClaim,
  type SiteEvent,
  type SiteReading
} from './imagery';
import type { ImageryTable } from './rules';

const table: ImageryTable = {
  version: 1,
  sourceOrder: ['naip', 'google-earth', 'street-view', 'sentinel-2'],
  seesWork: { naip: true, 'google-earth': true, 'street-view': true, 'sentinel-2': false },
  stop: { minImages: 2, minMonths: 6 },
  agreeDays: 31,
  againstPermit: [
    { imagery: 'work-seen', permit: 'work-began' },
    { imagery: 'finished-seen', permit: 'first-certificate' }
  ]
};

/** A reading whose claim id is `<source>:<rawWhen>` unless one is given. */
function reading(
  rawWhen: string,
  source: ImageSource,
  ground: Ground,
  work: Work,
  extra: { claim?: string; buildings?: string[] | null } = {}
): SiteReading {
  const when = rawWhen.length === 10 ? { day: rawWhen } : { year: Number(rawWhen.slice(0, 4)) };
  return {
    claim: extra.claim ?? `${source}:${rawWhen}`,
    when,
    rawWhen,
    source,
    ground,
    work,
    buildings: extra.buildings ?? null
  };
}
const naip = (day: string, ground: Ground, work: Work, extra = {}) =>
  reading(day, 'naip', ground, work, extra);
const satellite = (day: string, ground: Ground) =>
  reading(day, 'sentinel-2', ground, 'cannot-tell');

const of = (events: SiteEvent[], event: SiteEvent['event']) =>
  events.filter((e) => e.event === event);
const one = (events: SiteEvent[], event: SiteEvent['event']): SiteEvent => {
  const found = of(events, event);
  expect(found).toHaveLength(1);
  return found[0];
};

/** La Salle's committed readings in short: the whole site, aerial photos and Google Earth. */
const laSalle = (): SiteReading[] => [
  naip('2018-08-04', 'overgrown', 'cannot-tell'),
  naip('2020-05-24', 'overgrown', 'not-seen'),
  satellite('2020-06-28', 'overgrown'),
  reading('2020-07', 'google-earth', 'bare', 'cannot-tell'),
  reading('2020-08', 'google-earth', 'bare', 'seen'),
  naip('2022-05-18', 'bare', 'seen'),
  reading('2024-01', 'google-earth', 'bare', 'seen'),
  reading('2024-04', 'google-earth', 'overgrown', 'not-seen'),
  naip('2024-05-20', 'overgrown', 'not-seen'),
  reading('2025-01', 'google-earth', 'overgrown', 'not-seen')
];

describe('siteEvents', () => {
  it(
    'reads La Salle: cleared by July 2020, work seen by August 2020, stopped after January 2024 ' +
      'by April 2024, no structure',
    () => {
      const buildings = ['b1', 'b2', 'b3'];
      const { events } = siteEvents(laSalle().reverse(), [], buildings, table);
      expect(one(events, 'site-cleared')).toEqual({
        event: 'site-cleared',
        by: 'google-earth:2020-07',
        after: 'sentinel-2:2020-06-28',
        buildings: null
      });
      expect(one(events, 'work-seen')).toMatchObject({
        by: 'google-earth:2020-08',
        after: 'naip:2020-05-24'
      });
      expect(one(events, 'work-stopped')).toEqual({
        event: 'work-stopped',
        by: 'google-earth:2024-04',
        after: 'google-earth:2024-01',
        buildings: null
      });
      expect(of(events, 'structure-seen')).toEqual([]);
      expect(of(events, 'finished-seen')).toEqual([]);
      expect(of(events, 'work-resumed')).toEqual([]);
    }
  );

  it('gives a stop only after two idle images at least six months apart', () => {
    const start = [naip('2022-05-01', 'bare', 'seen')];
    const idle = [naip('2023-01-10', 'bare', 'not-seen'), naip('2023-05-10', 'bare', 'not-seen')];
    const short = siteEvents([...start, ...idle], [], ['b1'], table);
    expect(of(short.events, 'work-stopped')).toEqual([]);
    const long = siteEvents(
      [...start, ...idle, naip('2023-08-01', 'bare', 'not-seen')],
      [],
      ['b1'],
      table
    );
    expect(one(long.events, 'work-stopped')).toMatchObject({
      by: 'naip:2023-01-10',
      after: 'naip:2022-05-01'
    });
  });

  it('counts exactly six months from the first day of each month', () => {
    const readings = [
      naip('2022-05-01', 'bare', 'seen'),
      naip('2023-01-31', 'bare', 'not-seen'),
      naip('2023-07-01', 'bare', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(one(events, 'work-stopped').by).toBe('naip:2023-01-31');
  });

  it('marks a stop that follows only a clearing: no work and no structure seen before it', () => {
    const cleared = siteEvents(
      [
        naip('2016-06-01', 'old-building', 'not-seen'),
        naip('2018-06-01', 'bare', 'not-seen'),
        naip('2020-06-01', 'bare', 'not-seen')
      ],
      [],
      ['b1'],
      table
    );
    expect(one(cleared.events, 'work-stopped')).toEqual({
      event: 'work-stopped',
      by: 'naip:2018-06-01',
      after: 'naip:2016-06-01',
      buildings: null,
      noWorkSeenBefore: true
    });
    const worked = siteEvents(
      [
        naip('2016-06-01', 'overgrown', 'not-seen'),
        naip('2018-06-01', 'bare', 'seen'),
        naip('2020-06-01', 'bare', 'not-seen'),
        naip('2022-06-01', 'bare', 'not-seen')
      ],
      [],
      ['b1'],
      table
    );
    expect(one(worked.events, 'work-stopped')).not.toHaveProperty('noWorkSeenBefore');
    const built = siteEvents(
      [
        naip('2016-06-01', 'overgrown', 'not-seen'),
        naip('2018-06-01', 'structure-unfinished', 'not-seen'),
        naip('2020-06-01', 'structure-unfinished', 'not-seen')
      ],
      [],
      ['b1'],
      table
    );
    expect(one(built.events, 'work-stopped')).not.toHaveProperty('noWorkSeenBefore');
  });

  it('never makes a stop from idle images before the site was cleared or work was seen', () => {
    const readings = [
      naip('2012-06-01', 'overgrown', 'not-seen'),
      naip('2014-06-01', 'overgrown', 'not-seen'),
      naip('2016-06-01', 'overgrown', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(events).toEqual([]);
  });

  it('never counts a Sentinel-2 pass as work seen, nor its regrowth after clearing as idle', () => {
    const before = siteEvents(
      [
        naip('2018-06-01', 'overgrown', 'not-seen'),
        reading('2019-03-01', 'sentinel-2', 'bare', 'seen'),
        satellite('2019-04-01', 'overgrown'),
        satellite('2019-12-01', 'overgrown')
      ],
      [],
      ['b1'],
      table
    );
    expect(of(before.events, 'work-seen')).toEqual([]);
    expect(one(before.events, 'site-cleared').by).toBe('sentinel-2:2019-03-01');
    expect(of(before.events, 'work-stopped')).toEqual([]);
    const bareOnly = siteEvents(
      [
        naip('2018-06-01', 'bare', 'seen'),
        satellite('2019-01-01', 'bare'),
        satellite('2019-12-01', 'bare')
      ],
      [],
      ['b1'],
      table
    );
    expect(of(bareOnly.events, 'work-stopped')).toEqual([]);
  });

  it('keeps a month-only image as the later end without making a day', () => {
    const month = reading('2021-03', 'street-view', 'bare', 'seen');
    const readings = [
      naip('2020-06-01', 'bare', 'not-seen'),
      naip('2021-03-05', 'bare', 'seen'),
      month,
      naip('2021-02-20', 'bare', 'not-seen')
    ];
    const { order, events } = siteEvents(readings, [], ['b1'], table);
    expect(order.map((r) => r.rawWhen)).toEqual([
      '2020-06-01',
      '2021-02-20',
      '2021-03',
      '2021-03-05'
    ]);
    const seen = one(events, 'work-seen');
    expect(seen).toEqual({
      event: 'work-seen',
      by: 'street-view:2021-03',
      after: 'naip:2021-02-20',
      buildings: null
    });
    const by = order.find((r) => r.claim === seen.by);
    expect(by?.when).toEqual({ year: 2021 });
    expect(by?.rawWhen).toBe('2021-03');
  });

  it('orders a year before every month of it and a month before every day of it', () => {
    const readings = [
      naip('2021-01-01', 'bare', 'not-seen'),
      reading('2021-01', 'street-view', 'bare', 'not-seen'),
      reading('2021', 'google-earth', 'bare', 'not-seen'),
      naip('2020-12-31', 'bare', 'not-seen')
    ];
    expect(orderReadings(readings, table).map((r) => r.rawWhen)).toEqual([
      '2020-12-31',
      '2021',
      '2021-01',
      '2021-01-01'
    ]);
  });

  it('skips cannot-tell in each field without breaking a run', () => {
    const readings = [
      naip('2018-06-01', 'overgrown', 'not-seen'),
      naip('2019-01-01', 'cannot-tell', 'cannot-tell'),
      naip('2019-06-01', 'bare', 'seen'),
      naip('2020-01-01', 'bare', 'not-seen'),
      naip('2020-03-01', 'bare', 'cannot-tell'),
      naip('2020-05-01', 'cannot-tell', 'cannot-tell'),
      naip('2020-07-01', 'cannot-tell', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(one(events, 'site-cleared')).toMatchObject({
      by: 'naip:2019-06-01',
      after: 'naip:2018-06-01'
    });
    expect(one(events, 'work-stopped')).toMatchObject({
      by: 'naip:2020-01-01',
      after: 'naip:2019-06-01'
    });
  });

  it(
    'finds old-building-gone, structure-seen and finished-seen ' +
      'in order on a replaced building',
    () => {
      const readings = [
        naip('2012-06-01', 'old-building', 'not-seen'),
        naip('2014-06-01', 'bare', 'seen'),
        naip('2016-06-01', 'structure-unfinished', 'seen'),
        naip('2018-06-01', 'finished-building', 'not-seen'),
        naip('2020-06-01', 'finished-building', 'not-seen')
      ];
      const { events } = siteEvents(readings, [], ['b1'], table);
      expect(events).toEqual([
        {
          event: 'old-building-gone',
          by: 'naip:2014-06-01',
          after: 'naip:2012-06-01',
          buildings: null
        },
        { event: 'work-seen', by: 'naip:2014-06-01', after: 'naip:2012-06-01', buildings: null },
        {
          event: 'structure-seen',
          by: 'naip:2016-06-01',
          after: 'naip:2014-06-01',
          buildings: ['b1']
        },
        {
          event: 'finished-seen',
          by: 'naip:2018-06-01',
          after: 'naip:2016-06-01',
          buildings: ['b1']
        }
      ]);
    }
  );

  it('reads each building of a site of two from the readings that name it', () => {
    const readings = [
      naip('2014-06-01', 'bare', 'seen'),
      naip('2016-06-01', 'structure-unfinished', 'seen', { claim: 'a16', buildings: ['a'] }),
      naip('2018-06-01', 'finished-building', 'not-seen', { claim: 'a18', buildings: ['a'] }),
      naip('2018-06-01', 'structure-unfinished', 'not-seen', { claim: 'b18', buildings: ['b'] }),
      naip('2020-06-01', 'structure-unfinished', 'not-seen', { claim: 'b20', buildings: ['b'] }),
      naip('2022-06-01', 'structure-unfinished', 'not-seen', { claim: 'b22', buildings: ['b'] })
    ];
    const { events, sameDayDiffer } = siteEvents(readings, [], ['a', 'b'], table);
    expect(sameDayDiffer).toEqual([]);
    expect(of(events, 'structure-seen')).toEqual([
      { event: 'structure-seen', by: 'a16', after: 'naip:2014-06-01', buildings: ['a'] },
      { event: 'structure-seen', by: 'b18', after: 'naip:2014-06-01', buildings: ['b'] }
    ]);
    expect(of(events, 'finished-seen')).toEqual([
      { event: 'finished-seen', by: 'a18', after: 'a16', buildings: ['a'] }
    ]);
    expect(of(events, 'work-stopped')).toEqual([
      { event: 'work-stopped', by: 'b18', after: 'naip:2014-06-01', buildings: ['b'] }
    ]);
  });

  it('finds work resumed after a stop, ranged from the last idle image', () => {
    const readings = [
      naip('2022-05-01', 'bare', 'seen'),
      naip('2023-01-01', 'bare', 'not-seen'),
      naip('2023-08-01', 'bare', 'not-seen'),
      naip('2024-02-01', 'bare', 'not-seen'),
      satellite('2024-04-01', 'bare'),
      naip('2024-06-01', 'bare', 'seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(one(events, 'work-stopped')).toMatchObject({ by: 'naip:2023-01-01' });
    expect(one(events, 'work-resumed')).toEqual({
      event: 'work-resumed',
      by: 'naip:2024-06-01',
      after: 'naip:2024-02-01',
      buildings: null
    });
  });

  it("lists same-day readings that disagree and orders them by the table's source order", () => {
    const readings = [
      reading('2022-05-18', 'google-earth', 'bare', 'seen', { claim: 'a-earth' }),
      reading('2022-05-18', 'naip', 'bare', 'not-seen', { claim: 'z-naip' }),
      reading('2020-05-24', 'google-earth', 'overgrown', 'not-seen', { claim: 'b-earth' }),
      reading('2020-05-24', 'naip', 'overgrown', 'not-seen', { claim: 'y-naip' }),
      reading('2024-05-20', 'naip', 'bare', 'cannot-tell', { claim: 'x-naip' }),
      reading('2024-05-20', 'google-earth', 'bare', 'not-seen', { claim: 'c-earth' })
    ];
    const { order, sameDayDiffer } = siteEvents(readings, [], ['b1'], table);
    expect(order.map((r) => r.claim)).toEqual([
      'y-naip',
      'b-earth',
      'z-naip',
      'a-earth',
      'x-naip',
      'c-earth'
    ]);
    expect(sameDayDiffer).toEqual([['z-naip', 'a-earth']]);
  });

  it('gives each document its own event on its stated day, with no earlier end', () => {
    const documents: SiteDocumentClaim[] = [
      {
        claim: 'd1',
        when: { day: '2019-02-01' },
        rawWhen: '2019-02-01',
        stated: 'ground-broken',
        buildings: null
      },
      {
        claim: 'd2',
        when: { day: '2020-04-01' },
        rawWhen: '2020-04-01',
        stated: 'paused',
        buildings: ['b1']
      },
      { claim: 'd3', when: { year: 2021 }, rawWhen: '2021-09', stated: 'resumed', buildings: null }
    ];
    const { events } = siteEvents([], documents, ['b1'], table);
    expect(events).toEqual([
      { event: 'ground-broken-stated', by: 'd1', after: null, buildings: null },
      { event: 'pause-stated', by: 'd2', after: null, buildings: ['b1'] },
      { event: 'resumed-stated', by: 'd3', after: null, buildings: null }
    ]);
  });

  it('makes no event from a reading or document with no day, month or year', () => {
    const readings = [
      naip('2018-06-01', 'overgrown', 'not-seen'),
      { ...naip('2019-06-01', 'bare', 'seen'), when: null, rawWhen: null }
    ];
    const documents: SiteDocumentClaim[] = [
      { claim: 'd1', when: null, rawWhen: null, stated: 'paused', buildings: null }
    ];
    const { order, events } = siteEvents(readings, documents, ['b1'], table);
    expect(order.map((r) => r.claim)).toEqual(['naip:2018-06-01']);
    expect(events).toEqual([]);
  });

  it("starts the run at a structure first seen idle, after the structure's earlier end", () => {
    const structure = [
      naip('2022-05-18', 'structure-unfinished', 'not-seen'),
      naip('2024-05-20', 'structure-unfinished', 'not-seen')
    ];
    const withEarlier = siteEvents(
      [naip('2020-05-24', 'bare', 'seen'), ...structure],
      [],
      ['b1'],
      table
    );
    expect(one(withEarlier.events, 'work-stopped')).toEqual({
      event: 'work-stopped',
      by: 'naip:2022-05-18',
      after: 'naip:2020-05-24',
      buildings: null
    });
    const alone = siteEvents(structure, [], ['b1'], table);
    expect(one(alone.events, 'work-stopped')).toEqual({
      event: 'work-stopped',
      by: 'naip:2022-05-18',
      after: null,
      buildings: null
    });
  });

  it("opens the run at a clearing's idle later image, after its earlier one", () => {
    const readings = [
      naip('2018-06-01', 'overgrown', 'not-seen'),
      naip('2020-06-01', 'bare', 'not-seen'),
      naip('2022-06-01', 'bare', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(one(events, 'site-cleared').by).toBe('naip:2020-06-01');
    expect(one(events, 'work-stopped')).toEqual({
      event: 'work-stopped',
      by: 'naip:2020-06-01',
      after: 'naip:2018-06-01',
      buildings: null,
      noWorkSeenBefore: true
    });
  });

  it('compares the ground only between readings of the same buildings or the whole site', () => {
    const before = [
      naip('2018-06-01', 'old-building', 'not-seen', { claim: 'a18', buildings: ['a'] }),
      naip('2019-06-01', 'bare', 'not-seen', { claim: 'b19', buildings: ['b'] })
    ];
    const none = siteEvents(before, [], ['a', 'b'], table);
    expect(of(none.events, 'old-building-gone')).toEqual([]);
    const gone = siteEvents(
      [...before, naip('2020-06-01', 'bare', 'not-seen', { claim: 'a20', buildings: ['a'] })],
      [],
      ['a', 'b'],
      table
    );
    expect(one(gone.events, 'old-building-gone')).toEqual({
      event: 'old-building-gone',
      by: 'a20',
      after: 'a18',
      buildings: null
    });
  });

  it("takes a whole-site reading with no structure as a building's structure's earlier end", () => {
    const readings = [
      naip('2018-06-01', 'bare', 'not-seen', { claim: 'site18' }),
      naip('2020-06-01', 'structure-unfinished', 'seen', { claim: 'a20', buildings: ['a'] })
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(of(events, 'structure-seen')).toEqual([
      { event: 'structure-seen', by: 'a20', after: 'site18', buildings: ['a'] }
    ]);
  });

  it('resumes a stop at the work seen on a rising structure', () => {
    const readings = [
      naip('2014-06-01', 'overgrown', 'not-seen'),
      naip('2016-06-01', 'bare', 'seen'),
      naip('2018-06-01', 'bare', 'not-seen'),
      naip('2020-06-01', 'bare', 'not-seen'),
      naip('2022-06-01', 'structure-unfinished', 'seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(events.filter((e) => e.event === 'work-stopped' || e.event === 'work-resumed')).toEqual([
      { event: 'work-stopped', by: 'naip:2018-06-01', after: 'naip:2016-06-01', buildings: null },
      { event: 'work-resumed', by: 'naip:2022-06-01', after: 'naip:2020-06-01', buildings: null }
    ]);
  });

  it('resumes a stop at a structure first seen idle, which opens the next stop', () => {
    const readings = [
      naip('2014-06-01', 'overgrown', 'not-seen'),
      naip('2016-06-01', 'bare', 'seen'),
      naip('2018-06-01', 'bare', 'not-seen'),
      naip('2020-06-01', 'bare', 'not-seen'),
      naip('2022-06-01', 'structure-unfinished', 'not-seen'),
      naip('2024-06-01', 'structure-unfinished', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(events.filter((e) => e.event === 'work-stopped' || e.event === 'work-resumed')).toEqual([
      { event: 'work-stopped', by: 'naip:2018-06-01', after: 'naip:2016-06-01', buildings: null },
      { event: 'work-resumed', by: 'naip:2022-06-01', after: 'naip:2020-06-01', buildings: null },
      { event: 'work-stopped', by: 'naip:2022-06-01', after: 'naip:2020-06-01', buildings: null }
    ]);
  });

  it('stops a building left idle while another rises', () => {
    const readings = [
      naip('2016-06-01', 'bare', 'seen', { claim: 'site16' }),
      naip('2018-06-01', 'structure-unfinished', 'seen', { claim: 'a18', buildings: ['a'] }),
      naip('2018-06-01', 'bare', 'not-seen', { claim: 'b18', buildings: ['b'] }),
      naip('2020-06-01', 'structure-unfinished', 'seen', { claim: 'a20', buildings: ['a'] }),
      naip('2020-06-01', 'bare', 'not-seen', { claim: 'b20', buildings: ['b'] }),
      naip('2022-06-01', 'structure-unfinished', 'seen', { claim: 'a22', buildings: ['a'] }),
      naip('2022-06-01', 'bare', 'not-seen', { claim: 'b22', buildings: ['b'] })
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(of(events, 'work-stopped')).toEqual([
      { event: 'work-stopped', by: 'b18', after: 'site16', buildings: ['b'] }
    ]);
    expect(of(events, 'work-resumed')).toEqual([]);
  });

  it('gives one stop for the whole site when every building is idle on whole-site readings', () => {
    const readings = [
      naip('2016-06-01', 'bare', 'seen'),
      naip('2018-06-01', 'bare', 'not-seen'),
      naip('2020-06-01', 'bare', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(of(events, 'work-stopped')).toEqual([
      { event: 'work-stopped', by: 'naip:2018-06-01', after: 'naip:2016-06-01', buildings: null }
    ]);
  });

  it('gives no clearing once work has been seen', () => {
    const readings = [
      naip('2020-06-01', 'bare', 'seen'),
      reading('2020-09-01', 'google-earth', 'overgrown', 'not-seen'),
      reading('2021-03-01', 'google-earth', 'overgrown', 'not-seen'),
      naip('2022-06-01', 'bare', 'seen')
    ];
    const { events } = siteEvents(readings, [], ['b1'], table);
    expect(of(events, 'site-cleared')).toEqual([]);
    expect(one(events, 'work-resumed').by).toBe('naip:2022-06-01');
  });

  it('ignores a whole-site pass with no structure for a building once its own is seen', () => {
    const readings = [
      naip('2016-06-01', 'bare', 'seen', { claim: 'site16' }),
      naip('2018-06-01', 'structure-unfinished', 'seen', { claim: 'a18', buildings: ['a'] }),
      reading('2019-01-10', 'google-earth', 'overgrown', 'not-seen'),
      reading('2019-09-10', 'google-earth', 'overgrown', 'not-seen'),
      naip('2020-06-01', 'structure-unfinished', 'seen', { claim: 'a20', buildings: ['a'] })
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(of(events, 'work-stopped')).toEqual([
      {
        event: 'work-stopped',
        by: 'google-earth:2019-01-10',
        after: 'site16',
        buildings: ['b']
      }
    ]);
    expect(of(events, 'work-resumed')).toEqual([]);
  });

  it("never takes a building's stop's earlier end from an image naming only others", () => {
    const readings = [
      naip('2014-06-01', 'overgrown', 'not-seen', { claim: 'a14', buildings: ['a'] }),
      naip('2016-06-01', 'bare', 'not-seen', { claim: 'a16', buildings: ['a'] }),
      naip('2018-06-01', 'bare', 'not-seen', { claim: 'b18', buildings: ['b'] }),
      naip('2020-06-01', 'bare', 'not-seen', { claim: 'b20', buildings: ['b'] })
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(of(events, 'work-stopped')).toEqual([
      { event: 'work-stopped', by: 'b18', after: null, buildings: ['b'], noWorkSeenBefore: true }
    ]);
  });

  it("takes a building's finish's earlier end from its structure, not a later site pass", () => {
    const readings = [
      naip('2016-06-01', 'bare', 'seen', { claim: 'site16' }),
      naip('2018-06-01', 'structure-unfinished', 'seen', { claim: 'a18', buildings: ['a'] }),
      satellite('2019-01-10', 'bare'),
      naip('2020-06-01', 'finished-building', 'not-seen', { claim: 'a20', buildings: ['a'] })
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(one(events, 'finished-seen')).toEqual({
      event: 'finished-seen',
      by: 'a20',
      after: 'a18',
      buildings: ['a']
    });
  });

  it('gives each building its own work seen from the readings that name it or none', () => {
    const readings = [
      naip('2018-06-01', 'bare', 'not-seen', { claim: 'site18' }),
      naip('2019-06-01', 'bare', 'not-seen', { claim: 'a19', buildings: ['a'] }),
      naip('2020-06-01', 'bare', 'seen', { claim: 'a20', buildings: ['a'] }),
      naip('2022-06-01', 'bare', 'seen', { claim: 'b22', buildings: ['b'] })
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(of(events, 'work-seen')).toEqual([
      { event: 'work-seen', by: 'a20', after: 'a19', buildings: ['a'] },
      { event: 'work-seen', by: 'b22', after: 'site18', buildings: ['b'] }
    ]);
    expect(of(events, 'work-stopped')).toEqual([]);
  });

  it('takes a whole-site structure as work seen, on a site of several, only with work seen', () => {
    const idle = siteEvents(
      [
        naip('2016-06-01', 'bare', 'not-seen'),
        naip('2018-06-01', 'structure-unfinished', 'not-seen')
      ],
      [],
      ['a', 'b'],
      table
    );
    expect(of(idle.events, 'work-seen')).toEqual([]);
    const busy = siteEvents(
      [naip('2016-06-01', 'bare', 'not-seen'), naip('2018-06-01', 'structure-unfinished', 'seen')],
      [],
      ['a', 'b'],
      table
    );
    expect(of(busy.events, 'work-seen')).toEqual([
      { event: 'work-seen', by: 'naip:2018-06-01', after: 'naip:2016-06-01', buildings: null }
    ]);
    expect(of(busy.events, 'structure-seen')).toEqual([]);
  });

  it('gives one work seen of the site for a whole-site reading with work seen', () => {
    const readings = [
      naip('2016-06-01', 'bare', 'not-seen'),
      naip('2018-06-01', 'bare', 'seen'),
      naip('2020-06-01', 'structure-unfinished', 'seen', { claim: 'a20', buildings: ['a'] })
    ];
    const { events } = siteEvents(readings, [], ['a', 'b'], table);
    expect(of(events, 'work-seen')).toEqual([
      { event: 'work-seen', by: 'naip:2018-06-01', after: 'naip:2016-06-01', buildings: null }
    ]);
  });

  it("never ends a building's scan at a whole-site finished reading on a site of several", () => {
    const readings = [
      naip('2014-06-01', 'overgrown', 'not-seen'),
      naip('2016-06-01', 'bare', 'not-seen'),
      naip('2018-06-01', 'finished-building', 'seen', { claim: 'ws18' }),
      naip('2019-06-01', 'bare', 'not-seen', { claim: 'b19', buildings: ['2'] }),
      naip('2020-06-01', 'bare', 'not-seen', { claim: 'b20', buildings: ['2'] }),
      naip('2021-06-01', 'bare', 'not-seen', { claim: 'b21', buildings: ['2'] })
    ];
    const { events } = siteEvents(readings, [], ['1', '2'], table);
    expect(of(events, 'work-stopped')).toEqual([
      { event: 'work-stopped', by: 'b19', after: 'ws18', buildings: ['2'] }
    ]);
    expect(one(events, 'work-seen')).toMatchObject({ by: 'ws18', buildings: null });
    expect(of(events, 'finished-seen')).toEqual([]);
  });

  it('reads a site with no building named as one unnamed building', () => {
    const readings = [
      naip('2014-06-01', 'overgrown', 'not-seen'),
      naip('2016-06-01', 'bare', 'seen'),
      naip('2018-06-01', 'structure-unfinished', 'seen'),
      naip('2020-06-01', 'finished-building', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], [], table);
    expect(events).toEqual([
      { event: 'site-cleared', by: 'naip:2016-06-01', after: 'naip:2014-06-01', buildings: null },
      { event: 'work-seen', by: 'naip:2016-06-01', after: 'naip:2014-06-01', buildings: null },
      { event: 'structure-seen', by: 'naip:2018-06-01', after: 'naip:2016-06-01', buildings: null },
      { event: 'finished-seen', by: 'naip:2020-06-01', after: 'naip:2018-06-01', buildings: null }
    ]);
  });
});

describe('siteEvents, a range needs two dates (R17)', () => {
  /** Every event's earlier end is from a strictly earlier date than its later end, or none. */
  const strictlyEarlier = (readings: SiteReading[], events: SiteEvent[]) => {
    const raw = new Map(readings.map((r) => [r.claim, r.rawWhen as string]));
    for (const e of events)
      if (e.after !== null)
        expect((raw.get(e.after) as string) < (raw.get(e.by) as string)).toBe(true);
  };

  it('bounds no event by a reading of the same month or year from another source', () => {
    for (const when of ['2021-05', '2021']) {
      const readings = [
        reading(when, 'google-earth', 'bare', 'not-seen'),
        reading(when, 'street-view', 'structure-unfinished', 'seen')
      ];
      const { events } = siteEvents(readings, [], ['A'], table);
      expect(one(events, 'work-seen').after).toBeNull();
      expect(one(events, 'structure-seen').after).toBeNull();
      strictlyEarlier(readings, events);
    }
  });

  it('bounds no event of a site of two by the whole-site reading of the same image', () => {
    const readings = [
      naip('2018-06-01', 'bare', 'not-seen', { claim: 'n18' }),
      naip('2020-06-01', 'bare', 'not-seen', { claim: 'n20-0site' }),
      naip('2020-06-01', 'structure-unfinished', 'seen', { claim: 'n20-a', buildings: ['A'] }),
      naip('2022-06-01', 'bare', 'not-seen', { claim: 'n22-site' })
    ];
    const { events } = siteEvents(readings, [], ['A', 'B'], table);
    strictlyEarlier(readings, events);
    const work = of(events, 'work-seen').find((e) => e.by === 'n20-a');
    expect(work?.after).toBe('n18');
    expect(one(events, 'structure-seen')).toMatchObject({ by: 'n20-a', after: 'n18' });
  });

  it('gives no ground change between two sources of one day that disagree', () => {
    const readings = [
      naip('2020-06-01', 'overgrown', 'not-seen'),
      reading('2020-06-01', 'google-earth', 'bare', 'not-seen'),
      reading('2020-06-01', 'street-view', 'old-building', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['A'], table);
    expect(events).toEqual([]);
  });

  it('takes the last reading of an earlier date as the earlier end, past same-date ones', () => {
    const readings = [
      naip('2018-06-01', 'overgrown', 'not-seen'),
      naip('2020-06-01', 'bare', 'not-seen'),
      reading('2020-06-01', 'google-earth', 'overgrown', 'not-seen'),
      reading('2020-06-01', 'street-view', 'bare', 'not-seen')
    ];
    const { events } = siteEvents(readings, [], ['A'], table);
    strictlyEarlier(readings, events);
    expect(one(events, 'site-cleared')).toMatchObject({
      by: 'naip:2020-06-01',
      after: 'naip:2018-06-01'
    });
  });
});
