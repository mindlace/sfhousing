import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DerivedItem, Subject } from '../lib/claim';
import type { HistoryEvent } from './kinds';
import type { ThingSummary } from './summary';
import { WORKED_HISTORY_DIR, historyFaults, readWorkedHistory, type WorkedHistory } from './worked';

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
  thing: item({ id: 'thing#permit:201604074244', event: 'history-thing' }),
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
        figures: [
          {
            thing: permit,
            event: 'final-certificate',
            figure: 'units',
            value,
            document,
            quote: 'q'
          }
        ]
      });
    const history = ofThing(summaryOf([], [['final-certificate', 'units', 12]]));
    expect(historyFaults(w(12), history)).toEqual([]);
    expect(historyFaults(w(14), history)).toEqual([
      'permit:201604074244 final-certificate units: the history says 12, the reading 14'
    ]);
    expect(historyFaults(w(14), ofThing(summaryOf([])))).toEqual([
      'permit:201604074244 final-certificate units: the history says absent, the reading 14'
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

  it('refuses a file whose name is not its case id', () => {
    expect(() => readWorkedHistory(root({ 'other.json': good([dated]) }))).toThrow(/other/);
  });
});
