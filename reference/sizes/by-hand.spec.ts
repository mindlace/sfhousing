import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { wholeJobs } from '../history/whole-jobs';
import { importsOf } from '../lib/imports';
import { dataDir, writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { handId, layOver, readHandSizes, type HandSize } from './by-hand';
import { jobSizeSchema, thingSizeSchema, type Amount, type JobSize, type ThingSize } from './form';
import { readHistory } from './inputs';
import { readHandSameFloor } from './same-floor-by-hand';

const made = (squareFeet: number, more: Partial<Amount> = {}): Amount => ({
  squareFeet,
  low: squareFeet * 0.5,
  high: squareFeet * 2,
  mark: 'estimated',
  source: 'shape',
  from: ['lot:0001001'],
  ...more
});

const JOB = 'permit:201501019999';
const TOWER = 'permit:201601010001';

const job = (more: Partial<JobSize> = {}): JobSize => ({
  id: JOB,
  permits: ['201501019999', '201601019998'],
  projects: ['permit:201501019999'],
  state: 'delivered',
  added: { office: made(100), retail: made(50) },
  removed: { industrial: made(70) },
  moved: [
    { from: 'retail', to: 'office', amount: made(30) },
    { from: 'office', to: 'housing', amount: null, none: 'no-source' }
  ],
  flags: ['disagree'],
  ...more
});

const tower = (more: Partial<ThingSize> = {}): ThingSize => ({
  thing: TOWER,
  side: 'after',
  total: made(1000),
  byUse: { housing: made(900), retail: made(100) },
  parking: made(200),
  flags: [],
  ...more
});

const DOCUMENTS = [{ title: 'A motion', url: 'https://example.org/motion.pdf' }];
const hand = (more: Partial<HandSize> = {}): HandSize => ({
  thing: JOB,
  part: 'added',
  use: 'office',
  squareFeet: 400,
  low: 360,
  high: 440,
  measure: 'gross',
  built: true,
  documents: DOCUMENTS,
  page: '3',
  why: 'The motion states it.',
  ...more
});
const amountOf = (h: HandSize): Amount => ({
  squareFeet: h.squareFeet,
  low: h.low,
  high: h.high,
  mark: 'stated',
  source: 'by-hand',
  from: [handId(h)]
});

/** The jobs after the entries are laid over them, each still in the form of a size. */
function overJob(entries: HandSize[], over: JobSize = job()): JobSize {
  layOver([], [over], entries);
  return jobSizeSchema.parse(over);
}
function overTower(entries: HandSize[], over: ThingSize = tower()): ThingSize {
  layOver([over], [], entries);
  return thingSizeSchema.parse(over);
}

describe('layOver', () => {
  it('puts a hand size in place of the made one and keeps the other uses', () => {
    const entry = hand();
    expect(overJob([entry])).toEqual({
      ...job(),
      added: { office: amountOf(entry), retail: made(50) }
    });
    const gone = hand({ thing: 'permit:201601019998', part: 'removed', use: 'housing' });
    expect(overJob([gone])).toEqual({
      ...job(),
      removed: { industrial: made(70), housing: amountOf(gone) }
    });
  });

  it('puts the moves to a use in place of the made ones to it, and keeps the others', () => {
    const from = hand({ part: 'moved', usedBefore: 'industrial' });
    const parked = hand({ part: 'moved', usedBefore: 'parking', squareFeet: 390 });
    const { moved } = overJob([from, parked]);
    expect(moved).toEqual([
      job().moved[1],
      { from: 'industrial', to: 'office', amount: amountOf(from) },
      { from: 'parking', to: 'office', amount: amountOf(parked) }
    ]);
    const unsaid = hand({ part: 'moved' });
    expect(overJob([unsaid]).moved[1].from).toBe('unknown');
  });

  it('adds up a building again from its uses', () => {
    const entry = hand({ thing: TOWER, part: 'total', use: 'retail' });
    const after = overTower([entry]);
    expect(after.byUse).toEqual({ housing: made(900), retail: amountOf(entry) });
    expect(after.total).toEqual({
      squareFeet: 1300,
      low: 810,
      high: 2240,
      mark: 'estimated',
      source: 'by-hand',
      from: [handId(entry), 'lot:0001001']
    });
    expect(after.parking).toEqual(made(200));
  });

  it('gives a size where the step had none, with no reason for none', () => {
    const none = { added: {}, removed: {}, moved: [], none: 'no-source' as const };
    expect(overJob([hand()], job(none)).none).toBeUndefined();
    const entry = hand({ thing: TOWER, part: 'total', use: 'housing' });
    const bare = tower({ total: null, byUse: {}, parking: null, none: 'no-source' });
    const after = overTower([entry], bare);
    expect(after.total).toEqual(amountOf(entry));
    expect(after.none).toBeUndefined();
  });

  it('takes a size of no known use for the whole of its side', () => {
    const whole = hand({ use: 'unknown' });
    const { added, removed } = overJob([whole]);
    expect(added).toEqual({ unknown: amountOf(whole) });
    expect(removed).toEqual(job().removed);
    const part = hand({ use: 'retail' });
    expect(Object.keys(overJob([part, whole]).added).sort()).toEqual(['retail', 'unknown']);
  });

  it('refuses an entry whose thing is not in the history', () => {
    const nobody = 'permit:209901010000';
    expect(() => overJob([hand({ thing: nobody })])).toThrow(`${nobody}#added:office`);
    expect(() => overTower([hand({ thing: nobody, part: 'total' })])).toThrow(nobody);
  });

  it('refuses an entry whose part is not of the thing, or whose thing is in no total', () => {
    expect(() => overJob([hand({ part: 'total' })])).toThrow('names no building');
    expect(() => overTower([hand({ thing: TOWER })])).toThrow('names no job');
    expect(() => overJob([hand()], job({ notCounted: 'same-rooms' }))).toThrow('same-rooms');
    const repeat = tower({ total: null, byUse: {}, parking: null, sameAs: 'permit:2' });
    expect(() => overTower([hand({ thing: TOWER, part: 'total' })], repeat)).toThrow('permit:2');
  });

  it('refuses two entries for one size of one job, by two of its permits', () => {
    const other = hand({ thing: 'permit:201601019998' });
    expect(() => overJob([hand(), other])).toThrow('twice');
  });
});

describe('the files', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'by-hand-'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const read = (...sizes: object[]): HandSize[] => {
    writeJson(join(root, 'reference/hand/sizes.json'), { sizes });
    return readHandSizes(root);
  };

  it('reads what is written, and nothing while there is no file', () => {
    expect(readHandSizes(join(root, 'none'))).toEqual([]);
    expect(readHandSameFloor(join(root, 'none'))).toEqual([]);
    expect(read(hand())).toEqual([hand()]);
  });

  it('refuses an entry with no document', () => {
    expect(() => read(hand({ documents: [] }))).toThrow('documents');
    expect(() => read(hand({ documents: [{ title: 'A motion', url: 'a motion' }] }))).toThrow(
      'url'
    );
  });

  it('refuses a size out of its range, a use before of no move, and one size twice', () => {
    expect(() => read(hand({ low: 400 }))).toThrow('both sides');
    expect(() => read(hand({ usedBefore: 'retail' }))).toThrow('usedBefore');
    expect(() => read(hand({ part: 'moved', usedBefore: 'office' }))).toThrow('usedBefore');
    expect(() => read(hand(), hand({ squareFeet: 410 }))).toThrow('read twice');
    const moves = [hand({ part: 'moved' }), hand({ part: 'moved', usedBefore: 'retail' })];
    expect(read(...moves)).toHaveLength(2);
  });

  it('refuses one floor of a permit and itself', () => {
    const write = (permits: string[]) =>
      writeJson(join(root, 'reference/hand/same-floor.json'), {
        pairs: [{ permits, why: 'The second names the first.', documents: DOCUMENTS }]
      });
    write([JOB, TOWER]);
    expect(readHandSameFloor(root)[0].permits).toEqual([JOB, TOWER]);
    write([JOB, JOB]);
    expect(() => readHandSameFloor(root)).toThrow('two permits');
  });
});

describe('the committed files', () => {
  const sizes = readHandSizes(repoRoot);

  it('names none of the 15 large buildings', () => {
    const path = join(repoRoot, 'reference/known/large-buildings.json');
    const large = (
      JSON.parse(readFileSync(path, 'utf8')) as { buildings: { thing: string }[] }
    ).buildings.map((b) => b.thing);
    expect(large).toHaveLength(15);
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.filter((s) => large.includes(s.thing))).toEqual([]);
  });

  it('names only jobs, buildings and demolitions of the history', () => {
    const { things, projects } = readHistory(dataDir(repoRoot));
    const inJob = new Set(wholeJobs(projects, things).flatMap((j) => j.permits));
    const isThere = ({ thing, part }: HandSize): boolean =>
      part === 'total'
        ? ['building', 'demolition'].includes(things.get(thing)?.thing.values.kind ?? '')
        : inJob.has(thing.replace(/^permit:/, ''));
    expect(sizes.filter((s) => !isThere(s)).map((s) => s.thing)).toEqual([]);
    const floors = readHandSameFloor(repoRoot).flatMap((p) => p.permits);
    expect(floors.length).toBeGreaterThan(0);
    expect(floors.filter((key) => !things.has(key))).toEqual([]);
  }, 60_000);

  it('is imported by step.ts and known.ts alone', () => {
    const files = (folder: string): string[] =>
      readdirSync(join(repoRoot, folder), { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
        .map((name) => `${folder}/${name}`);
    const all = [...files('reference'), ...files('replay')];
    const readers = all.filter((f) =>
      importsOf(repoRoot, f).some((t) => t.replace(/\.ts$/, '') === 'reference/sizes/by-hand')
    );
    const may = ['reference/sizes/step.ts', 'reference/sizes/known.ts'];
    expect(readers.filter((f) => !may.includes(f))).toEqual([]);
    const named = all.filter((f) =>
      readFileSync(join(repoRoot, f), 'utf8').includes('hand/sizes.json')
    );
    expect(named).toEqual(['reference/sizes/by-hand.ts']);
  });
});
