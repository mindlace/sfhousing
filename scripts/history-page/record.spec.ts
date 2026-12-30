import { describe, expect, it } from 'vitest';
import type { EvidenceManifest } from '../../reference/lib/evidence';
import { parseHistoryFile, type NewBuilding, type Thing } from '../../src/lib/history/file';
import { PANEL_BUCKETS, panelBucketOf, panelBuckets } from './panel';
import {
  buildRecord,
  checkProjectIds,
  cityCountsOf,
  projectNameOf,
  recordDateOf,
  RULER_START,
  selectThings,
  toThing
} from './record';
import {
  claimOf,
  eventItem,
  figureItem,
  imageEvent,
  imagerySite,
  projectItem,
  siteItem,
  subjectOf,
  testInput,
  thingItem
} from './test-input';

const RECORD_DATE = '2026-12-04';
const keysOf = (subjects: { type: string; id: string }[]) =>
  subjects.map((s) => `${s.type}:${s.id}`);

function building(o: Thing | null): NewBuilding {
  if (o === null || o.kind !== 'building') throw new Error(`not a building: ${o?.kind}`);
  return o;
}

describe('selecting things', () => {
  it("selects buildings, demolitions and alterations with today's lots and an event from 2005, and cases with homes applied for, building permit or not", () => {
    const input = testInput({
      items: [
        thingItem('permit:201501010001', 'building', { lots: '0001001' }),
        eventItem('permit:201501010001', 'permit-filed', '2015-01-01'),
        // No lot today: left out.
        thingItem('permit:201501010002', 'building'),
        eventItem('permit:201501010002', 'permit-filed', '2015-01-02'),
        thingItem('permit:201001010003', 'alteration', { lots: '0001002' }),
        eventItem('permit:201001010003', 'permit-completed', '2010-01-03'),
        thingItem('permit:201201010004', 'demolition', { lots: '0001003,0001004' }),
        eventItem('permit:201201010004', 'permit-issued', '2012-01-04'),
        // Every event before 2004: left out.
        thingItem('permit:200001010005', 'demolition', { lots: '0001005' }),
        eventItem('permit:200001010005', 'permit-completed', '2002-01-05'),
        // A reported year is not a day: left out.
        thingItem('permit:200001010006', 'building', { lots: '0001006' }),
        eventItem('permit:200001010006', 'permit-issued', '2000-01-06'),
        eventItem('permit:200001010006', 'reported', '2019', {
          id: 'event#permit:200001010006:reported:2019'
        }),
        // A case in the building's project, with homes applied for: kept, building permit or not.
        thingItem('case:2012-000007PRJ', 'planning-case', { lots: '0001001' }),
        eventItem('case:2012-000007PRJ', 'application-filed', '2012-02-07'),
        figureItem('case:2012-000007PRJ', 'application-filed', 'homesAppliedFor', 12),
        thingItem('case:2013-000008PRJ', 'planning-case', { lots: '0001007' }),
        eventItem('case:2013-000008PRJ', 'application-filed', '2013-02-08'),
        figureItem('case:2013-000008PRJ', 'application-filed', 'homesAppliedFor', 3),
        // A case with 0 homes applied for, and one with none recorded: left out.
        thingItem('case:2014-000009PRJ', 'planning-case', { lots: '0001008' }),
        eventItem('case:2014-000009PRJ', 'application-filed', '2014-02-09'),
        figureItem('case:2014-000009PRJ', 'application-filed', 'homesAppliedFor', 0),
        thingItem('case:2014-000010PRJ', 'planning-case', { lots: '0001009' }),
        eventItem('case:2014-000010PRJ', 'application-filed', '2014-02-10'),
        // Not a thing the page draws.
        thingItem('permit:201501010011', 'unresolved', { lots: '0001010' }),
        eventItem('permit:201501010011', 'permit-filed', '2015-01-11')
      ],
      members: { 'case:2012-000007PRJ': 'permit:201501010001' }
    });
    expect(keysOf(selectThings(input, RULER_START, RECORD_DATE))).toEqual([
      'case:2012-000007PRJ',
      'case:2013-000008PRJ',
      'permit:201001010003',
      'permit:201201010004',
      'permit:201501010001'
    ]);
  });

  it('keeps things delivered, demolished or altered in 2004, so the first 12 months are whole', () => {
    const input = testInput({
      items: [
        thingItem('permit:200301010001', 'building', { lots: '0001001', state: 'delivered' }),
        eventItem('permit:200301010001', 'first-certificate', '2004-03-01'),
        thingItem('permit:200301010002', 'demolition', { lots: '0001002' }),
        eventItem('permit:200301010002', 'permit-completed', '2004-12-31'),
        thingItem('permit:200301010003', 'alteration', { lots: '0001003' }),
        eventItem('permit:200301010003', 'permit-completed', '2004-01-01'),
        // Issued in 2004 and nothing since: not a completion, left out.
        thingItem('permit:200301010004', 'building', { lots: '0001004' }),
        eventItem('permit:200301010004', 'permit-issued', '2004-06-01'),
        // Completed in 2003: left out.
        thingItem('permit:200301010005', 'demolition', { lots: '0001005' }),
        eventItem('permit:200301010005', 'permit-completed', '2003-12-31')
      ]
    });
    expect(keysOf(selectThings(input, RULER_START, RECORD_DATE))).toEqual([
      'permit:200301010001',
      'permit:200301010002',
      'permit:200301010003'
    ]);
  });

  it('keeps a building finished before 2005 that a later building or demolition on its lot ends or follows', () => {
    const old = (key: string, day: string) => [
      thingItem(key, 'building', { lots: key.endsWith('1') ? '0001001' : '0001002' }),
      eventItem(key, 'first-certificate', day)
    ];
    const input = testInput({
      items: [
        // On 0001001: an old building, then a new one in 2015.
        ...old('permit:199001010001', '1992-05-01'),
        thingItem('permit:201501010003', 'building', { lots: '0001001' }),
        eventItem('permit:201501010003', 'permit-filed', '2015-01-03'),
        // On 0001002: an old building demolished in 2001, and one after it demolished in 2010.
        ...old('permit:199001010002', '1991-05-01'),
        thingItem('permit:200101010004', 'demolition', { lots: '0001002' }),
        eventItem('permit:200101010004', 'permit-completed', '2001-06-01'),
        ...old('permit:200201010002', '2002-05-01'),
        thingItem('permit:201001010005', 'demolition', { lots: '0001002' }),
        eventItem('permit:201001010005', 'permit-completed', '2010-06-01'),
        // On 0001009: an old building and nothing after it.
        thingItem('permit:199001010009', 'building', { lots: '0001009' }),
        eventItem('permit:199001010009', 'first-certificate', '1993-05-01'),
        siteItem('0001001', [
          {
            key: 'permit:199001010001',
            kind: 'building',
            events: { 'first-certificate': '1992-05-01' }
          },
          { key: 'permit:201501010003', kind: 'building', events: {} }
        ]),
        siteItem('0001002', [
          {
            key: 'permit:199001010002',
            kind: 'building',
            events: { 'first-certificate': '1991-05-01' }
          },
          {
            key: 'permit:200101010004',
            kind: 'demolition',
            events: { 'permit-completed': '2001-06-01' }
          },
          {
            key: 'permit:200201010002',
            kind: 'building',
            events: { 'first-certificate': '2002-05-01' }
          },
          {
            key: 'permit:201001010005',
            kind: 'demolition',
            events: { 'permit-completed': '2010-06-01' }
          }
        ]),
        siteItem('0001009', [
          {
            key: 'permit:199001010009',
            kind: 'building',
            events: { 'first-certificate': '1993-05-01' }
          }
        ])
      ]
    });
    expect(keysOf(selectThings(input, RULER_START, RECORD_DATE))).toEqual([
      'permit:199001010001',
      'permit:200201010002',
      'permit:201001010005',
      'permit:201501010003'
    ]);
  });
});

describe('an alteration of space', () => {
  it('draws nothing for an alteration of space', () => {
    const built = 'permit:201501010003';
    // Sorted before the building, on its lot and with the only address the lot has.
    const inProject = 'permit:201401010001';
    const alone = 'permit:201401010002';
    const drawn = [
      thingItem(built, 'building', { lots: '0001001' }),
      eventItem(built, 'permit-filed', '2015-01-03')
    ];
    const altering = [inProject, alone].flatMap((key) => [
      thingItem(key, 'space-alteration', { lots: '0001001' }),
      eventItem(key, 'permit-issued', '2014-01-01'),
      figureItem(key, 'permit-issued', 'floorAreaAdded:office', 900)
    ]);
    const part = (items: Parameters<typeof testInput>[0]['items']) =>
      JSON.stringify(
        buildRecord(
          testInput({
            items,
            members: { [inProject]: built },
            addresses: { [inProject]: '1 Refit St', [alone]: '2 Refit St' }
          }),
          RECORD_DATE
        )
      );
    expect(part([...drawn, ...altering])).toBe(part(drawn));
  });
});

describe("a planning case's office entries", () => {
  const key = 'case:2012-000007PRJ';
  const planning = (filed: string) => [
    thingItem(key, 'planning-case', { lots: '0001001' }),
    eventItem(key, 'application-filed', filed),
    figureItem(key, 'application-filed', 'homesAppliedFor', 12)
  ];
  const office = [
    eventItem(key, 'office-approved', '2016-06-30'),
    eventItem(key, 'office-revoked', '2019-06-12'),
    eventItem(key, 'office-moved-to-large', '2020-12-10')
  ];
  /** The record part and the panel buckets. */
  const page = (items: Parameters<typeof testInput>[0]['items']) => {
    const input = testInput({ items });
    const record = buildRecord(input, RECORD_DATE);
    return JSON.stringify([record, [...panelBuckets(input, record)]]);
  };

  it('draws none on a case drawn for its homes', () => {
    const drawn = planning('2012-02-07');
    expect(page([...drawn, ...office])).toBe(page(drawn));
  });

  it('draws no case whose only day since 2005 is an office entry', () => {
    const old = planning('2001-02-07');
    expect(page([...old, ...office])).toBe(page(old));
  });
});

describe('a thing of the record', () => {
  it('takes delivered from the first certificate, else the completed day', () => {
    const certified = 'permit:201501010001';
    const completed = 'permit:201501010002';
    const certificate = (day: string, type: string) =>
      `event#${certified}:certificate:${day}:${type}`;
    const input = testInput({
      items: [
        thingItem(certified, 'building', { lots: '0001001', state: 'delivered' }),
        eventItem(certified, 'first-certificate', '2017-03-01'),
        eventItem(certified, 'permit-completed', '2017-09-01'),
        eventItem(certified, 'certificate', '2017-03-01', { id: certificate('2017-03-01', 'TCO') }),
        eventItem(certified, 'certificate', '2017-06-01', { id: certificate('2017-06-01', 'CFC') }),
        figureItem(certified, 'certificate', 'homes', 20, certificate('2017-03-01', 'TCO')),
        thingItem(completed, 'building', { lots: '0001002', state: 'delivered' }),
        eventItem(completed, 'permit-completed', '2018-02-01')
      ]
    });
    const first = building(toThing(input, subjectOf(certified)));
    expect(first.delivered).toBe('2017-03-01');
    // A certificate with no homes figure is left out, never written as 0.
    expect(first.certificates).toEqual([{ day: '2017-03-01', homes: 20 }]);
    expect(building(toThing(input, subjectOf(completed))).delivered).toBe('2018-02-01');
  });

  it('takes homesPermitted and the final certificate day', () => {
    const key = 'permit:201501010001';
    const input = testInput({
      items: [
        thingItem(key, 'building', { lots: '0001001', state: 'delivered' }),
        eventItem(key, 'permit-filed', '2015-01-01'),
        eventItem(key, 'permit-issued', '2015-08-01'),
        eventItem(key, 'authorised', '2015-08-20'),
        eventItem(key, 'work-began', '2015-10-01'),
        eventItem(key, 'first-certificate', '2018-01-10'),
        eventItem(key, 'final-certificate', '2018-07-02'),
        figureItem(key, 'permit-issued', 'homesPermitted', 24),
        figureItem(key, 'permit-issued', 'stories', 6)
      ]
    });
    const b = building(toThing(input, subjectOf(key)));
    expect(b).toMatchObject({
      filedAs: 'building',
      homes: 24,
      homesPermitted: 24,
      stories: 6,
      filed: '2015-01-01',
      issued: '2015-08-01',
      authorised: '2015-08-20',
      workBegan: '2015-10-01',
      delivered: '2018-01-10',
      finalCertificate: '2018-07-02'
    });
    expect(b.before).toBeUndefined();
  });

  it('maps image events to the building, month-only kept as month', () => {
    const key = 'permit:201601010001';
    const input = testInput({
      items: [
        thingItem(key, 'building', { lots: '0001001' }),
        eventItem(key, 'permit-issued', '2016-03-01'),
        imageEvent(key, 'site-cleared', '2016-06-20', { after: '2014-06-15' }),
        imageEvent(key, 'work-seen', '2016-11', { after: '2016-06-20' }),
        imageEvent(key, 'work-stopped', '2018', { after: '2017-05', noWorkSeenBefore: true }),
        imageEvent(key, 'pause-stated', '2017-01', { from: ['hand-site-documents#S1:document'] }),
        imageEvent(key, 'ground-broken-stated', '2016-09-02'),
        imageEvent(key, 'resumed-stated', '2019'),
        imagerySite({ site: 'S1', lots: ['0001001'], buildings: [key] })
      ]
    });
    const b = building(toThing(input, subjectOf(key)));
    expect(b.images).toEqual([
      { event: 'site-cleared', after: { day: '2014-06-15' }, by: { day: '2016-06-20' } },
      { event: 'work-seen', after: { day: '2016-06-20' }, by: { month: '2016-11' } },
      {
        event: 'work-stopped',
        after: { month: '2017-05' },
        by: { year: 2018 },
        noWorkSeenBefore: true
      }
    ]);
    expect(b.documents).toEqual([
      { stated: 'paused', by: { month: '2017-01' } },
      { stated: 'ground-broken', by: { day: '2016-09-02' } },
      { stated: 'resumed', by: { year: 2019 } }
    ]);
    expect(b.imageRead).toBe(true);
  });

  it('gives an elsewhere building no image events', () => {
    const away = 'permit:202201010001';
    const input = testInput({
      items: [
        thingItem(away, 'building', { lots: '0001001' }),
        eventItem(away, 'permit-issued', '2022-03-01'),
        imageEvent(away, 'work-seen', '2023-04', { after: '2022-06' }),
        imagerySite({
          site: 'S1',
          lots: ['0001001'],
          buildings: [away],
          elsewhere: [away],
          readings: [{ claim: 'hand-imagery#S1~1:reading', when: '2022-05-18' }],
          events: [
            {
              event: 'old-building-gone',
              by: 'hand-imagery#S1~1:reading',
              after: null,
              buildings: null
            }
          ]
        })
      ]
    });
    const b = building(toThing(input, subjectOf(away)));
    expect(b.images).toEqual([]);
    expect(b.documents).toEqual([]);
    expect(b.imageRead).toBe(false);
    // Nor any of its site's lot events.
    expect(buildRecord(input, RECORD_DATE).lots).toEqual([]);
  });

  it('makes an alteration with newStructure yes a building filed as an alteration', () => {
    const key = 'permit:201901010001';
    const input = testInput({
      items: [
        thingItem(key, 'alteration', { lots: '0001001', newStructure: 'yes' }),
        eventItem(key, 'permit-issued', '2021-08-25'),
        figureItem(key, 'permit-issued', 'homesBefore', 0),
        figureItem(key, 'permit-issued', 'homesAfter', 40),
        figureItem(key, 'permit-issued', 'stories', 12),
        thingItem('permit:201901010002', 'alteration', { lots: '0001002', newStructure: 'no' }),
        eventItem('permit:201901010002', 'permit-completed', '2020-01-02'),
        figureItem('permit:201901010002', 'permit-issued', 'homesBefore', 0),
        figureItem('permit:201901010002', 'permit-issued', 'homesAfter', 30)
      ]
    });
    expect(toThing(input, subjectOf(key))).toMatchObject({
      kind: 'building',
      filedAs: 'alteration',
      homes: 40,
      homesPermitted: null,
      stories: 12,
      before: 0,
      after: 40,
      issued: '2021-08-25'
    });
    expect(toThing(input, subjectOf('permit:201901010002'))).toMatchObject({
      kind: 'alteration',
      before: 0,
      after: 30,
      completed: '2020-01-02'
    });
  });

  it('joins a oneBuilding group', () => {
    const project = 'case:2017-000001PRJ';
    const first = 'permit:201912130001';
    const second = 'permit:202303070002';
    const input = testInput({
      items: [
        thingItem(first, 'alteration', { lots: '0001001', newStructure: 'yes' }),
        eventItem(first, 'permit-issued', '2021-08-25'),
        figureItem(first, 'permit-issued', 'homesAfter', 348),
        // The second permit's only event is before 2005: it comes with its group.
        thingItem(second, 'alteration', { lots: '0001001', newStructure: 'yes' }),
        eventItem(second, 'permit-filed', '2003-03-07'),
        figureItem(second, 'permit-issued', 'homesAfter', 348),
        projectItem(project, {
          oneBuilding: [{ lot: '0001001', homes: 348, permits: ['201912130001', '202303070002'] }]
        })
      ],
      members: { [first]: project, [second]: project }
    });
    expect(keysOf(selectThings(input, RULER_START, RECORD_DATE))).toEqual([first, second]);
    const record = buildRecord(input, RECORD_DATE);
    const things = record.projects[0].things.map((t) => building(t));
    expect(things.map((t) => [t.id, t.oneBuilding])).toEqual([
      [first, [second]],
      [second, [first]]
    ]);
  });

  it('keeps a figure left out as not homes out', () => {
    const key = 'permit:201501010001';
    const demolition = 'permit:201501010002';
    const input = testInput({
      items: [
        // The history left the permit's homes out as not homes: no figure item.
        thingItem(key, 'building', {
          lots: '0001001',
          'unused.not-homes': '["datasf-permits-newcon#201501010001:status"]'
        }),
        eventItem(key, 'permit-issued', '2015-08-01'),
        figureItem(key, 'permit-issued', 'stories', 8),
        // A recorded 0 stays 0.
        thingItem(demolition, 'demolition', { lots: '0001002' }),
        eventItem(demolition, 'permit-completed', '2016-01-02'),
        figureItem(demolition, 'permit-completed', 'homesRemoved', 0)
      ],
      claims: [
        claimOf('datasf-permits-newcon', '201501010001:status', {
          event: 'status',
          figures: { proposedHomes: 210 }
        })
      ]
    });
    const b = building(toThing(input, subjectOf(key)));
    expect(b.homes).toBeNull();
    expect(b.homesPermitted).toBeNull();
    expect(toThing(input, subjectOf(demolition))).toMatchObject({ homesRemoved: 0 });
  });

  it("reads the City's netHomes and day from the datasf-housing-production evidence's completed claims (an injected claim source), not the history figure", () => {
    const key = 'permit:201501010001';
    const hp = (id: string, day: string, netHomes: number) =>
      claimOf('datasf-housing-production', `${id}:completed`, {
        about: { type: 'permit', id: id.replace('_100%', '') },
        when: { day },
        figures: { netHomes, affordableHomes: 0 }
      });
    const city = cityCountsOf([
      hp('201501010001', '2018-02-01', 7),
      // A permit the list gives in two rows: its homes added, its first day.
      hp('201406259481', '2020-05-05', 316),
      hp('201406259481_100%', '2020-04-01', 76),
      claimOf('datasf-housing-production', '201501010009:link:lot', { event: 'link' }),
      claimOf('datasf-permits-newcon', '201501010008:completed', {
        when: { day: '2018-01-01' },
        figures: { netHomes: 5 }
      })
    ]);
    expect([...city]).toEqual([
      ['permit:201501010001', { netHomes: 7, day: '2018-02-01' }],
      ['permit:201406259481', { netHomes: 392, day: '2020-04-01' }]
    ]);
    const input = testInput({
      items: [
        thingItem(key, 'building', { lots: '0001001', state: 'delivered' }),
        eventItem(key, 'first-certificate', '2018-01-10'),
        figureItem(key, 'first-certificate', 'netHomesHousingProduction', 5)
      ],
      city
    });
    expect(building(toThing(input, subjectOf(key))).city).toEqual({
      netHomes: 7,
      day: '2018-02-01'
    });
  });

  it('leaves city absent for a permit the list does not name', () => {
    const key = 'permit:201501010001';
    const input = testInput({
      items: [
        thingItem(key, 'demolition', { lots: '0001001' }),
        eventItem(key, 'permit-completed', '2016-01-02'),
        figureItem(key, 'permit-completed', 'homesRemoved', 2)
      ],
      city: new Map([['permit:201501010009', { netHomes: -2, day: '2016-01-02' }]])
    });
    const t = toThing(input, subjectOf(key));
    expect(t).toMatchObject({ kind: 'demolition', homesRemoved: 2, completed: '2016-01-02' });
    expect(t && 'city' in t).toBe(false);
  });

  it('takes a stated ending with its day, and none when undated', () => {
    const input = testInput({
      items: [
        thingItem('permit:201501010001', 'building', { lots: '0001001', endedHow: 'expired' }),
        eventItem('permit:201501010001', 'ended', '2018-01-05'),
        thingItem('case:2015-000002PRJ', 'planning-case', {
          lots: '0001002',
          endedHow: 'withdrawn'
        }),
        eventItem('case:2015-000002PRJ', 'application-filed', '2015-03-02'),
        figureItem('case:2015-000002PRJ', 'application-filed', 'homesAppliedFor', 9)
      ]
    });
    expect(toThing(input, subjectOf('permit:201501010001'))?.ended).toEqual({
      how: 'expired',
      day: '2018-01-05'
    });
    expect(toThing(input, subjectOf('case:2015-000002PRJ'))).toMatchObject({
      kind: 'case',
      filed: '2015-03-02',
      homesAppliedFor: 9,
      events: ['2015-03-02'],
      ended: { how: 'withdrawn', day: null }
    });
  });
});

describe('the record', () => {
  it("takes the record's date from the evidence manifest's datasf-permits-newcon retrieval", () => {
    const manifest = {
      form: 2,
      key: 'k',
      sources: [],
      inputs: {
        step: 'evidence',
        form: 2,
        files: [],
        sources: [
          { id: 'datasf-housing-production', files: [], retrievedDay: '2026-12-01' },
          { id: 'datasf-permits-newcon', files: [], retrievedDay: '2026-12-04' },
          { id: 'hand-imagery', files: [], retrievedDay: null }
        ]
      }
    } as unknown as EvidenceManifest;
    expect(recordDateOf(manifest)).toBe('2026-12-04');
    manifest.inputs.sources = manifest.inputs.sources.filter(
      (s) => s.id !== 'datasf-permits-newcon'
    );
    expect(() => recordDateOf(manifest)).toThrow(/datasf-permits-newcon/);
  });

  it("builds projects by id with an address for a name, each in its panel bucket, and the lots' clearing from the images", () => {
    const project = 'case:2015-000001PRJ';
    const built = 'permit:201601010001';
    const input = testInput({
      items: [
        thingItem('case:2015-000001PRJ', 'planning-case', { lots: '0001001' }),
        eventItem('case:2015-000001PRJ', 'application-filed', '2015-02-01'),
        figureItem('case:2015-000001PRJ', 'application-filed', 'homesAppliedFor', 10),
        thingItem(built, 'building', { lots: '0001001,0001002' }),
        eventItem(built, 'permit-issued', '2016-03-01'),
        imageEvent(built, 'old-building-gone', '2016-06-20', { after: '2014-06' }),
        thingItem('permit:201001010009', 'demolition', { lots: '0001003' }),
        eventItem('permit:201001010009', 'permit-completed', '2010-05-01'),
        imagerySite({
          site: 'S1',
          lots: ['0001001', '0001002', '0001099'],
          buildings: [built],
          readings: [
            { claim: 'hand-imagery#S1:reading', when: '2014-06' },
            { claim: 'hand-imagery#S1~1:reading', when: '2016-06-20' },
            { claim: 'hand-imagery#S1~2:reading', when: '2018-06-15' }
          ],
          events: [
            {
              event: 'old-building-gone',
              by: 'hand-imagery#S1~1:reading',
              after: 'hand-imagery#S1:reading',
              buildings: null
            },
            {
              event: 'site-cleared',
              by: 'hand-imagery#S1~2:reading',
              after: 'hand-imagery#S1~1:reading',
              buildings: null
            },
            {
              event: 'structure-seen',
              by: 'hand-imagery#S1~2:reading',
              after: null,
              buildings: [built]
            }
          ]
        })
      ],
      members: { [built]: project },
      addresses: { [built]: '12 Test St', 'case:2015-000001PRJ': '12-14 Test Street' }
    });
    const record = buildRecord(input, RECORD_DATE);
    expect(record).toMatchObject({
      form: 1,
      recordDate: RECORD_DATE,
      rulerStart: '2005-01-01',
      source: { thingsKey: 'things-key', projectsKey: 'projects-key' }
    });
    expect(record.projects.map((p) => [p.id, p.name, p.things.map((t) => t.id)])).toEqual([
      [project, '12 Test St', ['case:2015-000001PRJ', built]],
      // No claim gives an address, for it or its lot.
      ['permit:201001010009', 'Address not recorded', ['permit:201001010009']]
    ]);
    for (const p of record.projects) {
      expect(p.bucket).toBe(panelBucketOf(p.id));
      expect(p.bucket).toBeLessThan(PANEL_BUCKETS);
    }
    // The site's clearing on each of its lots the record holds; a lot no thing stands on is out.
    expect(record.lots).toEqual([
      { lot: '0001001', oldBuildingGone: { day: '2016-06-20' }, cleared: { day: '2018-06-15' } },
      { lot: '0001002', oldBuildingGone: { day: '2016-06-20' }, cleared: { day: '2018-06-15' } }
    ]);
    const file = parseHistoryFile({
      record,
      shapes: { datasetVersion: 'none', tileSurveyDay: '2023-04-30', lots: {}, buildings: {} }
    });
    expect(file.record.projects).toHaveLength(2);
  });
});

describe('one building across projects', () => {
  // A new building and the permits that name it, each in its own project as the grouping left them.
  const building = 'permit:201501010001';
  const shoring = 'permit:201601010002';
  const sprinklers = 'permit:201701010003';
  const elsewhere = 'permit:201801010004';
  const other = 'permit:201901010005';
  const items = (newConstruction: boolean) => [
    thingItem(building, newConstruction ? 'building' : 'alteration', {
      lots: '0001001',
      newStructure: 'yes'
    }),
    eventItem(building, 'permit-filed', '2015-01-01'),
    eventItem(building, 'work-began', '2016-03-01'),
    eventItem(building, 'first-certificate', '2018-07-19'),
    figureItem(building, 'permit-issued', newConstruction ? 'homesPermitted' : 'homesAfter', 37),
    thingItem(shoring, 'alteration', { lots: '0001001,0001003', newStructure: 'yes' }),
    eventItem(shoring, 'permit-filed', '2016-01-01'),
    eventItem(shoring, 'permit-completed', '2017-01-18'),
    figureItem(shoring, 'permit-issued', 'homesAfter', 37),
    // Joins carry: the sprinklers share a lot with the shoring only.
    thingItem(sprinklers, 'alteration', { lots: '0001003', newStructure: 'yes' }),
    eventItem(sprinklers, 'permit-filed', '2017-01-01'),
    figureItem(sprinklers, 'permit-issued', 'homesAfter', 37),
    thingItem(elsewhere, 'alteration', { lots: '0001002', newStructure: 'yes' }),
    eventItem(elsewhere, 'permit-filed', '2018-01-01'),
    figureItem(elsewhere, 'permit-issued', 'homesAfter', 37),
    // Same lot, other homes: another building.
    thingItem(other, 'alteration', { lots: '0001001', newStructure: 'yes' }),
    eventItem(other, 'permit-filed', '2019-01-01'),
    figureItem(other, 'permit-issued', 'homesAfter', 12),
    thingItem('case:2014-000001PRJ', 'planning-case', { lots: '0001001' }),
    eventItem('case:2014-000001PRJ', 'application-filed', '2014-02-01'),
    figureItem('case:2014-000001PRJ', 'application-filed', 'homesAppliedFor', 37)
  ];
  const members = {
    [building]: 'case:2014-000001PRJ',
    'case:2014-000001PRJ': 'case:2014-000001PRJ'
  };
  const projectsOf = (record: ReturnType<typeof buildRecord>) =>
    record.projects.map((p) => [
      p.id,
      p.things.map((t) => [t.id, t.kind === 'building' ? (t.oneBuilding ?? []) : null])
    ]);

  it("files an alteration drawn new that twins a building in another project under the building's project, as one group", () => {
    const input = testInput({ items: items(true), members });
    const record = buildRecord(input, RECORD_DATE);
    // The elsewhere permit shares no lot and the other permit gives other homes: each stays.
    expect(projectsOf(record)).toEqual([
      [
        'case:2014-000001PRJ',
        [
          ['case:2014-000001PRJ', null],
          [building, [shoring, sprinklers]],
          [shoring, [building, sprinklers]],
          [sprinklers, [building, shoring]]
        ]
      ],
      ['permit:201801010004', [[elsewhere, []]]],
      ['permit:201901010005', [[other, []]]]
    ]);
    for (const t of record.projects[0].things) expect(t.project).toBe('case:2014-000001PRJ');
  });

  it('files twins with no new-construction permit under the earliest filed', () => {
    const input = testInput({
      items: items(false),
      members: { [shoring]: 'case:2015-000002PRJ' }
    });
    const record = buildRecord(input, RECORD_DATE);
    // The shoring's and the sprinklers' projects hold nothing else, so they are not written.
    expect(projectsOf(record)).toEqual([
      ['case:2014-000001PRJ', [['case:2014-000001PRJ', null]]],
      [
        building,
        [
          [building, [shoring, sprinklers]],
          [shoring, [building, sprinklers]],
          [sprinklers, [building, shoring]]
        ]
      ],
      ['permit:201801010004', [[elsewhere, []]]],
      ['permit:201901010005', [[other, []]]]
    ]);
  });
});

describe('project ids', () => {
  const twin = 'permit:201601010002';
  const main = 'permit:201501010001';
  const demolished = 'permit:201401010009';
  const items = (demolitionLot: string) => [
    thingItem(main, 'building', { lots: '0001001' }),
    eventItem(main, 'permit-filed', '2015-01-01'),
    figureItem(main, 'permit-issued', 'homesPermitted', 37),
    thingItem(twin, 'alteration', { lots: '0001001', newStructure: 'yes' }),
    eventItem(twin, 'permit-filed', '2016-01-01'),
    figureItem(twin, 'permit-issued', 'homesAfter', 37),
    thingItem(demolished, 'demolition', { lots: demolitionLot }),
    eventItem(demolished, 'permit-completed', '2014-06-01')
  ];
  // The twin's project is named after it and also holds a demolition.
  const members = { [demolished]: twin };
  const projectsOf = (record: ReturnType<typeof buildRecord>) =>
    record.projects.map((p) => [p.id, p.things.map((t) => [t.id, t.project])]);

  it('moves a project named after a twin with it where its things share the lots', () => {
    const record = buildRecord(testInput({ items: items('0001001'), members }), RECORD_DATE);
    expect(projectsOf(record)).toEqual([
      [
        main,
        [
          [demolished, main],
          [main, main],
          [twin, main]
        ]
      ]
    ]);
  });

  it('renames it after its first remaining thing where they do not', () => {
    const record = buildRecord(testInput({ items: items('0001005'), members }), RECORD_DATE);
    expect(projectsOf(record)).toEqual([
      [demolished, [[demolished, demolished]]],
      [
        main,
        [
          [main, main],
          [twin, main]
        ]
      ]
    ]);
  });

  it("refuses a record where a project's id is a thing's id in another project, naming both", () => {
    const input = testInput({
      items: [
        thingItem(main, 'building', { lots: '0001001' }),
        eventItem(main, 'permit-filed', '2015-01-01'),
        thingItem(demolished, 'demolition', { lots: '0001002' }),
        eventItem(demolished, 'permit-completed', '2014-06-01')
      ],
      members: { [demolished]: main, [main]: 'case:2014-000001PRJ' }
    });
    expect(() => buildRecord(input, RECORD_DATE)).toThrow(
      `project ${main} is the id of a thing in project case:2014-000001PRJ`
    );
  });

  it('refuses a record where a thing is in two projects, naming both', () => {
    const thing = building(toThing(testInput({ items: items('0001001') }), subjectOf(main)));
    expect(() =>
      checkProjectIds([
        { id: 'a', name: 'a', bucket: 0, things: [thing] },
        { id: 'b', name: 'b', bucket: 0, things: [thing] }
      ])
    ).toThrow(`${main} is in two projects, a and b`);
  });
});

describe('days before the permit was filed', () => {
  const key = 'permit:201501010001';
  const certificate = (day: string) => `event#${key}:certificate:${day}:CFC`;
  const items = (completed: string | null) => [
    thingItem(key, 'building', { lots: '0001001', state: 'delivered' }),
    eventItem(key, 'permit-filed', '2015-01-01'),
    eventItem(key, 'first-certificate', '2002-03-01'),
    eventItem(key, 'certificate', '2002-03-01', { id: certificate('2002-03-01') }),
    figureItem(key, 'certificate', 'homes', 30, certificate('2002-03-01')),
    eventItem(key, 'certificate', '2019-05-01', { id: certificate('2019-05-01') }),
    figureItem(key, 'certificate', 'homes', 10, certificate('2019-05-01')),
    ...(completed ? [eventItem(key, 'permit-completed', completed)] : [])
  ];

  it("takes the City's list's day for a certificate dated before its permit was filed", () => {
    const input = testInput({
      items: items('2019-09-01'),
      city: new Map([[key, { netHomes: 40, day: '2019-04-02' }]])
    });
    const b = building(toThing(input, subjectOf(key)));
    expect(b.certificates).toEqual([
      { day: '2019-04-02', homes: 30 },
      { day: '2019-05-01', homes: 10 }
    ]);
    expect(b.delivered).toBe('2019-04-02');
  });

  it("takes the permit's completed day where the list does not name it, else leaves it out", () => {
    const completed = building(toThing(testInput({ items: items('2019-09-01') }), subjectOf(key)));
    expect(completed.certificates).toEqual([
      { day: '2019-05-01', homes: 10 },
      { day: '2019-09-01', homes: 30 }
    ]);
    expect(completed.delivered).toBe('2019-05-01');
    const none = building(toThing(testInput({ items: items(null) }), subjectOf(key)));
    expect(none.certificates).toEqual([{ day: '2019-05-01', homes: 10 }]);
    expect(none.delivered).toBe('2019-05-01');
  });
});

describe('storeys keyed as homes', () => {
  it("takes the storeys from the permit's homes where the list's net is the permit's storeys, 10 or more above its homes", () => {
    const swapped = 'permit:201501010001';
    const tall = 'permit:201501010002';
    const near = 'permit:201501010003';
    const thing = (key: string, homes: number, stories: number) => [
      thingItem(key, 'building', { lots: '0001001' }),
      eventItem(key, 'permit-issued', '2015-08-01'),
      figureItem(key, 'permit-issued', 'homesPermitted', homes),
      figureItem(key, 'permit-issued', 'stories', stories)
    ];
    const input = testInput({
      items: [...thing(swapped, 7, 44), ...thing(tall, 7, 44), ...thing(near, 3, 4)],
      city: new Map([
        [swapped, { netHomes: 44, day: '2019-04-02' }],
        [tall, { netHomes: 9, day: '2019-04-02' }],
        [near, { netHomes: 4, day: '2019-04-02' }]
      ])
    });
    expect(toThing(input, subjectOf(swapped))).toMatchObject({
      homes: 44,
      homesPermitted: 44,
      stories: 7
    });
    expect(toThing(input, subjectOf(tall))).toMatchObject({
      homes: 7,
      homesPermitted: 7,
      stories: 44
    });
    // 363 21st Av: "4-story, 3-unit"; the list's 4 is not a swap.
    expect(toThing(input, subjectOf(near))).toMatchObject({
      homes: 3,
      homesPermitted: 3,
      stories: 4
    });
  });
});

describe('which alterations are buildings', () => {
  // The City's list's last completion day is 2024-06-30 (the listed permit below).
  const listed = 'permit:201001010001';
  const altered = 'permit:201501010002';
  const items = (delivered: string | null) => [
    thingItem(listed, 'building', { lots: '0009001' }),
    eventItem(listed, 'first-certificate', '2024-06-30'),
    thingItem(altered, 'alteration', { lots: '0001001', newStructure: 'yes' }),
    eventItem(altered, 'permit-filed', '2015-01-01'),
    eventItem(altered, 'permit-issued', '2015-03-01'),
    ...(delivered ? [eventItem(altered, 'permit-completed', delivered)] : []),
    figureItem(altered, 'permit-issued', 'homesBefore', 0),
    figureItem(altered, 'permit-issued', 'homesAfter', 40)
  ];
  const city = (extra: [string, { netHomes: number; day: string }][] = []) =>
    new Map([[listed, { netHomes: 10, day: '2024-06-30' }], ...extra]);
  const thingOf = (record: ReturnType<typeof buildRecord>) =>
    record.projects.flatMap((p) => p.things).find((t) => t.id === altered)!;

  it("files one delivered by the list's last day, with no permit of its group on the list and none new construction, as an ordinary alteration", () => {
    const record = buildRecord(
      testInput({ items: items('2016-05-01'), city: city() }),
      RECORD_DATE
    );
    expect(thingOf(record)).toEqual({
      id: altered,
      project: altered,
      lots: ['0001001'],
      kind: 'alteration',
      before: 0,
      after: 40,
      completed: '2016-05-01',
      issued: '2015-03-01'
    });
  });

  it('draws one not delivered as a building', () => {
    const record = buildRecord(testInput({ items: items(null), city: city() }), RECORD_DATE);
    expect(thingOf(record)).toMatchObject({ kind: 'building', filedAs: 'alteration', homes: 40 });
  });

  it("draws one delivered after the list's last day as a building", () => {
    const record = buildRecord(
      testInput({ items: items('2025-02-01'), city: city() }),
      RECORD_DATE
    );
    expect(thingOf(record)).toMatchObject({ kind: 'building', delivered: '2025-02-01' });
  });

  it('draws one the list names as a building', () => {
    const named = city([[altered, { netHomes: 40, day: '2016-05-01' }]]);
    const record = buildRecord(testInput({ items: items('2016-05-01'), city: named }), RECORD_DATE);
    expect(thingOf(record)).toMatchObject({ kind: 'building', city: { netHomes: 40 } });
  });

  it('draws one in a group with a new-construction permit as a building', () => {
    const main = 'permit:201401010003';
    const record = buildRecord(
      testInput({
        items: [
          ...items('2016-05-01'),
          thingItem(main, 'building', { lots: '0001001' }),
          eventItem(main, 'permit-filed', '2014-01-01'),
          figureItem(main, 'permit-issued', 'homesPermitted', 40)
        ],
        city: city()
      }),
      RECORD_DATE
    );
    expect(thingOf(record)).toMatchObject({ kind: 'building', oneBuilding: [main] });
  });
});

describe('project names', () => {
  it('writes every name in one format: no city, State or ZIP, no padded ordinals, plain case, the City’s street types, ranges kept, and none with no street', () => {
    expect(
      [
        '2084 16TH AV, SAN FRANCISCO, CA 94116',
        '230 07th St',
        '4712 03RD ST 94124',
        '949 - 961 MARKET ST, SAN FRANCISCO, CA 94103',
        '1411 - 1411 MARKET STREET, SAN FRANCISCO, CA 94117',
        '280 VALENCIA ST, SAN FRANCISCO, CA',
        '55 HILIRITAS AVE 94131',
        '1401 MONTEREY BLVD 94127',
        '345 Arguello Bl',
        '1055 Geary BLVD, SAN FRANCISCO, CA',
        "2105 O'FARRELL ST",
        '12-14 Test Street',
        '455 Mission Bay Blvd South',
        '620 EL CAMINO DEL MAR, SAN FRANCISCO, CA 94121',
        '5 TERRACE WAY 941101017',
        '754 SAN FRANCISCO GOLF CLUB RD',
        '754 San Francisco Golf Club Rd, SAN FRANCISCO, CA 94132',
        '0 V, SAN FRANCISCO, CA',
        '1210'
      ].map(projectNameOf)
    ).toEqual([
      '2084 16th Av',
      '230 7th St',
      '4712 3rd St',
      '949 - 961 Market St',
      '1411 Market St',
      '280 Valencia St',
      '55 Hiliritas Av',
      '1401 Monterey Blvd',
      '345 Arguello Blvd',
      '1055 Geary Blvd',
      "2105 O'farrell St",
      '12-14 Test St',
      '455 Mission Bay Blvd South',
      '620 El Camino Del Mar',
      '5 Terrace Wy',
      '754 San Francisco Golf Club Rd',
      '754 San Francisco Golf Club Rd',
      null,
      null
    ]);
  });

  it("names a project with no address after its lot's address, else 'Address not recorded'", () => {
    const quiet = 'case:2005.0124';
    const neighbour = 'permit:200601010001';
    const alone = 'case:2005.0173';
    const streetless = 'permit:200601010002';
    const input = testInput({
      items: [
        thingItem(quiet, 'planning-case', { lots: '0001001' }),
        eventItem(quiet, 'application-filed', '2015-02-01'),
        figureItem(quiet, 'application-filed', 'homesAppliedFor', 10),
        // Another thing on the lot, before the ruler, outside the file: its address is the lot's.
        thingItem(neighbour, 'alteration', { lots: '0001001' }),
        thingItem(alone, 'planning-case', { lots: '0001002' }),
        eventItem(alone, 'application-filed', '2015-02-01'),
        figureItem(alone, 'application-filed', 'homesAppliedFor', 10),
        // An address with no street is none: this lot has no address either.
        thingItem(streetless, 'alteration', { lots: '0001002' })
      ],
      addresses: {
        [neighbour]: '12 TEST ST, SAN FRANCISCO, CA 94110',
        [quiet]: '0 V, SAN FRANCISCO, CA',
        [streetless]: '0 V, SAN FRANCISCO, CA'
      }
    });
    const record = buildRecord(input, RECORD_DATE);
    expect(record.projects.map((p) => [p.id, p.name])).toEqual([
      [quiet, '12 Test St'],
      [alone, 'Address not recorded']
    ]);
  });
});

describe('names by ruling R75', () => {
  it('keeps Avenue of the ... whole, gives Mc names their capitals, and takes no placeholder street', () => {
    expect(
      [
        '1 AVENUE OF THE PALMS, SAN FRANCISCO, CA 94130',
        '388 Avenue Of The Palms',
        '2025 MCALLISTER ST 94115',
        '2025 Mcallister St',
        '100 MCLAREN AVE',
        '461 2ND ST 0651T',
        '2454 SITUS TO BE ASSIGNED ST',
        '331 - 341 Situs To Be Assigned Av'
      ].map(projectNameOf)
    ).toEqual([
      '1 Avenue of the Palms',
      '388 Avenue of the Palms',
      '2025 McAllister St',
      '2025 McAllister St',
      '100 McLaren Av',
      '461 2nd St 0651T',
      null,
      null
    ]);
  });

  it("keeps the address an id carries before its lot's", () => {
    const id = 'building:590Minnesota';
    const neighbour = 'permit:200601010003';
    const input = testInput({
      items: [
        thingItem(id, 'building', { lots: '0001005' }),
        eventItem(id, 'permit-completed', '2015-05-01'),
        thingItem(neighbour, 'alteration', { lots: '0001005' })
      ],
      addresses: { [neighbour]: '700 OTHER ST' }
    });
    const record = buildRecord(input, RECORD_DATE);
    expect(record.projects.map((p) => [p.id, p.name])).toEqual([[id, '590 Minnesota']]);
  });
});

describe('guards and branches no test held', () => {
  it("refuses to rename a project to an id that is already a project's, naming both", () => {
    const main = 'permit:201501010001';
    const twin = 'permit:201601010002';
    const kept = 'permit:201301010003';
    const other = 'permit:201201010004';
    const input = testInput({
      items: [
        thingItem(main, 'building', { lots: '0001001' }),
        eventItem(main, 'permit-filed', '2015-01-01'),
        figureItem(main, 'permit-issued', 'homesPermitted', 37),
        thingItem(twin, 'alteration', { lots: '0001001', newStructure: 'yes' }),
        eventItem(twin, 'permit-filed', '2016-01-01'),
        figureItem(twin, 'permit-issued', 'homesAfter', 37),
        // Left in the twin's project on another lot: the project would take kept's id ...
        thingItem(kept, 'demolition', { lots: '0001005' }),
        eventItem(kept, 'permit-completed', '2014-06-01'),
        // ... which is already the id of another project.
        thingItem(other, 'demolition', { lots: '0001006' }),
        eventItem(other, 'permit-completed', '2014-06-01')
      ],
      members: { [kept]: twin, [other]: kept }
    });
    expect(() => buildRecord(input, RECORD_DATE)).toThrow(
      `project ${twin} would be renamed ${kept}, already a project's id`
    );
  });

  it("skips a list day before the filing for the permit's completed day", () => {
    const key = 'permit:201501010001';
    const certificate = `event#${key}:certificate:2002-03-01:CFC`;
    const input = testInput({
      items: [
        thingItem(key, 'building', { lots: '0001001', state: 'delivered' }),
        eventItem(key, 'permit-filed', '2015-01-01'),
        eventItem(key, 'certificate', '2002-03-01', { id: certificate }),
        figureItem(key, 'certificate', 'homes', 30, certificate),
        eventItem(key, 'permit-completed', '2019-09-01')
      ],
      city: new Map([[key, { netHomes: 30, day: '2014-04-02' }]])
    });
    const b = building(toThing(input, subjectOf(key)));
    expect(b.certificates).toEqual([{ day: '2019-09-01', homes: 30 }]);
    expect(b.delivered).toBe('2019-09-01');
  });

  it('delivers on a plain certificate dated before the first-certificate event', () => {
    const key = 'permit:201501010001';
    const certificate = `event#${key}:certificate:2017-01-10:TCO`;
    const input = testInput({
      items: [
        thingItem(key, 'building', { lots: '0001001', state: 'delivered' }),
        eventItem(key, 'first-certificate', '2017-03-01'),
        eventItem(key, 'certificate', '2017-01-10', { id: certificate }),
        figureItem(key, 'certificate', 'homes', 12, certificate)
      ]
    });
    expect(building(toThing(input, subjectOf(key))).delivered).toBe('2017-01-10');
  });

  describe('a group of alterations drawn new', () => {
    const listed = 'permit:201001010001';
    const main = 'permit:201501010002';
    const later = 'permit:201601010003';
    const items = [
      thingItem(listed, 'building', { lots: '0009001' }),
      eventItem(listed, 'first-certificate', '2024-06-30'),
      thingItem(main, 'alteration', { lots: '0001001', newStructure: 'yes' }),
      eventItem(main, 'permit-filed', '2015-01-01'),
      figureItem(main, 'permit-issued', 'homesBefore', 0),
      figureItem(main, 'permit-issued', 'homesAfter', 40),
      thingItem(later, 'alteration', { lots: '0001001', newStructure: 'yes' }),
      eventItem(later, 'permit-filed', '2016-01-01'),
      eventItem(later, 'permit-completed', '2016-05-01'),
      figureItem(later, 'permit-issued', 'homesBefore', 0),
      figureItem(later, 'permit-issued', 'homesAfter', 40),
      projectItem(main, {
        oneBuilding: [{ lot: '0001001', homes: 40, permits: [main.slice(7), later.slice(7)] }]
      })
    ];
    const members = { [later]: main };
    const kinds = (record: ReturnType<typeof buildRecord>) =>
      record.projects.flatMap((p) => p.things).map((t) => [t.id, t.kind]);

    it('files it as ordinary alterations where its main permit is undelivered and another delivered', () => {
      const city = new Map([[listed, { netHomes: 10, day: '2024-06-30' }]]);
      const record = buildRecord(testInput({ items, members, city }), RECORD_DATE);
      expect(kinds(record)).toEqual([
        [listed, 'building'],
        [main, 'alteration'],
        [later, 'alteration']
      ]);
    });

    it('draws it as a building where the list names a permit other than its main one', () => {
      const city = new Map([
        [listed, { netHomes: 10, day: '2024-06-30' }],
        [later, { netHomes: 40, day: '2016-05-01' }]
      ]);
      const record = buildRecord(testInput({ items, members, city }), RECORD_DATE);
      expect(kinds(record)).toEqual([
        [listed, 'building'],
        [main, 'building'],
        [later, 'building']
      ]);
    });
  });
});
