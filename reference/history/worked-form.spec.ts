import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { writeJson } from '../lib/store';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DerivedItem, Subject } from '../lib/claim';
import type { HistoryEvent } from './kinds';
import type { ThingSummary } from './summary';
import { readHistoryRules } from './rules';
import { projectItems, type GroupsRead } from './projects';
import { noWork } from './space-jobs';
import {
  ACCEPTED_FILE,
  FIGURE_NAMES,
  LINE_NAMES,
  WORKED_HISTORY_DIR,
  acceptedOutcome,
  committedHistory,
  historyFaults,
  readAcceptedDifferences,
  readWorkedHistory,
  type WorkedHistory
} from './worked';

const permit: Subject = { type: 'permit', id: '201604074244' };
const document = {
  title: 'Certificate of final completion',
  publisher: 'Department of Building Inspection',
  url: 'https://example.org/doc',
  retrieved: '2026-12-14',
  sha256: null,
  text: null
};

const item = (o: Partial<DerivedItem>): DerivedItem => ({
  id: 'x',
  about: permit,
  event: 'history-event',
  when: null,
  rawWhen: null,
  implausible: null,
  figures: {},
  values: {},
  origin: 'derived',
  rule: { id: 'r', version: 1 },
  from: [],
  link: null,
  ...o
});
const summaryOf = (
  events: [HistoryEvent, { day: string } | { year: number }][],
  figures: [HistoryEvent, string, number, string?][] = []
): ThingSummary => ({
  thing: item({
    id: 'thing#permit:201604074244',
    event: 'history-thing',
    values: { kind: 'building' }
  }),
  events: events.map(([event, when], i) =>
    item({ id: `event#permit:201604074244:${event}:${i}`, when, values: { event } })
  ),
  figures: figures.map(([event, figure, value, day], i) =>
    item({
      id: `figure#permit:201604074244:${event}:${figure}:${i}`,
      event: 'history-figure',
      when: day ? { day } : null,
      figures: { value },
      values: { event, figure }
    })
  )
});
const reading = (o: Partial<WorkedHistory> = {}): WorkedHistory => ({
  case: 'porter-134',
  read: '2026-12-14',
  events: [],
  figures: [],
  sites: [],
  lines: [],
  ...o
});
const dayReading = (day: string): WorkedHistory =>
  reading({
    events: [{ thing: permit, event: 'authorised', day, document, quote: 'issued', note: null }]
  });
const none = { thing: () => null, site: () => null, project: () => null };
const ofThing = (s: ThingSummary | null) => ({ ...none, thing: () => s });

describe('historyFaults', () => {
  it('holds a day within 31 days and names one 32 days off', () => {
    const on = (day: string) => ofThing(summaryOf([['authorised', { day }]]));
    expect(historyFaults(dayReading('2019-03-14'), on('2019-04-14'))).toEqual([]);
    expect(historyFaults(dayReading('2019-03-14'), on('2019-04-15'))).toEqual([
      'permit:201604074244 authorised: the history says 2019-04-15, the reading 2019-03-14'
    ]);
  });

  it('holds a year only against the same year, and absent only against absent', () => {
    const w = (o: object) =>
      reading({
        events: [
          { thing: permit, event: 'authorised', document, quote: 'q', note: 'n', ...o } as never
        ]
      });
    const year = w({ year: 2019 });
    expect(historyFaults(year, ofThing(summaryOf([['authorised', { year: 2019 }]])))).toEqual([]);
    expect(
      historyFaults(year, ofThing(summaryOf([['authorised', { day: '2019-12-31' }]])))
    ).toEqual([]);
    expect(historyFaults(year, ofThing(summaryOf([['authorised', { year: 2020 }]])))).toEqual([
      'permit:201604074244 authorised: the history says 2020, the reading 2019'
    ]);
    const absent = w({ absent: true, document: null, quote: null });
    expect(historyFaults(absent, ofThing(summaryOf([])))).toEqual([]);
    expect(
      historyFaults(absent, ofThing(summaryOf([['authorised', { day: '2019-01-02' }]])))
    ).toEqual(['permit:201604074244 authorised: the history says 2019-01-02, the reading absent']);
    expect(historyFaults(dayReading('2019-03-14'), ofThing(summaryOf([])))).toEqual([
      'permit:201604074244 authorised: the history says absent, the reading 2019-03-14'
    ]);
  });

  it('names a day reading against a history that has only a year', () => {
    expect(
      historyFaults(dayReading('2019-03-14'), ofThing(summaryOf([['authorised', { year: 2019 }]])))
    ).toEqual(['permit:201604074244 authorised: the history says 2019, the reading 2019-03-14']);
  });

  it('finds one of several certificates by its day', () => {
    const history = ofThing(
      summaryOf([
        ['certificate', { day: '2015-01-10' }],
        ['certificate', { day: '2019-06-01' }]
      ])
    );
    const w = (day: string) =>
      reading({
        events: [{ thing: permit, event: 'certificate', day, document, quote: 'q', note: null }]
      });
    expect(historyFaults(w('2019-06-20'), history)).toEqual([]);
    expect(historyFaults(w('2017-01-01'), history)).toEqual([
      'permit:201604074244 certificate: the history says 2015-01-10, 2019-06-01, the reading 2017-01-01'
    ]);
  });

  it('names a thing the history does not hold', () => {
    expect(historyFaults(dayReading('2019-03-14'), none)).toEqual([
      'permit:201604074244: the history holds no such thing'
    ]);
  });

  it('holds a figure equal and names one that differs', () => {
    const w = (value: number) =>
      reading({
        figures: [{ thing: permit, figure: 'homes-permitted', value, document, quote: 'q' }]
      });
    const history = ofThing(summaryOf([], [['permit-issued', 'homesPermitted', 12]]));
    expect(historyFaults(w(12), history)).toEqual([]);
    expect(historyFaults(w(14), history)).toEqual([
      'permit:201604074244 homes-permitted: the history says 12, the reading 14'
    ]);
    expect(historyFaults(w(14), ofThing(summaryOf([])))).toEqual([
      'permit:201604074244 homes-permitted: the history says absent, the reading 14'
    ]);
  });

  it('holds a certificate figure against the certificate its day matched', () => {
    const history = ofThing(
      summaryOf(
        [],
        [
          ['certificate', 'homes', 35, '2015-01-10'],
          ['certificate', 'homes', 12, '2019-06-01']
        ]
      )
    );
    const w = (day: string, value: number) =>
      reading({
        figures: [
          { thing: permit, figure: 'homes-on-certificate', value, day, document, quote: 'q' }
        ]
      });
    expect(historyFaults(w('2019-06-20', 12), history)).toEqual([]);
    expect(historyFaults(w('2015-01-12', 35), history)).toEqual([]);
    expect(historyFaults(w('2019-06-20', 35), history)).toEqual([
      'permit:201604074244 homes-on-certificate 2019-06-20: the history says 12, the reading 35'
    ]);
    expect(historyFaults(w('2017-01-01', 12), history)).toEqual([
      'permit:201604074244 homes-on-certificate 2017-01-01: the history has none within 31 days (2015-01-10, 2019-06-01), the reading 12'
    ]);
  });

  it('matches a figure day within 31 days and a history figure with no day only to a reading with no day', () => {
    const dated = (day: string) =>
      reading({
        figures: [
          {
            thing: permit,
            figure: 'homes-permitted',
            value: 12,
            day,
            document,
            quote: 'q'
          }
        ]
      });
    const history = ofThing(summaryOf([], [['permit-issued', 'homesPermitted', 12, '2019-03-14']]));
    expect(historyFaults(dated('2019-04-14'), history)).toEqual([]);
    expect(historyFaults(dated('2019-04-15'), history)).toEqual([
      'permit:201604074244 homes-permitted 2019-04-15: the history has none within 31 days (2019-03-14), the reading 12'
    ]);
    const undated = ofThing(summaryOf([], [['permit-issued', 'homesPermitted', 12]]));
    expect(historyFaults(dated('2019-03-14'), undated)).toEqual([
      'permit:201604074244 homes-permitted 2019-03-14: the history has none within 31 days (no day), the reading 12'
    ]);
  });

  it('does not let one history certificate hold two readings', () => {
    const w = (days: string[]) =>
      reading({
        events: days.map((day) => ({
          thing: permit,
          event: 'certificate' as const,
          day,
          document,
          quote: 'q',
          note: null
        }))
      });
    const one = ofThing(summaryOf([['certificate', { day: '2019-06-01' }]]));
    expect(historyFaults(w(['2019-06-01', '2019-06-21']), one)).toEqual([
      'permit:201604074244 certificate: the history says 2019-06-01, the reading 2019-06-21'
    ]);
    const two = ofThing(
      summaryOf([
        ['certificate', { day: '2019-06-01' }],
        ['certificate', { day: '2019-06-30' }]
      ])
    );
    expect(historyFaults(w(['2019-06-21', '2019-06-01']), two)).toEqual([]);
  });

  it('finds a full one-to-one assignment whenever one exists', () => {
    const reads = ['2019-06-01', '2019-07-01'].map((day) => ({
      thing: permit,
      event: 'certificate' as const,
      day,
      document,
      quote: 'q',
      note: null
    }));
    // 15 days after the first reading and 16 days before the second: the nearest pair first would
    // give the middle certificate to the wrong reading.
    const history = ofThing(
      summaryOf([
        ['certificate', { day: '2019-05-16' }],
        ['certificate', { day: '2019-06-16' }]
      ])
    );
    expect(historyFaults(reading({ events: reads }), history)).toEqual([]);
  });

  it('does not let one history certificate hold two certificate figures', () => {
    const one = ofThing(summaryOf([], [['certificate', 'homes', 12, '2019-06-01']]));
    const w = reading({
      figures: ['2019-06-01', '2019-06-21'].map((day) => ({
        thing: permit,
        figure: 'homes-on-certificate' as const,
        value: 12,
        day,
        document,
        quote: 'q'
      }))
    });
    expect(historyFaults(w, one)).toEqual([
      'permit:201604074244 homes-on-certificate 2019-06-21: the history has none left within 31 days (2019-06-01), the reading 12'
    ]);
  });

  it('pairs certificates within 31 days by equal homes first, in either file order', () => {
    const history = ofThing(
      summaryOf(
        [],
        [
          ['certificate', 'homes', 12, '2019-06-01'],
          ['certificate', 'homes', 13, '2019-06-11']
        ]
      )
    );
    const read = (day: string, value: number) => ({
      thing: permit,
      figure: 'homes-on-certificate' as const,
      value,
      day,
      document,
      quote: 'q'
    });
    // Nearest first would give 13 the certificate of 12 and 12 the certificate of 13.
    const first = read('2019-06-05', 13);
    const second = read('2019-06-08', 12);
    expect(historyFaults(reading({ figures: [first, second] }), history)).toEqual([]);
    expect(historyFaults(reading({ figures: [second, first] }), history)).toEqual([]);
  });

  it('pairs readings with the fewest disagreeing certificates, in either file order', () => {
    const history = ofThing(
      summaryOf(
        [],
        [
          ['certificate', 'homes', 13, '2020-01-06'],
          ['certificate', 'homes', 12, '2020-01-21'],
          ['certificate', 'homes', 12, '2020-02-15']
        ]
      )
    );
    const read = (day: string) => ({
      thing: permit,
      figure: 'homes-on-certificate' as const,
      value: 12,
      day,
      document,
      quote: 'q'
    });
    const early = read('2020-01-01');
    const late = read('2020-01-31');
    expect(historyFaults(reading({ figures: [early, late] }), history)).toEqual([]);
    expect(historyFaults(reading({ figures: [late, early] }), history)).toEqual([]);
  });

  it('falls back to the nearest-first matching past the search limit, and says so', () => {
    const history = ofThing(
      summaryOf(
        [],
        [
          ['certificate', 'homes', 13, '2020-01-06'],
          ['certificate', 'homes', 12, '2020-01-21'],
          ['certificate', 'homes', 12, '2020-02-15']
        ]
      )
    );
    const read = (day: string) => ({
      thing: permit,
      figure: 'homes-on-certificate' as const,
      value: 12,
      day,
      document,
      quote: 'q'
    });
    const w = reading({ figures: [read('2020-01-01'), read('2020-01-31')] });
    // Two readings with 2 and 3 certificates in reach: (2 + 1) x (3 + 1) = 12 assignments.
    expect(historyFaults(w, history, { searchLimit: 12 })).toEqual([]);
    expect(historyFaults(w, history, { searchLimit: 11 })).toEqual([
      'permit:201604074244 homes-on-certificate 2020-01-01: the history says 13, the reading 12 (paired nearest first: 12 assignments of 2 readings exceed the search limit of 11)'
    ]);
  });

  it('names a figure reading of a thing of another kind with the right article', () => {
    const w = reading({
      figures: [{ thing: permit, figure: 'homes-removed', value: 3, document, quote: 'q' }]
    });
    const history = (kind: string) =>
      ofThing({
        ...summaryOf([], [['permit-completed', 'homesRemoved', 3]]),
        thing: item({ id: 't', event: 'history-thing', values: { kind } })
      });
    expect(historyFaults(w, history('alteration'))).toEqual([
      'permit:201604074244 homes-removed: an alteration is not a demolition, which the figure is of'
    ]);
    expect(historyFaults(w, history('unresolved'))).toEqual([
      'permit:201604074244 homes-removed: an unresolved thing is not a demolition, which the figure is of'
    ]);
  });

  it('does not count an event with no day as absent', () => {
    const absent = reading({
      events: [
        {
          thing: permit,
          event: 'authorised',
          absent: true,
          document: null,
          quote: null,
          note: 'n'
        }
      ]
    });
    const undated = {
      ...none,
      thing: () => ({
        ...summaryOf([]),
        events: [item({ id: 'e', when: null, values: { event: 'authorised' } })]
      })
    };
    expect(historyFaults(absent, undated)).toEqual([
      'permit:201604074244 authorised: the history says no day, the reading absent'
    ]);
  });

  it('holds a site order equal and names one that differs', () => {
    const site = (keys: string[]): DerivedItem =>
      item({
        id: 'site#1',
        about: { type: 'lot', id: '1' },
        event: 'history-site',
        values: {
          order: JSON.stringify(keys.map((key) => ({ key, kind: 'building', events: [] })))
        }
      });
    const w = reading({
      sites: [
        {
          lot: '1',
          order: [
            { type: 'permit', id: '201604074244' },
            { type: 'permit', id: '201705051234' }
          ]
        }
      ]
    });
    const of = (keys: string[]) => ({ ...none, site: () => site(keys) });
    expect(historyFaults(w, of(['permit:201604074244', 'permit:201705051234']))).toEqual([]);
    expect(historyFaults(w, of(['permit:201705051234', 'permit:201604074244']))).toEqual([
      'lot 1 order: the history says permit:201705051234, permit:201604074244, the reading permit:201604074244, permit:201705051234'
    ]);
    expect(historyFaults(w, none)).toEqual(['lot 1 order: the history holds no such site']);
  });

  it('holds a project line equal and names one that differs', () => {
    const w = (value: number) =>
      reading({
        lines: [{ thing: permit, line: 'homesDelivered', value, document, quote: 'q' }]
      });
    const project = (n: number) => ({
      ...none,
      project: () => item({ event: 'history-project', figures: { homesDelivered: n } })
    });
    expect(historyFaults(w(40), project(40))).toEqual([]);
    expect(historyFaults(w(40), project(36))).toEqual([
      'project of permit:201604074244 homesDelivered: the history says 36, the reading 40'
    ]);
    expect(historyFaults(w(40), none)).toEqual([
      'project of permit:201604074244: the history holds no project for it'
    ]);
  });
});

describe('committedHistory', () => {
  const temp = (): string => mkdtempSync(join(tmpdir(), 'history-committed-'));
  const manifest = (dataDir: string, folder: string): void =>
    writeJson(join(dataDir, 'history', folder, 'manifest.json'), { form: 1, key: 'k', quality: 5 });

  it('throws plainly while either manifest is missing', () => {
    const dataDir = temp();
    expect(() => committedHistory(dataDir)).toThrow(/not committed.*no history things/);
    manifest(dataDir, 'things');
    expect(() => committedHistory(dataDir)).toThrow(/not committed.*no history projects/);
  });

  it('passes when the things and projects manifests are there, with no manifest above them', () => {
    const dataDir = temp();
    manifest(dataDir, 'things');
    manifest(dataDir, 'projects');
    expect(existsSync(join(dataDir, 'history', 'manifest.json'))).toBe(false);
    expect(() => committedHistory(dataDir)).not.toThrow();
  });
});

describe('the closed lists of names', () => {
  it('maps every figure name to an event and figure the figures table has', () => {
    const rows = readHistoryRules(resolve(import.meta.dirname, '../..')).figures.rows;
    const held = new Set(rows.map((r) => `${r.kind}/${r.event}/${r.figure}`));
    const mapped = Object.entries(FIGURE_NAMES).flatMap(([name, f]) =>
      f.kinds.map((kind) => [name, `${kind}/${f.event}/${f.figure}`])
    );
    expect(mapped.filter(([, key]) => !held.has(key))).toEqual([]);
    expect(mapped.length).toBeGreaterThanOrEqual(7);
  });

  it('names only project lines a project item carries', () => {
    const built = (kind: string, figures: [string, string, number][], key: string) => ({
      thing: item({
        id: `thing#${key}`,
        about: { type: key.startsWith('case') ? 'case' : 'permit', id: key.split(':')[1] },
        event: 'history-thing',
        values: { kind, state: 'delivered' }
      }),
      events: [],
      figures: figures.map(([event, figure, value]) =>
        item({
          id: `figure#${key}:${event}:${figure}`,
          about: { type: key.startsWith('case') ? 'case' : 'permit', id: key.split(':')[1] },
          event: 'history-figure',
          figures: { value },
          values: { event, figure, eventId: `event#${key}:certificate` }
        })
      )
    });
    const things = new Map([
      ['case:1', built('planning-case', [['entitlement-approved', 'homesEntitled', 10]], 'case:1')],
      [
        'permit:2',
        built(
          'building',
          [
            ['permit-issued', 'homesPermitted', 9],
            ['certificate', 'homes', 8],
            ['first-certificate', 'netHomesHousingProduction', 7]
          ],
          'permit:2'
        )
      ],
      [
        'permit:3',
        built(
          'alteration',
          [
            ['permit-issued', 'homesBefore', 1],
            ['permit-issued', 'homesAfter', 3]
          ],
          'permit:3'
        )
      ],
      ['permit:4', built('demolition', [['permit-completed', 'homesRemoved', 2]], 'permit:4')]
    ]);
    const groups: GroupsRead = {
      members: new Map([['p', ['case:1', 'permit:2', 'permit:3', 'permit:4']]]),
      marks: new Map([['p', 'settled' as const]]),
      replaced: [],
      replacedNotTold: [],
      samePermitPairs: [],
      work: noWork()
    };
    const project = projectItems(groups, things).find((i) => i.event === 'history-project')!;
    expect(Object.keys(LINE_NAMES).filter((name) => !(name in project.figures))).toEqual([]);
  });
});

describe('readWorkedHistory', () => {
  const root = (files: Record<string, unknown>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'worked-history-'));
    mkdirSync(join(dir, WORKED_HISTORY_DIR), { recursive: true });
    mkdirSync(join(dir, 'reference/worked'), { recursive: true });
    writeFileSync(
      join(dir, 'reference/worked/porter-134.json'),
      JSON.stringify({
        id: 'porter-134',
        title: 't',
        why: 'w',
        written: '2026-12-14',
        records: [{ type: 'permit', id: '201604074244' }],
        projects: [],
        relations: [],
        status: 'open',
        note: 'n'
      })
    );
    for (const [name, body] of Object.entries(files))
      writeFileSync(join(dir, WORKED_HISTORY_DIR, name), JSON.stringify(body));
    return dir;
  };
  const good = (events: object[]) => ({
    case: 'porter-134',
    read: '2026-12-14',
    events,
    figures: [],
    sites: []
  });
  const dated = {
    thing: permit,
    event: 'authorised',
    day: '2019-03-14',
    document,
    quote: 'issued on 14 March 2019',
    note: null
  };

  it('reads a good file and defaults the project lines to none', () => {
    const read = readWorkedHistory(root({ 'porter-134.json': good([dated]) }));
    expect(read.map((w) => [w.case, w.events.length, w.lines])).toEqual([['porter-134', 1, []]]);
  });

  it('reads nothing when the folder is absent', () => {
    expect(readWorkedHistory(mkdtempSync(join(tmpdir(), 'worked-history-')))).toEqual([]);
  });

  it('refuses a reading with a day and no document', () => {
    const bad = { ...dated, document: null };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([bad]) }))).toThrow(/document/);
  });

  it('refuses a reading of a case that is not in reference/worked', () => {
    const file = { ...good([dated]), case: 'nowhere-1' };
    expect(() => readWorkedHistory(root({ 'nowhere-1.json': file }))).toThrow(/nowhere-1/);
  });

  it('refuses an event with two of day, year and absent, or none', () => {
    const both = { ...dated, year: 2019 };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([both]) }))).toThrow(
      /exactly one/
    );
    const neither = { ...dated, day: undefined };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([neither]) }))).toThrow(
      /exactly one/
    );
  });

  it('refuses an absent event with no note', () => {
    const bad = {
      thing: permit,
      event: 'authorised',
      absent: true,
      document: null,
      quote: null,
      note: null
    };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([bad]) }))).toThrow(/note/);
  });

  it('refuses a quote over 300 characters', () => {
    const bad = { ...dated, quote: 'a'.repeat(301) };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([bad]) }))).toThrow(/300/);
  });

  it('refuses a contact detail in a quote or a note', () => {
    const bad = { ...dated, quote: 'write to someone@example.org' };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([bad]) }))).toThrow(/contact/);
    const phone = { ...dated, note: 'call 415-555-0123' };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([phone]) }))).toThrow(/contact/);
  });

  it('refuses an event name the history does not have', () => {
    const bad = { ...dated, event: 'permit-approved' };
    expect(() => readWorkedHistory(root({ 'porter-134.json': good([bad]) }))).toThrow(
      /permit-approved|event/
    );
  });

  it('refuses a figure or line name outside the closed lists, and a certificate figure with no day', () => {
    const figure = { thing: permit, figure: 'units', value: 3, document, quote: 'q' };
    const withFigures = (figures: object[], lines: object[] = []) => ({
      ...good([]),
      figures,
      lines
    });
    expect(() => readWorkedHistory(root({ 'porter-134.json': withFigures([figure]) }))).toThrow(
      /figure/
    );
    const undated = { ...figure, figure: 'homes-on-certificate' };
    expect(() => readWorkedHistory(root({ 'porter-134.json': withFigures([undated]) }))).toThrow(
      /day/
    );
    const line = { thing: permit, line: 'homes', value: 3, document, quote: 'q' };
    expect(() => readWorkedHistory(root({ 'porter-134.json': withFigures([], [line]) }))).toThrow(
      /line/
    );
    const ok = { ...undated, day: '2019-06-01' };
    expect(
      readWorkedHistory(root({ 'porter-134.json': withFigures([ok]) }))[0].figures
    ).toHaveLength(1);
  });

  it('refuses a file whose name is not its case id', () => {
    expect(() => readWorkedHistory(root({ 'other.json': good([dated]) }))).toThrow(/other/);
  });
});

describe('the accepted differences', () => {
  const root = (accepted: unknown, cases: string[] = ['porter-134']): string => {
    const dir = mkdtempSync(join(tmpdir(), 'worked-accepted-'));
    mkdirSync(join(dir, WORKED_HISTORY_DIR), { recursive: true });
    mkdirSync(join(dir, 'reference/worked'), { recursive: true });
    for (const id of cases)
      writeFileSync(
        join(dir, `reference/worked/${id}.json`),
        JSON.stringify({
          id,
          title: 't',
          why: 'w',
          written: '2026-12-14',
          records: [{ type: 'permit', id: '201604074244' }],
          projects: [],
          relations: [],
          status: 'open',
          note: 'n'
        })
      );
    if (accepted !== undefined)
      writeFileSync(join(dir, WORKED_HISTORY_DIR, ACCEPTED_FILE), JSON.stringify(accepted));
    return dir;
  };
  const FAULT =
    'permit:201604074244 authorised: the history says 2019-04-15, the reading 2019-03-14';
  const entry = {
    case: 'porter-134',
    fault: FAULT,
    class: 'source-differs',
    why: 'the permit desk says 2019-04-15; the certificate of 14 March 2019 says 2019-03-14'
  };

  it('reads none when the file is absent, and a good list', () => {
    expect(readAcceptedDifferences(root(undefined))).toEqual([]);
    expect(readAcceptedDifferences(root([entry]))).toEqual([entry]);
    expect(readAcceptedDifferences(root([{ ...entry, class: 'owner-to-judge' }]))[0].class).toBe(
      'owner-to-judge'
    );
  });

  it('is not read as a reading', () => {
    expect(readWorkedHistory(root([entry]))).toEqual([]);
  });

  it('refuses a class outside the two, a field missing or extra, and a why of two lines', () => {
    expect(() => readAcceptedDifferences(root([{ ...entry, class: 'wrong' }]))).toThrow(/class/);
    const { why: _why, ...noWhy } = entry;
    expect(_why).toBeTruthy();
    expect(() => readAcceptedDifferences(root([noWhy]))).toThrow(/why/);
    expect(() => readAcceptedDifferences(root([{ ...entry, extra: 1 }]))).toThrow(/extra/);
    expect(() => readAcceptedDifferences(root([{ ...entry, why: 'one\ntwo' }]))).toThrow(
      /one line/
    );
    expect(() => readAcceptedDifferences(root({ entry }))).toThrow(new RegExp(ACCEPTED_FILE));
  });

  it('refuses a case that is not in reference/worked, and one fault listed twice', () => {
    expect(() => readAcceptedDifferences(root([{ ...entry, case: 'nowhere-1' }]))).toThrow(
      /nowhere-1/
    );
    expect(() => readAcceptedDifferences(root([entry, entry]))).toThrow(/twice/);
  });

  it('refuses a contact detail in a fault or a why', () => {
    expect(() =>
      readAcceptedDifferences(root([{ ...entry, why: 'call 415-555-0134 for it' }]))
    ).toThrow(/contact/);
    expect(() =>
      readAcceptedDifferences(root([{ ...entry, fault: 'write to someone@example.org' }]))
    ).toThrow(/contact/);
  });

  it('passes a case whose faults are exactly its accepted ones, and names any other and any stale', () => {
    const accepted = [entry, { ...entry, case: 'other-1', fault: 'other' }];
    expect(acceptedOutcome('porter-134', [FAULT], accepted as never)).toEqual({
      unlisted: [],
      stale: []
    });
    expect(acceptedOutcome('porter-134', [FAULT, 'new fault'], accepted as never)).toEqual({
      unlisted: ['new fault'],
      stale: []
    });
    expect(acceptedOutcome('porter-134', [], accepted as never)).toEqual({
      unlisted: [],
      stale: [FAULT]
    });
  });
});
