import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projectsDir, thingsDir } from '../../reference/history/output';
import { dataDir, readJson, writeJson, type FileEntry } from '../../reference/lib/store';
import type { Amount, JobSize, Spreads, ThingSize } from '../../reference/sizes/form';
import { rangeOfSum } from '../../reference/sizes/range';
import { readSizes } from '../../reference/sizes/read';
import { WINDOW, yearOf } from '../lib/days';
import { duringRun } from '../lib/during-run';
import { writeData } from '../lib/files';
import type {
  DatedEvent,
  EventName,
  FloorIn,
  FloorJob,
  FloorMove,
  ReplayedHistory
} from '../lib/form';
import { FLOOR_USES } from '../../reference/lib/uses';
import { floorItems } from '../measures/work/counted';
import { size as sizesFamily } from '../measures/work/size';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { datedFloor, floorKey, recordFloor, type RecordFloor } from './floor';
import { theRecord } from './sites';

const REPO = resolve(import.meta.dirname, '../..');

const amount = (squareFeet: number, more: Partial<Amount> = {}): Amount => ({
  squareFeet,
  low: squareFeet / 2,
  high: squareFeet * 2,
  mark: 'stated',
  source: 'planning',
  from: ['lot:0001001'],
  ...more
});

/** The history's days by its own names. */
type Days = Record<string, string>;
type Row = { id: string; [field: string]: unknown };

/** The files of a small record: things with their days and figures, their sizes, and jobs. */
class Files {
  readonly things: Row[] = [];
  readonly events: Row[] = [];
  readonly figures: Row[] = [];
  readonly unsure: Row[] = [];
  readonly claims: Row[] = [];
  readonly sizes: ThingSize[] = [];
  readonly jobs: JobSize[] = [];
  readonly members: Row[] = [];

  thing(id: string, kind: string, days: Days, values: Record<string, string> = {}): string {
    const about = { type: id.split(':')[0], id: id.split(':')[1] };
    const isOver = 'first-certificate' in days || 'permit-completed' in days;
    const state = isOver ? 'delivered' : 'open';
    this.things.push({ id, about, values: { kind, state, lots: '', ...values } });
    for (const [event, day] of Object.entries(days)) {
      const when = day.length === 4 ? { year: Number(day) } : { day };
      const claimed = JSON.stringify([when, { day: '1999-09-09' }]);
      this.events.push({ id: `${id}:${event}`, about, when, values: { event, claimed } });
    }
    return id;
  }

  /** Its id, as a size names it. */
  figure(of: string, name: string, value: number, day: string | null): string {
    const id = `figure#${of}:${day}:${name}`;
    const about = { type: of.split(':')[0], id: of.split(':')[1] };
    const when = day === null ? null : { day };
    this.figures.push({ id, about, when, figures: { value }, values: { figure: name } });
    return id;
  }

  size(thing: string, more: Partial<ThingSize>): string {
    const none = more.total || more.sameAs ? {} : { none: 'no-source' as const };
    const size = { thing, side: 'after' as const, total: null, byUse: {}, parking: null };
    this.sizes.push({ ...size, flags: [], ...none, ...more });
    return thing;
  }

  job(permits: string[], more: Partial<JobSize>): string {
    const ids = permits.map((id) => id.split(':')[1]);
    const row = { id: ids[0], permits: ids, projects: [permits[0]], state: 'delivered' as const };
    const empty = { added: {}, removed: {}, moved: [], flags: [] };
    this.jobs.push({ ...row, ...empty, none: 'no-source', ...more });
    return permits[0];
  }

  write(root: string): void {
    const data = dataDir(root);
    const folder = (dir: string, rows: unknown[]): FileEntry[] =>
      writeData(dir, { all: rows }, {}).files;
    const things = thingsDir(data);
    writeJson(join(things, 'manifest.json'), {
      ...{ form: 1, quality: 5, key: 'things-key' },
      files: {
        things: folder(join(things, 'things'), this.things),
        events: folder(join(things, 'events'), this.events),
        figures: folder(join(things, 'figures'), this.figures),
        unsure: folder(join(things, 'unsure'), this.unsure)
      }
    });
    const evidence = join(data, 'evidence');
    const permits = 'datasf-permits-use';
    writeJson(join(evidence, 'manifest.json'), {
      key: 'evidence-key',
      sources: [{ id: permits, files: folder(join(evidence, permits), this.claims) }]
    });
    writeJson(join(projectsDir(data), 'manifest.json'), {
      ...{ form: 1, quality: 5, key: 'p' },
      files: { members: folder(join(projectsDir(data), 'members'), this.members) }
    });
    const sizes = join(data, 'sizes');
    const committed = join(dataDir(REPO), 'sizes');
    writeJson(join(sizes, 'spreads.json'), readJson(join(committed, 'spreads.json')));
    writeJson(join(sizes, 'manifest.json'), {
      key: 'sizes-key',
      spreads: readJson<{ spreads: string }>(join(committed, 'manifest.json'))!.spreads,
      things: folder(join(sizes, 'things'), this.sizes),
      jobs: folder(join(sizes, 'jobs'), this.jobs),
      projects: folder(join(sizes, 'projects'), []),
      lots: folder(join(sizes, 'lots'), [])
    });
  }
}

const f = new Files();
const built = { authorised: '2010-01-01', 'permit-completed': '2012-01-01' };
const single = (use: 'office' | 'housing', squareFeet: number, more: Partial<Amount> = {}) => ({
  total: amount(squareFeet, more),
  byUse: { [use]: amount(squareFeet, more) }
});

// A building sized by two figures of its case, one of them later.
const plan = f.thing('case:2004.1', 'planning-case', { 'application-filed': '2004-02-01' });
const early = f.figure(plan, 'floorAreaAfter:office', 9000, '2004-02-01');
const late = f.figure(plan, 'floorAreaAfter:office', 8000, '2006-05-01');
const shops = f.figure(plan, 'floorAreaAfter:retail', 1000, '2004-02-01');
f.figure(plan, 'floorAreaAfter:hotel', 0, '2004-02-01');
f.figure(plan, 'floorAreaAfter:parking', 5000, '2004-02-01');
f.figure(plan, 'floorAreaBefore:industrial', 700, '2004-02-01');
const bare = f.thing('case:2004.2', 'planning-case', { 'application-filed': '2004-02-01' });
const dated = f.size(
  f.thing('permit:200601010001', 'building', built, { usesAfter: 'medical,office' }),
  {
    total: amount(9000, { from: [early, shops] }),
    byUse: {
      retail: amount(1000, { from: [early, shops] }),
      office: amount(8000, { from: [late] })
    }
  }
);
const rolled = f.size(
  f.thing('permit:200601010002', 'building', built, { usesAfter: '' }),
  single('office', 5000, { source: 'roll' })
);
const shared = f.size(f.thing('permit:200601010003', 'building', built), {
  total: amount(9000, { source: 'roll' }),
  byUse: { office: amount(9000, { from: ['lot:0001001', early] }) }
});
const undated = f.size(
  f.thing('permit:200601010004', 'building', built),
  single('office', 700, { from: [f.figure(plan, 'officeAllocated', 700, null)] })
);
const twin = f.size(f.thing('permit:200601010005', 'building', built, { usesAfter: 'office' }), {
  sameAs: dated
});
f.figure(twin, 'homesPermitted', 7, '2006-01-01');
const cleared = f.size(
  f.thing(
    'permit:200601010006',
    'demolition',
    { 'permit-completed': '2009-01-01' },
    {
      ...{ usesBefore: 'industrial', usesAfter: 'housing' }
    }
  ),
  { side: 'before' }
);
f.figure(cleared, 'homesPermitted', 7, '2006-01-01');

/** 21 of `homes` homes around 1,000 square feet a home, and as many smaller ones of before 2005. */
for (let i = 0; i < 21; i += 1)
  for (const [homes, name] of [
    [7, 'g'],
    [1, 'h']
  ] as const) {
    for (const [year, perHome] of [
      [2010, 1000],
      [2001, 400]
    ]) {
      const days = { authorised: `${year}-01-01` };
      const id = f.thing(`permit:${name}${year}${i}`, 'building', days, { usesAfter: 'housing' });
      f.figure(id, 'homesPermitted', homes, `${year}-01-01`);
      f.size(id, single('housing', homes * (perHome + (i - 10) * 10)));
    }
  }
const unsized = (id: string, uses: string | null, homes: number): string => {
  const values: Record<string, string> = uses === null ? {} : { usesAfter: uses };
  f.thing(id, 'building', built, values);
  if (homes > 0) {
    f.figure(id, 'homesPermitted', 99, '2005-01-01');
    f.figure(id, 'homesPermitted', homes, '2006-01-01');
  }
  return f.size(id, {});
};
const homesAlone = unsized('permit:200601010010', 'housing', 10);
const overShops = unsized('permit:200601010011', 'housing,retail', 10);
const usesNotAsked = unsized('permit:200601010012', null, 10);
const offices = unsized('permit:200601010013', 'office', 0);
/** What no floor is: a garage, whose code S-2 is listed as industrial. */
const noFloor = (thing: string) => ({
  total: amount(0, { source: 'form', from: [`form:${thing}`] }),
  parking: amount(9000, { source: 'roll' })
});
const parkingAlone = 'permit:200601010014';
f.thing(parkingAlone, 'building', built, { usesAfter: 'industrial' });
f.size(parkingAlone, noFloor(parkingAlone));
const garageGone = 'permit:200601010015';
f.thing(garageGone, 'demolition', built, { usesBefore: 'industrial' });
f.size(garageGone, { side: 'before', ...noFloor(garageGone) });
const homesOfNoFloor = 'permit:200601010016';
f.thing(homesOfNoFloor, 'building', built, { usesAfter: 'housing,retail' });
f.figure(homesOfNoFloor, 'homesPermitted', 2, '2006-01-01');
f.size(homesOfNoFloor, noFloor(homesOfNoFloor));

// Jobs.
const altering = (id: string, days: Days, values: Record<string, string> = {}): string =>
  f.thing(`permit:${id}`, 'space-alteration', days, values);
const adds = (chance: number) => ({
  addsFloorArea: 'yes',
  addsFloorAreaChance: String(chance)
});
const ofAJob = f.figure('permit:201001010001', 'floorAreaAdded:office', 900, '2010-07-01');
const twoYears = f.job(
  [
    altering(
      '201001010001',
      {
        'permit-filed': '2010-02-01',
        'permit-issued': '2010-05-01',
        authorised: '2010-06-01',
        'work-began': '2010-07-01',
        'permit-completed': '2011-08-01',
        'first-certificate': '2011-07-01',
        ended: '2011-09-01'
      },
      { ...adds(0.6), usesAfter: 'retail,office', lots: '0002002,0001001' }
    ),
    altering(
      '201001010002',
      { 'permit-filed': '2010-01-01', 'permit-completed': '2013-08-01' },
      { ...adds(0.8), changesUse: 'unsure', changesUseChance: '0.4', lots: '0001001' }
    ),
    altering(
      '201001010003',
      { 'permit-filed': '2010-03-01', 'permit-issued': '2010-04-01' },
      { addsFloorArea: 'unsure', addsFloorAreaChance: '0.3', usesAfter: 'office' }
    )
  ],
  {
    ...{ projects: ['case:2', 'case:1'], none: undefined },
    added: { office: amount(900, { from: [ofAJob] }) }
  }
);
const notCounted = f.job([altering('201001010010', built, { changesUse: 'yes' })], {
  notCounted: 'no-change'
});
const changing = f.job(
  [altering('201001010011', built, { changesUse: 'yes', changesUseChance: '0.7' })],
  {
    moved: [
      { from: 'office', to: 'housing', amount: null, none: 'no-source' },
      { from: 'retail', to: 'retail', amount: amount(300) }
    ]
  }
);
const usesUnknown = f.job(
  [altering('201001010020', built, { changesUse: 'yes', changesUseChance: '0.7' })],
  { moved: [{ from: 'unknown', to: 'unknown', amount: null, none: 'no-source' }] }
);
/** Unsure of all three, and yet its sizes hold floor for each. */
const movedAnyway = f.job(
  [
    altering('201001010021', built, {
      ...{ addsFloorArea: 'unsure', addsFloorAreaChance: '0.3' },
      ...{ changesUse: 'unsure', changesUseChance: '0.3' },
      ...{ homesFromGarage: 'unsure', homesFromGarageChance: '0.3' }
    })
  ],
  {
    added: { office: amount(100) },
    moved: [
      { from: 'office', to: 'retail', amount: amount(300) },
      { from: 'parking', to: 'housing', amount: amount(536) }
    ]
  }
);
const garageToShop = f.job([altering('201001010022', built)], {
  moved: [{ from: 'parking', to: 'retail', amount: amount(300) }]
});
const told = f.job([altering('201001010012', built, adds(0.9))], {
  moved: [{ from: 'office', to: 'retail', amount: amount(300) }],
  flags: ['told-as-moved']
});
const open = f.job([altering('201001010013', { 'permit-filed': '2010-01-01' }, adds(0.9))], {
  state: 'open'
});
/** Given up in 2011, and so in no job. */
const givenUp = altering(
  '201001010014',
  { 'permit-filed': '2010-01-01', 'permit-issued': '2010-05-01', withdrawn: '2011-01-01' },
  {
    ...{ ...adds(0.7), changesUse: 'yes', changesUseChance: '0.8', state: 'ended' },
    ...{ usesBefore: 'industrial,office', usesAfter: 'office,retail', lots: '0001001' }
  }
);
f.figure(givenUp, 'floorAreaAdded:retail', 400, '2010-05-01');
f.figure(givenUp, 'floorAreaConverted:retail', 700, '2010-05-01');
f.figure(givenUp, 'floorAreaAdded:parking', 90, '2010-05-01');
f.members.push({ id: 'm1', about: { type: 'permit', id: '201001010014' }, link: { id: 'case:9' } });
altering(
  '201001010015',
  { 'permit-filed': '2010-01-01', withdrawn: '2011-01-01' },
  {
    ...{ addsFloorArea: 'unsure', addsFloorAreaChance: '0.3', state: 'ended' }
  }
);
const madeHomes = { homesFromGarage: 'yes', homesFromGarageChance: '0.9' };
const garage = (id: string, homes: number | null, squareFeet: number | null): string => {
  const permit = altering(id, built, madeHomes);
  if (homes !== null) f.figure(permit, 'netHomesHousingProduction', homes, '2012-01-01');
  const size = squareFeet === null ? null : amount(squareFeet);
  const move = { from: 'parking', to: 'housing', amount: size } as const;
  return f.job([permit], { moved: [size ? move : { ...move, none: 'no-source' }] });
};
for (let i = 0; i < 21; i += 1) {
  garage(`2010020100${10 + i}`, i % 2 === 0 ? null : 1, 536 + (i - 10) * 10);
  garage(`2010030100${10 + i}`, 2, 1230 + (i - 10) * 10);
}
const noHomesCounted = garage('201004010001', null, null);
const twoHomes = garage('201004010002', 2, null);

// Permits that nobody could judge.
const leftOut = (id: string, figures: Record<string, number>, completed: string | null) => {
  const about = { type: 'permit', id };
  f.unsure.push({ id: `unsure#permit:${id}`, about, figures, values: {} });
  f.claims.push({ id: `${id}:filed`, about, event: 'filed', when: { day: '2015-12-01' } });
  if (completed)
    f.claims.push({ id: `${id}:done`, about, event: 'completed', when: { day: completed } });
};
// Finished two years after its number was given; never finished; and an old number.
leftOut('201601010001', { adds_floor_area: 0.44, homes_from_garage: 0.54 }, '2018-03-01');
leftOut('201601010002', { adds_floor_area: 0.45, changes_use: 0.45 }, null);
leftOut('201701010001', { removes_floor_area: 0.4 }, '2018-03-01');
leftOut('8706937', { changes_use: 0.41 }, '2006-03-01');
// Its day of completion cannot be right.
leftOut('201601010003', { adds_floor_area: 0.46 }, null);
f.claims.push({
  ...{ id: 'wrong:done', about: { type: 'permit', id: '201601010003' }, event: 'completed' },
  ...{ when: { day: '2018-04-01' }, implausible: { rule: 'a-rule', reason: 'before its filing' } }
});
const unsureUse = { changesUse: 'unsure', changesUseChance: '0.35' };
f.thing('permit:201801010001', 'alteration', { 'permit-completed': '2019-01-01' }, unsureUse);
f.thing('permit:201801010002', 'unresolved', { 'permit-filed': '2018-01-01' }, unsureUse);

// Two permits of one job that say the same, and one whose floor is a building's.
const unsureJob = f.job(
  [
    altering('201901010001', { 'permit-completed': '2019-06-01' }, unsureUse),
    altering(
      '201901010002',
      { 'permit-completed': '2020-06-01' },
      { changesUse: 'unsure', changesUseChance: '0.37' }
    )
  ],
  {}
);
f.job([altering('201901010003', built, unsureUse)], { notCounted: 'floor-of-a-building' });

describe('the floor of a small record', () => {
  let root: string;
  let floor: RecordFloor;
  const of = (id: string): FloorIn => floor.byThing.get(id)!;
  const jobOf = (id: string): FloorJob | undefined => floor.jobs.find((j) => j.id === id);

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'replay-floor-'));
    f.write(root);
    floor = recordFloor(root);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('gives a building its size by use, and the uses that have none', () => {
    expect(of(dated)).toMatchObject({
      uses: ['office', 'retail', 'medical'],
      total: { squareFeet: 9000 },
      byUse: { office: { squareFeet: 8000 }, retail: { squareFeet: 1000 } }
    });
    expect(of(dated).byUse).not.toHaveProperty('medical');
    expect(of(shared).uses).toEqual(['office']);
  });

  it('gives a demolition what stood before it, and no estimate', () => {
    expect(of(cleared)).toEqual({ uses: ['industrial'], total: null, byUse: {}, known: null });
  });

  it('gives a building or a demolition of no floor no use, whatever is listed', () => {
    for (const id of [parkingAlone, garageGone])
      expect(of(id)).toMatchObject({ uses: [], total: { squareFeet: 0 }, byUse: {}, known: null });
    // But for its homes, which are counted all the same.
    expect(of(homesOfNoFloor)).toMatchObject({ uses: ['housing'], total: { squareFeet: 0 } });
  });

  it('has a garage in no line of floor, sized or lacking a size, nor among the smallest', () => {
    const events = { authorised: '2010-05-01', completed: '2012-01-01' };
    const garage = building({ events, floor: of(parkingAlone) });
    const demolished = building({ events, kind: 'demolition', floor: of(garageGone) });
    const history = historyOf([garage, demolished]);
    for (const step of ['authorised', 'completed', 'demolished'] as const)
      expect(floorItems(history, step, FLOOR_USES), step).toEqual([]);
    const office = building({ events, floor: of(rolled) });
    const smallest = (...things: (typeof office)[]) =>
      cellOf(sizesFamily.read(historyOf(things), CONTEXT), 'work/buildings-by-size', 'under 1,000');
    expect(smallest(office, garage)).toEqual(smallest(office));
  });

  it('dates a size by its latest figure, and one from the roll by nothing', () => {
    expect(of(dated).known).toBe('2006-05-01');
    expect(of(rolled).known).toBeNull();
    // One of the two that it rests on has no day.
    expect(of(shared).known).toBeNull();
    expect(of(undated).known).toBeNull();
  });

  it("gives a permit that repeats another's floor no size, and says whose it is", () => {
    const same = { uses: ['office'], total: null, byUse: {}, known: null, sameAs: dated };
    expect(of(twin)).toEqual(same);
  });

  it('gives a plan its later figure of a use, without parking', () => {
    const planned = of(plan);
    expect(planned.uses).toEqual(['office', 'retail']);
    expect(planned.byUse.office).toMatchObject({
      ...{ squareFeet: 8000, mark: 'stated', source: 'planning', from: [late] }
    });
    expect(planned.byUse.office!.low).toBeLessThan(8000);
    expect(planned.total!.squareFeet).toBe(9000);
    expect(planned.known).toBe('2006-05-01');
    expect(floor.byThing.has(bare)).toBe(false);
  });

  it('finds a job by a permit that is not its id', () => {
    const job = jobOf(twoYears)!;
    expect(job).toMatchObject({ project: 'case:1', lots: ['0001001', '0002002'], adds: true });
    expect(job.added.office!.squareFeet).toBe(900);
    expect(job.changes).toBe(false);
    // The highest of the two that say yes, of three permits.
    expect(job.chance).toEqual({ adds: 0.8 });
  });

  it('dates a job of two years by its last permit', () => {
    const days = jobOf(twoYears)!.events.map((e): [EventName, string] => [e.name, e.when]);
    expect(days).toEqual([
      ['permit-filed', '2010-01-01'],
      ['issued', '2010-04-01'],
      ['authorised', '2010-06-01'],
      ['completed', '2013-08-01']
    ]);
    expect(jobOf(twoYears)!.events[3].also).toEqual(['1999-09-09']);
    expect(jobOf(open)!.events.map((e) => e.name)).toEqual(['permit-filed']);
  });

  it('leaves out a job that keeps the use of its floor', () => {
    expect(jobOf(notCounted)).toBeUndefined();
    expect(floor.jobs).toHaveLength(f.jobs.length - 2);
  });

  it('keeps a change of use with no size', () => {
    const { adds, moved, chance } = jobOf(changing)!;
    expect(moved).toEqual([{ from: 'office', to: 'housing', size: null }]);
    expect({ adds, chance }).toEqual({ adds: false, chance: { changes: 0.7 } });
  });

  it('says that a job changes a use by its permits, with a move between uses or without', () => {
    expect(jobOf(changing)!.changes).toBe(true);
    expect(jobOf(usesUnknown)).toMatchObject({
      changes: true,
      moved: [],
      chance: { changes: 0.7 }
    });
  });

  it('says so of a job judged not to, where its sizes move floor between two uses', () => {
    expect(jobOf(movedAnyway)!.changes).toBe(true);
    expect(jobOf(movedAnyway)).not.toHaveProperty('chance');
    // A garage made into homes is no change of use, and a garage made into a shop is one.
    expect(jobOf(twoHomes)!.changes).toBe(false);
    expect(jobOf(garageToShop)!.changes).toBe(true);
  });

  it('gives a job the uses held after its work, by all its permits', () => {
    expect(jobOf(twoYears)!.uses).toEqual(['office', 'retail']);
    expect(jobOf(changing)!.uses).toEqual([]);
  });

  it('adds no floor by a job whose added floor is told as moved', () => {
    expect(jobOf(told)).toMatchObject({ adds: false, moved: [{ size: { squareFeet: 300 } }] });
    expect(jobOf(told)).not.toHaveProperty('chance');
  });

  it('estimates 10 homes at ten times the middle of its group, marked', () => {
    const estimate = {
      ...{ squareFeet: 10_000, low: 9200, high: 10_800 },
      ...{ mark: 'estimated', source: 'roll-change', from: ['estimate:homes'] }
    };
    const { total, byUse, known } = of(homesAlone);
    expect({ total, byUse, known }).toEqual({
      ...{ total: estimate, byUse: { housing: estimate }, known: null }
    });
    // What else is in it has no size, and so the whole has none.
    expect(of(overShops)).toMatchObject({ uses: ['housing', 'retail'], total: null });
    expect(of(overShops).byUse).toEqual({ housing: estimate });
    expect(of(usesNotAsked)).toMatchObject({ uses: ['housing'], total: null });
  });

  it('estimates a garage by the job and not by the home', () => {
    const move = (squareFeet: number): FloorMove[] => [
      {
        ...{ from: 'parking', to: 'housing' },
        size: expect.objectContaining({
          ...{ squareFeet, mark: 'estimated', from: ['estimate:garage'] }
        })
      }
    ];
    expect(jobOf(noHomesCounted)!.moved).toEqual(move(536));
    expect(jobOf(twoHomes)!.moved).toEqual(move(1230));
    expect(jobOf(twoHomes)!.chance).toEqual({ fromParking: 0.9 });
  });

  it('never estimates offices or shops', () => {
    expect(of(offices)).toEqual({ uses: ['office'], total: null, byUse: {}, known: null });
    expect(of(overShops).byUse).not.toHaveProperty('retail');
  });

  it('counts an unsure permit in the year it was finished, and one never finished not at all', () => {
    const unsureOf = (what: string) => floor.unsure.filter((u) => u.what === what);
    // `twoYears` has a permit unsure of adding floor, and others that say yes: it is in the list.
    expect(unsureOf('adds')).toEqual([{ what: 'adds', year: 2018, chance: 0.44 }]);
    expect(unsureOf('fromParking')).toEqual([{ what: 'fromParking', year: 2018, chance: 0.54 }]);
    expect(unsureOf('changes')).toContainEqual({ what: 'changes', year: 2006, chance: 0.41 });
    expect(unsureOf('changes')).toContainEqual({ what: 'changes', year: 2019, chance: 0.35 });
  });

  it('counts an unsure job once, by its highest chance, and none that is counted elsewhere', () => {
    expect(jobOf(unsureJob)).toBeDefined();
    const changes = floor.unsure.filter((u) => u.what === 'changes').map((u) => [u.year, u.chance]);
    expect(changes.sort()).toEqual([
      [2006, 0.41],
      [2013, 0.4],
      [2019, 0.35],
      [2020, 0.37]
    ]);
  });

  it('counts no job as unsure of what it is counted for', () => {
    // `movedAnyway` is unsure of all three, by a chance that no other has.
    expect(floor.unsure.filter((u) => u.chance === 0.3)).toEqual([]);
  });

  it('gives every figure of a plan with its day', () => {
    const { plans, shapes } = datedFloor(root);
    const said = plans.get(plan)!.map(({ use, value, when }) => `${use} ${value} ${when}`);
    expect(said.sort()).toEqual([
      'hotel 0 2004-02-01',
      'office 8000 2006-05-01',
      'office 9000 2004-02-01',
      'retail 1000 2004-02-01'
    ]);
    expect(plans.get(bare)).toEqual([]);
    expect(shapes.size).toBe(0);
  });

  it('gives what each permit of a job tells by itself', () => {
    const { works } = datedFloor(root);
    const work = works.find((w) => w.id === twoYears)!;
    expect(work.project).toBe('case:1');
    expect(work.events).toEqual(jobOf(twoYears)!.events);
    expect(work.permits).toEqual([
      {
        ...{ id: 'permit:201001010001', filed: '2010-02-01', lots: ['0002002', '0001001'] },
        ...{ uses: ['office', 'retail'], before: [], does: ['adds'], converted: [] },
        added: [{ id: ofAJob, use: 'office', value: 900, when: '2010-07-01' }]
      },
      {
        ...{ id: 'permit:201001010002', filed: '2010-01-01', lots: ['0001001'], uses: [] },
        ...{ before: [], does: ['adds'], added: [], converted: [] }
      },
      {
        ...{ id: 'permit:201001010003', filed: '2010-03-01', lots: [], uses: ['office'] },
        ...{ before: [], does: [], added: [], converted: [] }
      }
    ]);
    expect(works.map((w) => w.id)).not.toContain(notCounted);
  });

  it('gives the permits judged to do such work that were given up, which are in no job', () => {
    const { works } = datedFloor(root);
    expect(floor.jobs.map((j) => j.id)).not.toContain(givenUp);
    const work = works.find((w) => w.id === givenUp)!;
    expect(work).toMatchObject({ project: 'case:9', permits: [{ id: givenUp }] });
    expect(work.events.map((e) => `${e.name} ${e.when}`)).toEqual([
      ...['permit-filed 2010-01-01', 'issued 2010-05-01', 'withdrawn 2011-01-01']
    ]);
    const [permit] = work.permits;
    expect(permit).toMatchObject({ does: ['adds', 'changes'], before: ['office', 'industrial'] });
    expect(permit.added.map((a) => [a.use, a.value])).toEqual([['retail', 400]]);
    expect(permit.converted.map((a) => [a.use, a.value])).toEqual([['retail', 700]]);
    expect(works.map((w) => w.id)).not.toContain('permit:201001010015');
  });

  it('has another key when the evidence has', () => {
    const path = join(dataDir(root), 'evidence', 'manifest.json');
    const before = readJson<object>(path)!;
    writeJson(path, { ...before, key: 'another' });
    expect(floorKey(root)).not.toBe(floor.key);
    writeJson(path, before);
    expect(floorKey(root)).toBe(floor.key);
  });

  it('refuses to read as an engine runs', () => {
    expect(() => duringRun(() => recordFloor(root))).toThrow("the record's floor: an engine may");
    expect(() => duringRun(() => datedFloor(root))).toThrow("the days of the record's floor: an");
  });
});

describe('the floor of the committed record', () => {
  let history: ReplayedHistory;
  let spreads: Spreads;
  beforeAll(() => {
    const record = theRecord(REPO);
    history = record.history;
    spreads = record.context.spreads!;
  }, 300_000);

  const finishedInWindow = ({ events }: { events: DatedEvent[] }): boolean => {
    const dayOf = (name: EventName) => events.find((e) => e.name === name)?.when;
    const day = dayOf('certificate') ?? dayOf('completed') ?? '';
    return day >= WINDOW.from && day <= WINDOW.until;
  };
  const million = (amounts: (Amount | null)[]): number =>
    rangeOfSum(
      amounts.filter((a) => a !== null),
      spreads
    ).value / 1e6;

  it('holds 71.97 million square feet of buildings finished from 2005 to 2025', () => {
    const totals = history.projects
      .flatMap((p) => p.things)
      .filter((t) => t.kind === 'building' && finishedInWindow(t))
      .map((t) => t.floor!.total)
      .filter((total) => !total?.from.includes('estimate:homes'));
    expect(Math.abs(million(totals) - 71.97)).toBeLessThan(0.1);
  });

  it('holds 8.53 million added and 5.00 million moved between uses, parking apart', () => {
    const jobs = history.jobs!.filter(finishedInWindow);
    const added = jobs.flatMap((j) => Object.values(j.added));
    const moved = jobs
      .flatMap((j) => j.moved)
      .filter((m) => m.from !== 'parking' && m.to !== 'parking')
      .map((m) => m.size);
    expect(Math.abs(million(added) - 8.53)).toBeLessThan(0.1);
    expect(Math.abs(million(moved) - 5.0)).toBeLessThan(0.1);
  });

  it('expects 617 unsure jobs to add floor, 1,039 garages to be homes, 1,101 to change use', () => {
    const expected = (what: string): number =>
      history
        .unsure!.filter((u) => u.what === what && u.year >= yearOf(WINDOW.from))
        .reduce((sum, u) => sum + u.chance, 0);
    expect(['adds', 'fromParking', 'changes'].map((what) => Math.round(expected(what)))).toEqual([
      617, 1039, 1101
    ]);
  });

  it('holds 1,758 jobs of 2005 to 2025 that change a use, and each job once', () => {
    const jobs = history.jobs!;
    expect(new Set(jobs.map((j) => j.id)).size).toBe(jobs.length);
    const changing = jobs.filter((j) => j.changes && finishedInWindow(j));
    // The permits say it of 1,709; of the others the sizes alone do.
    expect(changing).toHaveLength(1758);
    expect(changing.filter((j) => j.chance?.changes !== undefined)).toHaveLength(1709);
  });

  it('gives every thing of the sizes that the record holds its floor', () => {
    const things = new Map(history.projects.flatMap((p) => p.things).map((t) => [t.id, t]));
    const sized = [...readSizes(dataDir(REPO)).things.keys()];
    expect(sized.filter((id) => things.has(id) && !things.get(id)!.floor)).toEqual([]);
    // 149 have their first day in 2026, and 60 have none.
    expect(sized.filter((id) => !things.has(id))).toHaveLength(209);
  }, 60_000);
});
