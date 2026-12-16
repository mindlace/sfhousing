import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DerivedItem, When } from '../lib/claim';
import { repoRoot } from '../test/fixture';
import { sampleKeys } from '../history/show';
import type { PartnerCheck } from './files';
import {
  readingList,
  readListRules,
  recordDate,
  sitesOf,
  type ImageryListRules,
  type ListBuilding
} from './list';

const RECORD = '2026-12-04';
const rules: ImageryListRules = readListRules(repoRoot);

function item(
  id: string,
  key: string,
  event: DerivedItem['event'],
  values: Record<string, string>,
  o: { figures?: Record<string, number>; when?: When | null; link?: DerivedItem['link'] } = {}
): DerivedItem {
  const at = key.indexOf(':');
  return {
    id,
    origin: 'derived',
    about: { type: key.slice(0, at) as DerivedItem['about']['type'], id: key.slice(at + 1) },
    event,
    when: o.when ?? null,
    rawWhen: null,
    implausible: null,
    figures: o.figures ?? {},
    values,
    link: o.link ?? null,
    rule: { id: 'test', version: 1 },
    from: ['test#1']
  };
}

/** One thing's items: its thing item, events by day and figures by name, and its project. */
interface Thing {
  key: string;
  kind?: string;
  state?: 'open' | 'ended' | 'delivered';
  lots?: string[];
  unmatchedLots?: string[];
  events?: Record<string, string | { day: string; claimed: string[] }>;
  figures?: Record<string, number>;
  project?: string;
}

function itemsOf(things: Thing[]) {
  const thingItems: DerivedItem[] = [];
  const eventItems: DerivedItem[] = [];
  const figureItems: DerivedItem[] = [];
  const memberItems: DerivedItem[] = [];
  for (const t of things) {
    const values: Record<string, string> = {
      kind: t.kind ?? 'building',
      state: t.state ?? 'open',
      lots: (t.lots ?? ['0001001']).join(',')
    };
    if (t.unmatchedLots) values.unmatchedLots = t.unmatchedLots.join(',');
    thingItems.push(item(`thing#${t.key}`, t.key, 'history-thing', values));
    for (const [name, v] of Object.entries(t.events ?? {})) {
      const day = typeof v === 'string' ? v : v.day;
      const claimed = typeof v === 'string' ? [day] : v.claimed;
      eventItems.push(
        item(
          `event#${t.key}:${name}`,
          t.key,
          'history-event',
          {
            event: name,
            claimed: JSON.stringify(claimed.map((d, i) => ({ claim: `c${i}`, day: d })))
          },
          { when: { day } }
        )
      );
    }
    for (const [name, value] of Object.entries(t.figures ?? {}))
      figureItems.push(
        item(
          `figure#${t.key}:${name}`,
          t.key,
          'history-figure',
          { figure: name },
          { figures: { value } }
        )
      );
    if (t.project)
      memberItems.push(
        item(
          `history-member#${t.key}`,
          t.key,
          'link',
          {},
          {
            link: { type: 'project', id: t.project }
          }
        )
      );
  }
  return { thingItems, eventItems, figureItems, memberItems };
}

function check(thing: string, lots: string[], unmatchedLots: string[] = []): PartnerCheck {
  return {
    project: thing,
    verdict: 'dead',
    checked: '2026-10-01',
    note: '',
    restsOn: 'images',
    thing,
    lots,
    unmatchedLots
  };
}

const list = (
  things: Thing[],
  partner: PartnerCheck[] = [],
  over: Partial<ImageryListRules> = {}
) =>
  readingList({
    ...itemsOf(things),
    partner,
    rules: { ...rules, named: [], ...over },
    recordDate: RECORD
  });

const stalled = (key: string, lots: string[], extra: Partial<Thing> = {}): Thing => ({
  key,
  lots,
  events: { authorised: '2019-05-01' },
  figures: { homesPermitted: 12 },
  ...extra
});

describe('the reading list', () => {
  it('lists an open building of 12 homes authorised in 2019 with no work began', () => {
    const r = list([stalled('permit:201901010001', ['0001001'])]);
    expect(r.entries).toEqual([
      {
        site: '0001001',
        lots: ['0001001'],
        buildings: ['201901010001'],
        things: ['permit:201901010001'],
        groups: ['stall-rule'],
        homes: 12,
        finished: false
      }
    ]);
    expect(r.byGroup['stall-rule']).toEqual({ buildings: 1, homes: 12 });
    expect(r.stall).toEqual({
      noWorkBegan: { buildings: 1, homes: 12 },
      quiet: { buildings: 0, homes: 0 }
    });
  });

  it("leaves out one authorised within two years of the record's date", () => {
    const r = list([
      stalled('permit:202501010001', ['0001001'], { events: { authorised: '2025-01-01' } }),
      stalled('permit:202412040001', ['0001002'], { events: { authorised: '2024-12-04' } }),
      stalled('permit:200401010001', ['0001003'], { events: { authorised: '2004-12-31' } }),
      stalled('permit:201901010002', ['0001004'], { figures: { homesPermitted: 9 } }),
      stalled('permit:201901010003', ['0001005'], { state: 'ended' })
    ]);
    expect(r.entries).toEqual([]);
  });

  it('lists a begun building whose last on-site inspection is more than two years old', () => {
    const r = list([
      stalled('permit:201901010001', ['0001001'], {
        events: {
          authorised: '2019-05-01',
          'work-began': { day: '2019-06-01', claimed: ['2019-06-01', '2022-12-03'] }
        }
      }),
      stalled('permit:201901010002', ['0001002'], {
        events: {
          authorised: '2019-05-01',
          'work-began': { day: '2019-06-01', claimed: ['2019-06-01', '2024-12-04'] }
        }
      })
    ]);
    expect(r.entries.map((e) => e.site)).toEqual(['0001001']);
    expect(r.stall.quiet).toEqual({ buildings: 1, homes: 12 });
  });

  it("adds the named permits and the partner's sites not already listed, once each", () => {
    const r = list(
      [
        stalled('permit:201901010001', ['0001001']),
        {
          key: 'permit:201912139539',
          kind: 'alteration',
          lots: ['0835004'],
          events: { authorised: '2023-03-16' },
          figures: { homesBefore: 0, homesAfter: 348 }
        },
        { key: 'permit:200009069760', lots: ['0105028'], figures: { homesPermitted: 20 } },
        {
          key: 'case:2015-002664PRJ',
          kind: 'planning-case',
          lots: ['0752001'],
          figures: { homesEntitled: 30 },
          project: 'case:2015-002664PRJ'
        },
        {
          key: 'permit:201801010009',
          lots: ['0752001'],
          figures: { homesPermitted: 30 },
          project: 'case:2015-002664PRJ'
        },
        {
          key: 'permit:201801010010',
          lots: ['1128001'],
          figures: { homesPermitted: 25 },
          project: 'case:2015-002664PRJ'
        },
        { key: 'case:2016-006319PRJ', kind: 'planning-case', lots: ['4645002B'] }
      ],
      [
        check('permit:201912139539', ['0835004']),
        check('permit:201901010001', ['0001001']),
        check('permit:200009069760', ['0105028']),
        check('case:2015-002664PRJ', ['0752001']),
        check('case:2016-006319PRJ', ['4645002B'])
      ],
      { named: [{ permit: '201912139539', why: '30 Van Ness' }] }
    );
    expect(r.entries.map((e) => [e.site, e.groups, e.buildings, e.homes])).toEqual([
      ['0001001', ['stall-rule', 'partner'], ['201901010001'], 12],
      ['0105028', ['partner'], ['200009069760'], 20],
      // The case's site holds its project's building on its own lots, not the one elsewhere.
      ['0752001', ['partner'], ['201801010009'], 30],
      ['0835004', ['named', 'partner'], ['201912139539'], 348],
      // A case with no building on its lots: its own lots and no building.
      ['4645002B', ['partner'], [], 0]
    ]);
    expect(r.byGroup.named).toEqual({ buildings: 1, homes: 348 });
    expect(r.byGroup.partner.buildings).toBe(6);
    expect(r.unplaced).toEqual([]);
  });

  it('draws 10 delivered buildings with work began and 10 without by the seed, the same each run', () => {
    const things: Thing[] = [];
    for (let i = 0; i < 30; i++) {
      const n = String(i).padStart(4, '0');
      things.push({
        key: `permit:20180101${n}`,
        state: 'delivered',
        lots: [`1000${n}`],
        events: { 'first-certificate': '2018-06-01', 'work-began': '2017-01-01' },
        figures: { homesPermitted: 10 }
      });
      things.push({
        key: `permit:20190101${n}`,
        state: 'delivered',
        lots: [`2000${n}`],
        events: { 'first-certificate': '2019-06-01' },
        figures: { homesPermitted: 40 }
      });
    }
    things.push({
      key: 'permit:201601010001',
      state: 'delivered',
      lots: ['3000001'],
      events: { 'first-certificate': '2016-12-31' },
      figures: { homesPermitted: 40 }
    });
    things.push({
      key: 'permit:201601010002',
      state: 'delivered',
      lots: ['3000002'],
      events: { 'first-certificate': '2018-12-31' },
      figures: { homesPermitted: 9 }
    });
    const r = list(things);
    const drawn = r.entries.flatMap((e) => e.things);
    const keys = (prefix: string) =>
      things.filter((t) => t.key.startsWith(prefix)).map((t) => t.key);
    const withWork = sampleKeys(keys('permit:2018'), 10, rules.finishedSeed);
    const without = sampleKeys(keys('permit:2019'), 10, rules.finishedSeed);
    expect(drawn.sort()).toEqual([...withWork, ...without].sort());
    expect(r.byGroup['finished-sample'].buildings).toBe(20);
    expect(r.entries.every((e) => e.finished && e.groups.join() === 'finished-sample')).toBe(true);
    expect(list(things).entries).toEqual(r.entries);
  });

  it('joins buildings of one project or one lot into one site named by its smallest lot', () => {
    const b = (thing: string, lots: string[], project: string | null): ListBuilding => ({
      thing,
      lots,
      project,
      homes: 10
    });
    expect(
      sitesOf([
        b('permit:1', ['0002010'], null),
        b('permit:2', ['0002010', '0001005'], null),
        b('permit:3', ['0009001'], 'case:P'),
        b('permit:4', ['0003001A'], 'case:P'),
        b('permit:5', ['0003001'], null)
      ])
    ).toEqual([
      { site: '0001005', lots: ['0001005', '0002010'], buildings: ['permit:1', 'permit:2'] },
      { site: '0003001', lots: ['0003001'], buildings: ['permit:5'] },
      { site: '0003001A', lots: ['0003001A', '0009001'], buildings: ['permit:3', 'permit:4'] }
    ]);
  });

  it('places no site for a partner verdict with only unmatched lots, and lists it', () => {
    const r = list(
      [{ key: 'permit:8901055', lots: [], unmatchedLots: ['0731017'] }],
      [check('permit:8901055', [], ['0731017'])]
    );
    expect(r.entries).toEqual([]);
    expect(r.unplaced).toEqual([{ thing: 'permit:8901055', why: 'only unmatched lots 0731017' }]);
    // Counted in its group, though it has no site.
    expect(r.byGroup.partner).toEqual({ buildings: 1, homes: 0 });
  });

  it('puts unfinished sites before finished ones', () => {
    const r = list([
      {
        key: 'permit:201801010001',
        state: 'delivered',
        lots: ['0001001'],
        events: { 'first-certificate': '2018-06-01' },
        figures: { homesPermitted: 10 }
      },
      stalled('permit:201901010001', ['0009009'])
    ]);
    expect(r.entries.map((e) => [e.site, e.finished])).toEqual([
      ['0009009', false],
      ['0001001', true]
    ]);
  });

  it("reads the record's date from the evidence manifest's retrieval day", () => {
    const dir = mkdtempSync(join(tmpdir(), 'list-record-'));
    try {
      mkdirSync(join(dir, 'evidence'));
      writeFileSync(
        join(dir, 'evidence', 'manifest.json'),
        JSON.stringify({
          form: 2,
          key: 'k',
          sources: [],
          inputs: {
            step: 'evidence',
            form: 2,
            files: [],
            sources: [{ id: 'datasf-permits-newcon', files: [], retrievedDay: '2026-12-04' }]
          }
        })
      );
      expect(recordDate(dir, rules)).toBe('2026-12-04');
      expect(() => recordDate(dir, { ...rules, recordDateSource: 'nothing' })).toThrow(/nothing/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists a building of exactly 10 homes', () => {
    const r = list([
      stalled('permit:201901010001', ['0001001'], { figures: { homesPermitted: 10 } })
    ]);
    expect(r.entries.map((e) => [e.site, e.homes])).toEqual([['0001001', 10]]);
  });

  it('reads a year back from 29 February as 28 February', () => {
    const at = (authorised: string) =>
      readingList({
        ...itemsOf([stalled('permit:202601010001', ['0001001'], { events: { authorised } })]),
        partner: [],
        rules: { ...rules, named: [] },
        recordDate: '2028-02-29'
      }).entries.length;
    expect(at('2026-02-28')).toBe(0);
    expect(at('2026-02-27')).toBe(1);
  });

  it("leaves a case's ended buildings off its site, and keeps an ended permit a verdict names", () => {
    const r = list(
      [
        { key: 'case:2009.0102', kind: 'planning-case', lots: ['2086007A'], project: 'case:P' },
        { key: 'permit:200103235054', state: 'ended', lots: ['2086007A'], project: 'case:P' },
        {
          key: 'permit:200904106077',
          lots: ['2086007A'],
          figures: { homesPermitted: 4 },
          project: 'case:P'
        },
        {
          key: 'permit:200009069760',
          state: 'ended',
          lots: ['0105028'],
          figures: { homesPermitted: 2 }
        }
      ],
      [check('case:2009.0102', ['2086007A']), check('permit:200009069760', ['0105028'])]
    );
    expect(r.entries.map((e) => [e.site, e.buildings])).toEqual([
      ['0105028', ['200009069760']],
      ['2086007A', ['200904106077']]
    ]);
  });

  it('draws the finished sample from building permits only', () => {
    const r = list([
      {
        key: 'building:salesforce-tower',
        state: 'delivered',
        lots: ['3720009'],
        events: { 'first-certificate': '2018-06-01' },
        figures: { homesPermitted: 40 }
      }
    ]);
    expect(r.entries).toEqual([]);
  });
});
