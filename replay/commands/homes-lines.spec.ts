import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readJson, writeJson } from '../../reference/lib/store';
import { main, type Io } from '../cli';
import { differences, homesLines, run, type HomesLines } from './homes-lines';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
/** The first reading of the whole history, with nothing kept, takes minutes. */
const WHOLE = 900_000;

const empty = (): HomesLines => ({
  projects: {},
  figures: {},
  kinds: {},
  things: {},
  record: {},
  guesses: { 'record-years': {}, 'pace-model': {} }
});
const lines = (project: Record<string, string | number>): HomesLines => ({
  ...empty(),
  projects: { 'permit:1': project }
});

describe('the differences of two sets of homes lines', () => {
  it('names a homes line that moved', () => {
    expect(differences(lines({ homesDelivered: 74 }), lines({ homesDelivered: 73 }))).toEqual([
      'projects permit:1 homesDelivered 74 -> 73'
    ]);
  });

  it('names a line that went and one that came', () => {
    expect(differences(lines({ homesAltered: 3 }), lines({ homesRemoved: 2 }))).toEqual([
      'projects permit:1 homesAltered 3 -> absent',
      'projects permit:1 homesRemoved absent -> 2'
    ]);
  });

  it('names a project that went', () => {
    expect(differences(lines({ state: 'open' }), empty())).toEqual([
      'projects permit:1 state open -> absent'
    ]);
  });

  it('says nothing of a new project with no homes figure', () => {
    expect(differences(empty(), lines({ state: 'open', mark: 'settled' }))).toEqual([]);
  });

  it('names a new project with a homes figure', () => {
    expect(differences(empty(), lines({ state: 'open', homesPermitted: 4 }))).toEqual([
      'projects permit:1 homesPermitted absent -> 4',
      'projects permit:1 state absent -> open'
    ]);
  });

  it('names a new thing of a kind the replay reads', () => {
    const after = { ...empty(), kinds: { 'permit:9': 'alteration' } };
    expect(differences(empty(), after)).toEqual(['kinds permit:9 absent -> alteration']);
  });

  it('names a mark, a state and a heard day that moved', () => {
    const before = lines({ mark: 'settled', state: 'open', lastHeardOf: 'withdrawn 2001-01-02' });
    const after = lines({ mark: 'unsettled', state: 'ended', lastHeardOf: 'withdrawn 2001-01-03' });
    expect(differences(before, after)).toEqual([
      'projects permit:1 lastHeardOf withdrawn 2001-01-02 -> withdrawn 2001-01-03',
      'projects permit:1 mark settled -> unsettled',
      'projects permit:1 state open -> ended'
    ]);
  });

  it('names a figure, a record cell and a guess cell that moved', () => {
    const at = (n: number): HomesLines => ({
      ...empty(),
      figures: { 'permit:1#homesAfter#reported:2019': n },
      record: { 'pace/x|2005': `value ${n}` },
      guesses: { 'record-years': {}, 'pace-model': { 'pace/x|2005': `[${n}]` } }
    });
    expect(differences(at(1), at(2))).toEqual([
      'figures permit:1#homesAfter#reported:2019 1 -> 2',
      'record pace/x|2005 value 1 -> value 2',
      'guesses pace-model pace/x|2005 [1] -> [2]'
    ]);
  });

  const figured = (figures: Record<string, number>): HomesLines => ({ ...empty(), figures });
  const key = (name: string) => `permit:1#${name}#first-certificate`;

  it('names an income tier that moved', () => {
    const tier = key('veryLow');
    expect(differences(figured({ [tier]: 4 }), figured({ [tier]: 5 }))).toEqual([
      `figures ${tier} 4 -> 5`
    ]);
  });

  it('names an affordable count that went and one that came', () => {
    const count = key('affordableHomes');
    expect(differences(figured({ [count]: 5 }), empty())).toEqual([`figures ${count} 5 -> absent`]);
    expect(differences(empty(), figured({ [count]: 5 }))).toEqual([`figures ${count} absent -> 5`]);
  });

  it('says nothing of a new figure of floor area', () => {
    const after = figured({
      [key('floorAreaAfter:office')]: 900,
      [key('floorAreaBefore:parking')]: 100,
      [key('officeAllocated')]: 800,
      [key('existingStories')]: 2,
      // The second entry of one event and day, which its id numbers.
      'case:1#officeAllocated#office-approved:2021-09-02#2': 700
    });
    expect(differences(empty(), after)).toEqual([]);
  });

  it('names a figure of floor area that changed or went', () => {
    const area = key('floorAreaAfter:office');
    const stories = key('existingStories');
    const before = figured({ [area]: 900, [stories]: 2 });
    expect(differences(before, figured({ [area]: 901 }))).toEqual([
      `figures ${stories} 2 -> absent`,
      `figures ${area} 900 -> 901`
    ]);
  });

  it('names a thing whose state or heard day moved', () => {
    const at = (state: string, lastHeardOf: string): HomesLines => ({
      ...empty(),
      things: { 'permit:1': { state, lastHeardOf } }
    });
    expect(differences(at('open', 'reported 2018'), at('delivered', 'reported 2019'))).toEqual([
      'things permit:1 lastHeardOf reported 2018 -> reported 2019',
      'things permit:1 state open -> delivered'
    ]);
  });
});

describe('the lines of work space', () => {
  const cells = (record: Record<string, string>): HomesLines => ({
    ...empty(),
    record,
    guesses: { 'record-years': record, 'pace-model': {} }
  });
  const office = 'work/authorised-office';

  it('takes a new line of work space for no difference, on the record and on a guess', () => {
    const after = cells({ [`${office}|2005`]: 'value 1', [`${office}|2006`]: 'value 2' });
    expect(differences(empty(), after)).toEqual([]);
  });

  it('still tells a new line of homes, a changed one and one that is gone', () => {
    const before = cells({ 'pace/changed|2005': 'value 1', 'pace/gone|2005': 'value 1' });
    const after = cells({
      'pace/changed|2005': 'value 2',
      'pace/new|2005': 'value 1',
      [`${office}|2005`]: 'value 1'
    });
    const told = [
      'pace/changed|2005 value 1 -> value 2',
      'pace/gone|2005 value 1 -> absent',
      'pace/new|2005 absent -> value 1'
    ];
    expect(differences(before, after)).toEqual([
      ...told.map((line) => `record ${line}`),
      ...told.map((line) => `guesses record-years ${line}`)
    ]);
  });

  it('tells a changed line of work space that was saved', () => {
    const before = cells({ [`${office}|2005`]: 'value 1', [`${office}|2006`]: 'value 1' });
    // A year that a saved line did not have is a change of that line.
    const after = cells({ [`${office}|2005`]: 'value 2', [`${office}|2007`]: 'value 1' });
    const told = [
      `${office}|2005 value 1 -> value 2`,
      `${office}|2006 value 1 -> absent`,
      `${office}|2007 absent -> value 1`
    ];
    expect(differences(before, after)).toEqual([
      ...told.map((line) => `record ${line}`),
      ...told.map((line) => `guesses record-years ${line}`)
    ]);
  });
});

describe('the committed history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homes-lines-'));
  const file = join(dir, 'lines.json');
  let held: HomesLines;

  async function told(command: (io: Io) => Promise<number>) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await command({ out: (l) => out.push(l), err: (l) => err.push(l) });
    return { code, out, err };
  }
  /** The command as it is typed, which reads the whole history. */
  const ran = (...args: string[]) => told((io) => main(['homes-lines', ...args], io));
  /** The command on the lines read already. */
  const ranOnHeld = (...args: string[]) => told((io) => run(args, io, () => held));

  beforeAll(() => {
    held = homesLines(REPO_ROOT);
  }, WHOLE);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is read whole', () => {
    expect(Object.keys(held.projects).length).toBeGreaterThan(80_000);
    expect(Object.keys(held.kinds).length).toBeGreaterThan(100_000);
    expect(new Set(Object.values(held.kinds))).toEqual(
      new Set(['planning-case', 'building', 'alteration', 'demolition'])
    );
    // A building's certificates each keep their homes.
    expect(
      Object.keys(held.figures).filter((k) => k.startsWith('permit:200806275522#homes#certificate'))
        .length
    ).toBeGreaterThan(1);
    expect(Object.keys(held.record).length).toBeGreaterThan(100);
    for (const guess of Object.values(held.guesses))
      expect(Object.keys(guess).length).toBeGreaterThan(100);
  });

  it("holds a known project's and a known building's lines", () => {
    expect(held.projects['case:2004.0482']).toEqual({
      entitledLessPermitted: 2,
      homesDelivered: 43,
      homesEntitled: 43,
      homesPermitted: 41,
      netHomesCompletedHousingProduction: 41,
      firstHeardOf: 'application-filed 2004-05-19',
      lastHeardOf: 'closed 2021-05-27',
      mark: 'unsettled',
      state: 'delivered'
    });
    const of = 'permit:200806275522';
    expect(held.figures[`${of}#affordableHomes#first-certificate`]).toBe(5);
    expect(held.figures[`${of}#moderate#first-certificate`]).toBe(4);
    expect(held.figures[`${of}#stories#permit-issued`]).toBe(4);
    expect(held.kinds[of]).toBe('building');
    expect(held.things[of]).toEqual({
      state: 'delivered',
      firstHeardOf: 'permit-filed 2008-06-27',
      lastHeardOf: 'reported 2019'
    });
  });

  it('could not run against a file that lacks a section', async () => {
    const lacking = join(dir, 'lacking.json');
    const { record: _record, ...noRecord } = empty();
    for (const saved of [noRecord, { ...empty(), guesses: { 'record-years': {} } }, []]) {
      writeJson(lacking, saved);
      const got = await ran('--against', lacking);
      expect(got.code).toBe(2);
      expect(got.err.join('\n')).toContain(lacking);
    }
  });

  it(
    'saves the lines and compares them with no difference, then names one',
    async () => {
      expect((await ranOnHeld('--out', file)).code).toBe(0);
      // Read a second time, the history gives the same lines.
      expect(await ran('--against', file)).toEqual({ code: 0, out: ['no difference'], err: [] });
      const saved = readJson<HomesLines>(file)!;
      const [thing, kind] = Object.entries(saved.kinds)[0];
      writeJson(file, { ...saved, kinds: { ...saved.kinds, [thing]: 'other' } });
      expect(await ranOnHeld('--against', file)).toEqual({
        code: 1,
        out: [`kinds ${thing} other -> ${kind}`],
        err: []
      });
    },
    WHOLE
  );

  it('could not run without a file to write or to compare', async () => {
    for (const args of [[], ['--out'], ['--nonsense', file], ['--against', file, 'x']])
      expect((await ran(...args)).code).toBe(2);
    expect((await ran('--against', join(dir, 'none.json'))).code).toBe(2);
  });
});
