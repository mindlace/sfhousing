import { describe, expect, it } from 'vitest';
import type { Ground, ImageSource, Work } from '../imagery/files';
import type { DerivedItem, When } from '../lib/claim';
import type { SiteDocumentClaim, SiteReading } from './imagery';
import {
  againstPermit,
  imageryItems,
  type ImagerySiteInput,
  type PartnerCheckClaim
} from './imagery-items';
import type { HistoryEvent } from './kinds';
import type { ThingHistory } from './resolve';
import type { ImageryTable } from './rules';
import type { ThingState } from './thing';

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

const whenOf = (raw: string): When =>
  raw.length === 10 ? { day: raw } : { year: Number(raw.slice(0, 4)) };

/** A NAIP reading whose claim id is `naip:<rawWhen>` unless one is given. */
function naip(
  rawWhen: string,
  ground: Ground,
  work: Work,
  extra: { claim?: string; buildings?: string[] | null; source?: ImageSource } = {}
): SiteReading {
  const source = extra.source ?? 'naip';
  return {
    claim: extra.claim ?? `${source}:${rawWhen}`,
    when: whenOf(rawWhen),
    rawWhen,
    source,
    ground,
    work,
    buildings: extra.buildings ?? null
  };
}

/** A thing's history with only what imageryItems reads: its key, kind, state, lots and events. */
function history(
  key: string,
  o: {
    state?: ThingState;
    kind?: 'building' | 'demolition';
    lots?: string[];
    events?: [HistoryEvent, string][];
  } = {}
): ThingHistory {
  const [type, id] = key.split(':');
  return {
    entry: {
      key,
      subject: { type: type as 'permit', id },
      kind: o.kind ?? 'building',
      lots: o.lots ?? ['0001001'],
      unmatchedLots: [],
      state: o.state ?? 'open',
      endedHow: null,
      contradicted: null,
      firstHeardOf: null,
      lastHeardOf: null,
      values: {},
      unused: new Map(),
      from: [`c-${id}`]
    },
    events: (o.events ?? []).map(([event, raw]) => ({
      id: `event#${key}:${event}`,
      thing: key,
      event,
      when: whenOf(raw),
      picked: `c-${id}-${event}`,
      support: 'single',
      measures: ['permit-desk'],
      from: [`c-${id}-${event}`],
      claimed: [{ claim: `c-${id}-${event}`, day: raw }],
      rule: { id: `history/events/building/${event}`, version: 1 },
      how: null
    })),
    figures: []
  };
}

function site(o: Partial<ImagerySiteInput> & { buildings: string[] }): ImagerySiteInput {
  return {
    site: '0001001',
    lots: ['0001001'],
    readings: [],
    documents: [],
    checks: [],
    elsewhere: [],
    ...o
  };
}

const run = (sites: ImagerySiteInput[], histories: ThingHistory[]) =>
  imageryItems({
    sites,
    histories: new Map(histories.map((h) => [h.entry.key, h])),
    table
  });

const itemsOf = (items: DerivedItem[], thing: string) =>
  items.filter((i) => i.about.id === thing.split(':')[1]);
const eventsOf = (items: DerivedItem[], thing: string) =>
  itemsOf(items, thing).map((i) => i.values.event);
const siteValue = (items: DerivedItem[], key: string): unknown => JSON.parse(items[0].values[key]);

/** Every day, month or year text in the items is one the input gave. */
function onlyGivenDays(items: DerivedItem[], given: string[]) {
  const text = JSON.stringify(items);
  const found = text.match(/\d{4}-\d{2}(-\d{2})?/g) ?? [];
  for (const day of found) expect(given).toContain(day);
}

describe('againstPermit', () => {
  const thirtyOne = 'marks a work-began day 31 days before the range agreeing and 32 days before';
  it(`${thirtyOne} conflicting`, () => {
    const after = '2022-03-01';
    const by = '2022-05-18';
    expect(againstPermit('2022-01-29', after, by, 31)).toBe('agrees');
    expect(againstPermit('2022-01-28', after, by, 31)).toBe('conflicts');
    expect(againstPermit('2022-06-18', after, by, 31)).toBe('agrees');
    expect(againstPermit('2022-06-19', after, by, 31)).toBe('conflicts');
    expect(againstPermit('2010-01-01', null, by, 31)).toBe('agrees');
    expect(againstPermit(null, after, by, 31)).toBe('no-permit-day');
  });

  it('compares a month or a year as its span of days', () => {
    expect(againstPermit('2022-12-20', '2021-06-01', '2022-03', 31)).toBe('conflicts');
    expect(againstPermit('2022-05-01', '2021-06-01', '2022-03', 31)).toBe('agrees');
    expect(againstPermit('2022-05-02', '2021-06-01', '2022-03', 31)).toBe('conflicts');
    expect(againstPermit('2019-11-30', '2018-06-01', '2019-04', 31)).toBe('conflicts');
    expect(againstPermit('2021-12-15', '2022', '2022-06-01', 31)).toBe('agrees');
    expect(againstPermit('2021-11-15', '2022', '2022-06-01', 31)).toBe('conflicts');
    expect(againstPermit('2022-01-02', '2022-11', '2023-01-01', 31)).toBe('conflicts');
    expect(againstPermit('2022', '2021-12-01', '2022-02-01', 31)).toBe('agrees');
    expect(againstPermit('2023', '2021-12-01', '2022', 31)).toBe('agrees');
    expect(againstPermit('2024', '2021-12-01', '2022', 31)).toBe('conflicts');
    expect(againstPermit('2022-12-31', '2022', '2023-01-02', 31)).toBe('agrees');
  });
});

describe('imageryItems', () => {
  it('gives clearing and a stop with no structure to every unfinished building on the site', () => {
    const readings = [
      naip('2018-06-01', 'overgrown', 'not-seen'),
      naip('2020-06-01', 'bare', 'not-seen'),
      naip('2022-06-01', 'bare', 'not-seen')
    ];
    const buildings = ['permit:1', 'permit:2', 'permit:3'];
    const { siteItems, eventItems, counts } = run(
      [site({ buildings, readings })],
      [
        history('permit:1'),
        history('permit:2'),
        history('permit:3', { state: 'delivered', events: [['first-certificate', '2019-03-01']] })
      ]
    );
    for (const thing of ['permit:1', 'permit:2'])
      expect(eventsOf(eventItems, thing)).toEqual(['site-cleared', 'work-stopped']);
    expect(eventsOf(eventItems, 'permit:3')).toEqual([]);
    for (const stop of eventItems.filter((i) => i.values.event === 'work-stopped'))
      expect(stop.values.noWorkSeenBefore).toBe('true');
    expect(counts.stopsNoWorkSeenBefore).toBe(1);
    const cleared = eventItems.find(
      (i) => i.id === 'imagery-event#permit:1:site-cleared:2020-06-01'
    );
    expect(cleared).toMatchObject({
      origin: 'derived',
      about: { type: 'permit', id: '1' },
      event: 'history-event',
      when: { day: '2020-06-01' },
      rawWhen: '2020-06-01',
      rule: { id: 'history/imagery/site-cleared', version: 1 },
      from: ['naip:2020-06-01', 'naip:2018-06-01'],
      values: { event: 'site-cleared', after: '2018-06-01', site: '0001001' }
    });
    expect(cleared?.values.againstPermit).toBeUndefined();
    expect(siteItems).toHaveLength(1);
    expect(siteItems[0]).toMatchObject({
      id: 'imagery#0001001',
      about: { type: 'lot', id: '0001001' },
      event: 'history-imagery',
      when: null,
      rule: { id: 'history/imagery/site', version: 1 },
      from: readings.map((r) => r.claim)
    });
    expect(siteValue(siteItems, 'events')).toEqual([
      { event: 'site-cleared', by: 'naip:2020-06-01', after: 'naip:2018-06-01', buildings: null },
      {
        event: 'work-stopped',
        by: 'naip:2020-06-01',
        after: 'naip:2018-06-01',
        buildings: null,
        noWorkSeenBefore: true
      }
    ]);
    expect(siteValue(siteItems, 'order')).toEqual(
      readings.map((r) => ({
        claim: r.claim,
        when: r.rawWhen,
        source: 'naip',
        ground: r.ground,
        work: r.work,
        buildings: null
      }))
    );
    expect(siteItems[0].values.buildings).toBe('permit:1,permit:2,permit:3');
    expect(counts.events['site-cleared']).toBe(1);
    expect(counts.events['work-stopped']).toBe(1);
    expect(counts).toMatchObject({ sites: 1, readings: 3, bySource: { naip: 3 } });
    onlyGivenDays(
      [...siteItems, ...eventItems],
      [...readings.map((r) => r.rawWhen as string), '2019-03-01']
    );
  });

  it('gives a structure only to the building the reading names, or to the only one', () => {
    const named = run(
      [
        site({
          buildings: ['permit:1', 'permit:2'],
          readings: [
            naip('2016-06-01', 'bare', 'seen'),
            naip('2018-06-01', 'structure-unfinished', 'seen', { claim: 'r2', buildings: ['2'] })
          ]
        })
      ],
      [history('permit:1'), history('permit:2')]
    );
    expect(eventsOf(named.eventItems, 'permit:1')).toEqual(['work-seen']);
    expect(eventsOf(named.eventItems, 'permit:2')).toEqual(['work-seen', 'structure-seen']);
    expect(siteValue(named.siteItems, 'events')).toContainEqual({
      event: 'structure-seen',
      by: 'r2',
      after: 'naip:2016-06-01',
      buildings: ['permit:2']
    });
    const only = run(
      [
        site({
          buildings: ['permit:1'],
          readings: [
            naip('2016-06-01', 'bare', 'seen'),
            naip('2018-06-01', 'structure-unfinished', 'seen')
          ]
        })
      ],
      [history('permit:1')]
    );
    expect(eventsOf(only.eventItems, 'permit:1')).toEqual(['work-seen', 'structure-seen']);
  });

  it(
    'changes no building for a structure reading that names none on a site of two, ' +
      'and lists it',
    () => {
      const { siteItems, eventItems, counts } = run(
        [
          site({
            buildings: ['permit:1', 'permit:2'],
            readings: [
              naip('2016-06-01', 'bare', 'seen'),
              naip('2018-06-01', 'structure-unfinished', 'not-seen', { claim: 'which' })
            ]
          })
        ],
        [history('permit:1'), history('permit:2')]
      );
      expect(eventsOf(eventItems, 'permit:1')).toEqual(['work-seen']);
      expect(eventsOf(eventItems, 'permit:2')).toEqual(['work-seen']);
      expect(eventItems.some((i) => i.from.includes('which'))).toBe(false);
      expect(siteValue(siteItems, 'unassigned')).toEqual(['which']);
      expect(counts.unassigned).toBe(1);
    }
  );

  it(
    'marks a work-began day 31 days before the range agreeing and 32 days before ' +
      'conflicting, and keeps both',
    () => {
      const readings = [naip('2022-03-01', 'bare', 'not-seen'), naip('2022-05-18', 'bare', 'seen')];
      const { eventItems, counts } = run(
        [site({ buildings: ['permit:1', 'permit:2', 'permit:3'], readings })],
        [
          history('permit:1', { events: [['work-began', '2022-01-29']] }),
          history('permit:2', { events: [['work-began', '2022-01-28']] }),
          history('permit:3')
        ]
      );
      const seen = (thing: string) =>
        eventItems.find((i) => i.about.id === thing && i.values.event === 'work-seen');
      expect(seen('1')).toMatchObject({
        when: { day: '2022-05-18' },
        values: { after: '2022-03-01', againstPermit: 'agrees', permitDay: '2022-01-29' }
      });
      expect(seen('2')).toMatchObject({
        when: { day: '2022-05-18' },
        values: { after: '2022-03-01', againstPermit: 'conflicts', permitDay: '2022-01-28' }
      });
      expect(seen('3')?.values.againstPermit).toBe('no-permit-day');
      expect(seen('3')?.values.permitDay).toBeUndefined();
      expect(counts.againstPermit).toEqual({ agrees: 1, conflicts: 1, noPermitDay: 1 });
    }
  );

  it(
    'lists a building finished on images that the City has not delivered, ' +
      'and leaves its state open',
    () => {
      const histories = [history('permit:1')];
      const before = structuredClone(histories);
      const { siteItems, eventItems, counts } = run(
        [
          site({
            buildings: ['permit:1'],
            readings: [
              naip('2016-06-01', 'bare', 'seen'),
              naip('2018-06-01', 'structure-unfinished', 'seen'),
              naip('2020-06-01', 'finished-building', 'not-seen')
            ]
          })
        ],
        histories
      );
      expect(histories).toEqual(before);
      expect(histories[0].entry.state).toBe('open');
      expect([...siteItems, ...eventItems].some((i) => i.event === 'history-thing')).toBe(false);
      expect(eventsOf(eventItems, 'permit:1')).toEqual([
        'work-seen',
        'structure-seen',
        'finished-seen'
      ]);
      const finished = eventItems.find((i) => i.values.event === 'finished-seen');
      expect(finished?.values.againstPermit).toBe('no-permit-day');
      expect(siteValue(siteItems, 'finishedNotDelivered')).toEqual(['permit:1']);
      expect(counts.finishedNotDelivered).toBe(1);
      const delivered = run(
        [
          site({
            buildings: ['permit:1'],
            readings: [naip('2020-06-01', 'finished-building', 'not-seen')]
          })
        ],
        [history('permit:1', { state: 'delivered', events: [['first-certificate', '2020-07-01']] })]
      );
      expect(siteValue(delivered.siteItems, 'finishedNotDelivered')).toEqual([]);
    }
  );

  it("compares the partner's verdicts and lists each difference", () => {
    const check = (claim: string, thing: string, verdict: PartnerCheckClaim['verdict']) => ({
      claim,
      thing,
      verdict,
      restsOn: 'images',
      lots: ['0001001']
    });
    const read = site({
      buildings: ['permit:1'],
      readings: [naip('2018-06-01', 'bare', 'seen'), naip('2020-06-01', 'bare', 'seen')],
      checks: [
        check('v1', 'permit:1', 'complete'),
        check('v2', 'case:2015-000001PRJ', 'dead'),
        check('v3', 'permit:1', 'unknown')
      ]
    });
    const unread = site({
      site: '0002001',
      lots: ['0002001'],
      buildings: ['permit:9'],
      checks: [{ ...check('v4', 'permit:9', 'complete'), lots: ['0002001'] }]
    });
    const { siteItems, counts } = run([read, unread], [history('permit:1'), history('permit:9')]);
    expect(siteValue([siteItems[0]], 'partner')).toEqual([
      {
        thing: 'permit:1',
        verdict: 'complete',
        restsOn: 'images',
        outcome: 'differs',
        why: 'no-finished-image'
      },
      {
        thing: 'case:2015-000001PRJ',
        verdict: 'dead',
        restsOn: 'images',
        outcome: 'agrees',
        why: 'no-finished-image'
      },
      {
        thing: 'permit:1',
        verdict: 'unknown',
        restsOn: 'images',
        outcome: 'not-compared',
        why: 'unknown'
      }
    ]);
    expect(siteValue([siteItems[1]], 'partner')).toEqual([
      {
        thing: 'permit:9',
        verdict: 'complete',
        restsOn: 'images',
        outcome: 'not-compared',
        why: 'no-site'
      }
    ]);
    expect(siteItems[0].from).toEqual(['naip:2018-06-01', 'naip:2020-06-01', 'v1', 'v2', 'v3']);
    expect(counts.partner).toEqual({ agrees: 1, differs: 1, notCompared: 2 });
  });

  it("holds a demolition's completed day on the site's lots against old-building-gone", () => {
    const { siteItems } = run(
      [
        site({
          buildings: ['permit:1'],
          readings: [
            naip('2016-06-01', 'old-building', 'not-seen'),
            naip('2018-06-01', 'bare', 'not-seen')
          ]
        })
      ],
      [
        history('permit:1'),
        history('permit:5', { kind: 'demolition', events: [['permit-completed', '2019-12-01']] }),
        history('permit:6', { kind: 'demolition', lots: ['0009009'] })
      ]
    );
    expect(siteValue(siteItems, 'demolitionAgainst')).toEqual([
      { thing: 'permit:5', permitDay: '2019-12-01', outcome: 'conflicts' }
    ]);
  });

  it('keeps apart the ids of two events of one kind for one building on one day', () => {
    const paused = (claim: string): SiteDocumentClaim => ({
      claim,
      when: { day: '2021-04-01' },
      rawWhen: '2021-04-01',
      stated: 'paused',
      buildings: null
    });
    const { eventItems } = run(
      [site({ buildings: ['permit:1'], documents: [paused('d1'), paused('d2')] })],
      [history('permit:1')]
    );
    expect(eventItems.map((i) => i.id)).toEqual([
      'imagery-event#permit:1:pause-stated:2021-04-01:d1',
      'imagery-event#permit:1:pause-stated:2021-04-01:d2'
    ]);
    expect(eventItems[0]).toMatchObject({ from: ['d1'], when: { day: '2021-04-01' } });
    expect(eventItems[0].values.after).toBeUndefined();
  });

  it('gives no event to a building finished on images or by the City before the event', () => {
    const paused = (claim: string, day: string): SiteDocumentClaim => ({
      claim,
      when: { day },
      rawWhen: day,
      stated: 'paused',
      buildings: null
    });
    const { eventItems } = run(
      [
        site({
          buildings: ['permit:1', 'permit:2'],
          readings: [
            naip('2016-06-01', 'bare', 'seen'),
            naip('2018-06-01', 'finished-building', 'not-seen', { claim: 'f1', buildings: ['1'] }),
            naip('2019-06-01', 'bare', 'not-seen'),
            naip('2020-06-01', 'bare', 'not-seen')
          ],
          documents: [paused('d17', '2017-01-01'), paused('d19', '2019-10-01')]
        })
      ],
      [history('permit:1'), history('permit:2', { events: [['permit-completed', '2019-08-01']] })]
    );
    expect(eventsOf(eventItems, 'permit:1')).toEqual([
      'work-seen',
      'pause-stated',
      'structure-seen',
      'finished-seen'
    ]);
    expect(eventsOf(eventItems, 'permit:2')).toEqual(['work-seen', 'pause-stated', 'work-stopped']);
  });

  it("never gives a building another building's work seen", () => {
    const { eventItems, siteItems } = run(
      [
        site({
          buildings: ['permit:1', 'permit:2'],
          readings: [
            naip('2018-06-01', 'bare', 'not-seen'),
            naip('2020-06-01', 'bare', 'seen', { claim: 'a20', buildings: ['1'] }),
            naip('2022-06-01', 'bare', 'seen', { claim: 'b22', buildings: ['2'] }),
            naip('2023-06-01', 'structure-unfinished', 'not-seen', { claim: 'which' })
          ]
        })
      ],
      [history('permit:1'), history('permit:2')]
    );
    const seen = (thing: string) =>
      eventItems.filter((i) => i.about.id === thing && i.values.event === 'work-seen');
    expect(seen('1').map((i) => i.rawWhen)).toEqual(['2020-06-01']);
    expect(seen('2').map((i) => i.rawWhen)).toEqual(['2022-06-01']);
    expect(itemsOf(eventItems, 'permit:2').some((i) => i.from.includes('a20'))).toBe(false);
    expect(siteValue(siteItems, 'unassigned')).toEqual(['which']);
  });

  it('holds a month-only later image to the permit by its days', () => {
    const month = (raw: string, ground: Ground, work: Work) =>
      naip(raw, ground, work, { source: 'street-view' });
    const started = run(
      [
        site({
          buildings: ['permit:1'],
          readings: [naip('2021-06-01', 'bare', 'not-seen'), month('2022-03', 'bare', 'seen')]
        })
      ],
      [history('permit:1', { events: [['work-began', '2022-12-20']] })]
    );
    const seen = started.eventItems.find((i) => i.values.event === 'work-seen');
    expect(seen).toMatchObject({
      when: { year: 2022 },
      rawWhen: '2022-03',
      values: { againstPermit: 'conflicts', permitDay: '2022-12-20' }
    });
    const finished = run(
      [
        site({
          buildings: ['permit:1'],
          readings: [
            naip('2018-06-01', 'structure-unfinished', 'seen'),
            month('2019-04', 'finished-building', 'not-seen')
          ]
        })
      ],
      [history('permit:1', { events: [['first-certificate', '2019-11-30']] })]
    );
    const done = finished.eventItems.find((i) => i.values.event === 'finished-seen');
    expect(done?.values.againstPermit).toBe('conflicts');
  });

  it("holds a verdict on no building of the site to the buildings on the check's lots", () => {
    const readings = [
      naip('2016-06-01', 'bare', 'seen'),
      naip('2018-06-01', 'structure-unfinished', 'seen', { claim: 'a18', buildings: ['1'] }),
      naip('2020-06-01', 'finished-building', 'not-seen', { claim: 'a20', buildings: ['1'] }),
      naip('2020-06-01', 'structure-unfinished', 'not-seen', { claim: 'b20', buildings: ['2'] })
    ];
    const check = (claim: string, verdict: PartnerCheckClaim['verdict'], lots: string[]) => ({
      claim,
      thing: 'case:2015-000001PRJ',
      verdict,
      restsOn: 'images',
      lots
    });
    const { siteItems } = run(
      [
        site({
          lots: ['0001001', '0001002'],
          buildings: ['permit:1', 'permit:2'],
          readings,
          checks: [
            check('v1', 'complete', ['0001001', '0001002']),
            check('v2', 'complete', ['0001001']),
            check('v3', 'dead', ['0009009'])
          ]
        })
      ],
      [history('permit:1', { lots: ['0001001'] }), history('permit:2', { lots: ['0001002'] })]
    );
    const outcomes = (siteValue(siteItems, 'partner') as { outcome: string }[]).map(
      (p) => p.outcome
    );
    expect(outcomes).toEqual(['differs', 'agrees', 'differs']);
  });

  it('reads a site with no building thing as one unnamed building and gives no event items', () => {
    const verdict = (claim: string, v: PartnerCheckClaim['verdict']) => ({
      claim,
      thing: 'case:2015-000001PRJ',
      verdict: v,
      restsOn: 'images',
      lots: ['0001001']
    });
    const { siteItems, eventItems } = run(
      [
        site({
          buildings: [],
          readings: [
            naip('2014-06-01', 'overgrown', 'not-seen'),
            naip('2016-06-01', 'bare', 'seen'),
            naip('2018-06-01', 'finished-building', 'not-seen')
          ],
          checks: [verdict('v1', 'complete'), verdict('v2', 'dead')]
        })
      ],
      []
    );
    expect(eventItems).toEqual([]);
    const events = siteValue(siteItems, 'events') as { event: string; buildings: null }[];
    expect(events.map((e) => [e.event, e.buildings])).toEqual([
      ['site-cleared', null],
      ['work-seen', null],
      ['structure-seen', null],
      ['finished-seen', null]
    ]);
    const outcomes = (siteValue(siteItems, 'partner') as { outcome: string }[]).map(
      (p) => p.outcome
    );
    expect(outcomes).toEqual(['agrees', 'differs']);
  });

  it('gives no event and no comparison to a building the site file says stands elsewhere', () => {
    const elsewhere = [{ building: 'permit:2', why: 'filed on the parent lot 0001000' }];
    const readings = [
      naip('2016-06-01', 'overgrown', 'not-seen'),
      naip('2018-06-01', 'bare', 'seen'),
      naip('2020-06-01', 'finished-building', 'not-seen')
    ];
    const checks = [
      {
        claim: 'v1',
        thing: 'permit:2',
        verdict: 'dead' as const,
        restsOn: 'images',
        lots: ['0001001']
      }
    ];
    const { siteItems, eventItems, counts } = run(
      [site({ buildings: ['permit:1', 'permit:2'], readings, checks, elsewhere })],
      [history('permit:1'), history('permit:2', { events: [['work-began', '2010-01-01']] })]
    );
    expect(eventsOf(eventItems, 'permit:2')).toEqual([]);
    expect(eventsOf(eventItems, 'permit:1')).toEqual([
      'site-cleared',
      'work-seen',
      'structure-seen',
      'finished-seen'
    ]);
    expect(siteValue(siteItems, 'elsewhere')).toEqual(elsewhere);
    expect(siteValue(siteItems, 'aboutElsewhere')).toEqual([]);
    expect(siteValue(siteItems, 'finishedNotDelivered')).toEqual(['permit:1']);
    expect(siteValue(siteItems, 'partner')).toEqual([
      {
        thing: 'permit:2',
        verdict: 'dead',
        restsOn: 'images',
        outcome: 'not-compared',
        why: 'elsewhere'
      }
    ]);
    expect(counts.againstPermit).toEqual({ agrees: 0, conflicts: 0, noPermitDay: 2 });

    // A site whose only building stands elsewhere keeps its own events and gives none.
    const alone = run(
      [site({ buildings: ['permit:2'], readings, elsewhere })],
      [history('permit:2')]
    );
    expect(alone.eventItems).toEqual([]);
    const events = siteValue(alone.siteItems, 'events') as { event: string; buildings: null }[];
    expect(events.map((e) => [e.event, e.buildings])).toEqual([
      ['site-cleared', null],
      ['work-seen', null],
      ['structure-seen', null],
      ['finished-seen', null]
    ]);
    expect(siteValue(alone.siteItems, 'finishedNotDelivered')).toEqual([]);
  });

  it('lists a reading that names only buildings standing elsewhere, and uses it for nothing', () => {
    const elsewhere = [{ building: 'permit:2', why: 'filed on the parent lot 0001000' }];
    const readings = [
      naip('2016-06-01', 'overgrown', 'not-seen'),
      naip('2018-06-01', 'bare', 'seen', { buildings: ['permit:2'] }),
      naip('2020-06-01', 'bare', 'not-seen')
    ];
    const { siteItems, eventItems } = run(
      [site({ buildings: ['permit:1', 'permit:2'], readings, elsewhere })],
      [history('permit:1'), history('permit:2')]
    );
    expect(siteValue(siteItems, 'aboutElsewhere')).toEqual(['naip:2018-06-01']);
    expect(eventsOf(eventItems, 'permit:1')).toEqual(['site-cleared']);
    expect(siteItems[0].from).toContain('naip:2018-06-01');
  });
});
