import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { wholeJobs } from '../history/whole-jobs';
import { CannotRun } from '../lib/cannot-run';
import { repoRoot } from '../test/fixture';
import type { HandSize } from './by-hand';
import type { ShapePiece } from './form';
import { readSizes } from './read';
import { ADDITION, allSources, BARE, BUILDING, DEMOLITION, ENDED, madeCity } from './step-fixture';
import { building, OFFICES, planning, run, spreads } from './sources-fixture';
import { sizesFrom, sizesStep } from './step';

const made = () => sizesFrom(madeCity(), spreads);

describe('the sizes of a made history', () => {
  it('gives every building and demolition of the history a size or a reason', () => {
    const { things } = made();
    expect([...things.keys()].sort()).toEqual([DEMOLITION, BUILDING, ENDED, BARE].sort());
    for (const t of things.values()) expect(t.total === null, t.thing).toBe(t.none !== undefined);
    expect(things.get(BUILDING)?.total).toMatchObject({ squareFeet: 10_000, source: 'planning' });
    expect(things.get(DEMOLITION)?.total).toMatchObject({ squareFeet: 5_000, source: 'roll' });
    expect(things.get(BARE)?.none).toBe('no-source');
  });

  it('puts every permit of every whole job in one job size', () => {
    const { history } = madeCity().jobs;
    const wanted = wholeJobs(history.projects, history.things).flatMap((j) => j.permits);
    const { jobs } = made();
    expect(jobs.map((j) => j.id)).toEqual([ADDITION]);
    expect(wanted.length).toBe(2);
    expect(jobs.flatMap((j) => j.permits).sort()).toEqual(wanted.sort());
  });

  it('hides Planning from the total, and still reads its columns for the split', () => {
    const { things } = sizesFrom(madeCity(), spreads, { hide: 'planning' });
    const hidden = things.get(BUILDING)!;
    expect(hidden.total).toMatchObject({ squareFeet: 11_000, source: 'roll' });
    expect(hidden.byUse.office?.squareFeet).toBe(9_900);
    expect(hidden.byUse.retail?.squareFeet).toBe(1_100);
    expect(things.get(DEMOLITION)).toEqual(made().things.get(DEMOLITION));
  });

  it('leaves a garage one with Planning hidden, and asks no energy report of it', () => {
    const city = allSources(
      [building({ uses: '' }), planning({ 'floorAreaAfter:parking': 9_000 })],
      {
        energy: [{ lot: '0001001', yearBuilt: 2015, squareFeet: 60_000, type: 'Parking' }],
        formUses: { [BUILDING]: { after: ['prkng garage/public'] } }
      }
    );
    for (const hide of ['planning', undefined] as const)
      expect(sizesFrom(city, spreads, { hide }).things.get(BUILDING), hide).toMatchObject({
        ...{ total: { squareFeet: 0, source: 'form' }, byUse: {}, flags: [] },
        parking: { squareFeet: 11_000, source: 'roll' }
      });
  });

  it('lays the sizes read by hand over the others, and flags the energy reports after that', () => {
    const energy = [{ lot: '0001001', yearBuilt: 2015, squareFeet: 60_000 }];
    const city = madeCity();
    city.things.energy = new Map([['0001001', energy as never]]);
    expect(sizesFrom(city, spreads).things.get(BUILDING)?.flags).toContain('energy-far');
    const hand: HandSize = {
      ...{ thing: BUILDING, part: 'total', use: 'office' },
      ...{ squareFeet: 58_000, low: 55_000, high: 61_000 },
      ...{ measure: 'gross', built: true, documents: [], page: null, why: 'made' }
    };
    const read = sizesFrom(city, spreads, { hand: [hand] });
    expect(read.things.get(BUILDING)?.total?.source).toBe('by-hand');
    expect(read.things.get(BUILDING)?.flags).toEqual([]);
  });

  it('passes over the energy reports of the building that stood there before', () => {
    const energy = [{ lot: '0001001', yearBuilt: 1950, squareFeet: 60_000 }];
    const city = madeCity();
    city.things.energy = new Map([['0001001', energy as never]]);
    expect(sizesFrom(city, spreads).things.get(BUILDING)?.flags).not.toContain('energy-far');
  });

  it('holds no energy report of a whole lot to one building of several there', () => {
    const energy = [{ lot: '0001001', yearBuilt: 2015, squareFeet: 60_000, type: 'Office' }];
    const beside = building({ id: '201301010002', project: 'two' });
    const flagsOf = (...more: (typeof beside)[]): string[] =>
      sizesFrom(
        allSources([building(), planning(OFFICES), ...more], { energy }),
        spreads
      ).things.get(BUILDING)!.flags;
    expect(flagsOf()).toContain('energy-far');
    expect(flagsOf(beside)).not.toContain('energy-far');
  });

  it('gives a project with no building what its case has, and one with a building nothing', () => {
    const city = allSources(
      [building(), planning(OFFICES), planning(OFFICES, { id: '2020.0002', project: 'two' })],
      { rolls: [run('0001001', 11_000)] }
    );
    for (const p of city.things.history.projects) p.values.state = 'open';
    const { projects } = sizesFrom(city, spreads);
    expect([...projects.keys()]).toEqual(['two']);
    expect(projects.get('two')).toMatchObject({
      case: '2020.0002',
      after: { office: { squareFeet: 9_000 }, retail: { squareFeet: 1_000 } },
      before: {}
    });
  });

  it('gives a project its new floor alone where the old building is in a demolition', () => {
    const columns = { ...OFFICES, 'floorAreaBefore:office': 5_000 };
    const down = madeCity().things.history.things.get(DEMOLITION)!;
    const projectsOf = (kind: string) => {
      const old = run('0001001', 5_000, { last: 2011, built: 1950, builtFirst: 1950 });
      const city = allSources([planning(columns), building({ state: 'open' })], {
        ...{ cases: {}, rolls: [old], shapes: [] }
      });
      const { things, projects } = city.things.history;
      for (const p of projects) p.values.state = 'open';
      const other = things.get(BUILDING)!;
      other.thing.values = { ...down.thing.values, kind };
      return sizesFrom(city, spreads).projects.get('one');
    };
    expect(projectsOf('demolition')).toMatchObject({ after: { office: { squareFeet: 9_000 } } });
    expect(projectsOf('demolition')?.before).toEqual({});
    // One that moves no floor holds none of it.
    expect(projectsOf('alteration')?.before).toMatchObject({ office: { squareFeet: 5_000 } });
    expect(projectsOf('building')).toBeUndefined();
  });

  it("gives each lot its shape's floor once, and nothing put up after the flight", () => {
    const city = madeCity();
    const [first] = city.things.shapes.get('0001001')!;
    const of = (lot: string, o: Partial<ShapePiece>): [string, ShapePiece[]] => [
      lot,
      [{ ...first, lot, ...o }]
    ];
    city.things.shapes = new Map([
      of('0001001', {}),
      of('0001002', { sameAs: '0001001' }),
      of('0001003', { building: 'w-new', afterFlight: true })
    ]);
    const { lots } = sizesFrom(city, spreads);
    expect([...lots.keys()]).toEqual(['0001001']);
    // 4,000 cubic metres at 4 metres a floor.
    expect(lots.get('0001001')!.squareFeet).toBeCloseTo(10_764, -1);
  });
});

const temps: string[] = [];
const newDir = (): string => {
  temps.push(mkdtempSync(join(tmpdir(), 'sizes-step-')));
  return temps.at(-1)!;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the step', () => {
  type Steps = NonNullable<Parameters<typeof sizesStep>[0]['steps']>;
  /** Runs it on the made sizes; the key is that of the repository's code over the empty folder. */
  function runStep(dataDir: string, { check = false, ...steps }: Steps & { check?: boolean } = {}) {
    const [out, err]: string[][] = [[], []];
    const make = vi.fn(steps.make ?? (() => ({ sizes: made(), faults: [] })));
    const code = sizesStep({
      ...{ repoRoot, dataDir, check },
      out: (l) => void out.push(l),
      err: (l) => void err.push(l),
      steps: { behind: () => [], left: () => [], ...steps, make }
    });
    return { code, out: out.join('\n'), err: err.join('\n'), made: make.mock.calls.length };
  }
  const filesIn = (dataDir: string): string[] =>
    readdirSync(dataDir, { recursive: true, encoding: 'utf8' })
      .filter((f) => statSync(join(dataDir, f)).isFile())
      .sort();
  const contents = (dataDir: string) =>
    filesIn(dataDir).map((f) => [f, readFileSync(join(dataDir, f)).toString('base64')]);

  it('writes what the reader reads back', () => {
    const dataDir = newDir();
    expect(runStep(dataDir).code).toBe(0);
    const [read, wanted] = [readSizes(dataDir), made()];
    expect(read.things).toEqual(wanted.things);
    expect(read.jobs).toEqual(wanted.jobs);
    expect(read.projects).toEqual(wanted.projects);
    expect(read.lots).toEqual(wanted.lots);
    expect(read.spreads).toEqual(wanted.spreads);
    expect(runStep(dataDir, { check: true })).toMatchObject({ code: 0, err: '' });
  });

  it('makes nothing again when the key is the same', () => {
    const dataDir = newDir();
    expect(runStep(dataDir).made).toBe(1);
    const before = contents(dataDir);
    const again = runStep(dataDir);
    expect(again).toMatchObject({ code: 0, made: 0 });
    expect(again.out).toMatch(/^sizes [0-9a-f]+ current$/);
    expect(contents(dataDir)).toEqual(before);
  });

  it('says which file is not what the inputs give, and writes nothing', () => {
    const dataDir = newDir();
    runStep(dataDir);
    const other = made();
    other.things.get(BUILDING)!.flags.push('disagree');
    other.spreads = { ...other.spreads, heightPerFloor: { 'homes-only': 3.3, other: 4 } };
    const before = contents(dataDir);
    const ran = runStep(dataDir, { check: true, make: () => ({ sizes: other, faults: [] }) });
    expect(ran.code).toBe(1);
    expect(ran.err.split('\n')).toEqual([
      'differs: reference/data/sizes/things/2013.ndjson.br',
      'differs: reference/data/sizes/spreads.json',
      'run npx tsx reference/cli.ts sizes'
    ]);
    expect(contents(dataDir)).toEqual(before);
  });

  it('sees a file that was changed under a manifest that was not, and mends it', () => {
    const dataDir = newDir();
    runStep(dataDir);
    const path = join(dataDir, 'sizes/jobs/2010.ndjson.br');
    const good = readFileSync(path);
    writeFileSync(path, 'x');
    expect(runStep(dataDir, { check: true }).err).toContain('sizes/jobs/2010.ndjson.br');
    expect(runStep(dataDir)).toMatchObject({ code: 0, made: 1 });
    expect(readFileSync(path).equals(good)).toBe(true);
  });

  it('sees a file that no row is in, and takes it away', () => {
    for (const stray of ['things/1999.ndjson.br', 'lots/notes.txt']) {
      const dataDir = newDir();
      runStep(dataDir);
      const before = contents(dataDir);
      writeFileSync(join(dataDir, 'sizes', stray), 'x');
      const checked = runStep(dataDir, { check: true });
      expect(checked.code).toBe(1);
      expect(checked.err).toBe(
        `differs: reference/data/sizes/${stray}\nrun npx tsx reference/cli.ts sizes`
      );
      expect(runStep(dataDir)).toMatchObject({ code: 0, made: 1 });
      expect(contents(dataDir)).toEqual(before);
    }
  });

  it('passes over a file that a folder view leaves', () => {
    const dataDir = newDir();
    runStep(dataDir);
    const left = join(dataDir, 'sizes/lots/.DS_Store');
    writeFileSync(left, 'x');
    expect(runStep(dataDir, { check: true })).toMatchObject({ code: 0, err: '' });
    expect(runStep(dataDir)).toMatchObject({ code: 0, made: 0 });
    expect(existsSync(left)).toBe(true);
  });

  it('sees any field of the manifest that is not of the sizes, and mends it', () => {
    const dataDir = newDir();
    runStep(dataDir);
    const path = join(dataDir, 'sizes/manifest.json');
    const good = readFileSync(path, 'utf8');
    const manifest = JSON.parse(good);
    const [first, ...rest] = manifest.things;
    for (const [field, value] of Object.entries({
      ...{ form: 2, inputs: { ...manifest.inputs, extract: 'other' }, spreads: 'other', more: 1 },
      things: [{ ...first, items: first.items + 1 }, ...rest]
    })) {
      writeFileSync(path, JSON.stringify({ ...manifest, [field]: value }));
      const checked = runStep(dataDir, { check: true });
      expect(checked.code, field).toBe(1);
      expect(checked.err, field).toContain('differs: reference/data/sizes/');
      expect(runStep(dataDir), field).toMatchObject({ code: 0, made: 1 });
      expect(readFileSync(path, 'utf8'), field).toBe(good);
    }
  });

  it('says that the key moved, where every file is the same', () => {
    const dataDir = newDir();
    runStep(dataDir);
    const path = join(dataDir, 'sizes/manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...manifest, key: 'older' }));
    const ran = runStep(dataDir, { check: true });
    expect(ran.code).toBe(1);
    expect(ran.err).toMatch(/^the key: older committed, [0-9a-f]+ from the tree\nrun /);
  });

  it('has nothing to check before the sizes are made', () => {
    const dataDir = newDir();
    expect(runStep(dataDir, { check: true })).toMatchObject({ code: 1, made: 0 });
    expect(filesIn(dataDir)).toEqual([]);
  });

  it("exits 1 and names the commands when the build's lock has newer shapes", () => {
    for (const check of [false, true]) {
      const dataDir = newDir();
      const ran = runStep(dataDir, { check, behind: () => ['building-solids'] });
      expect(ran).toMatchObject({ code: 1, made: 0 });
      expect(ran.err).toBe(
        'the rolls and shapes are behind on building-solids\n' +
          'run npx tsx reference/cli.ts sizes lots, then npx tsx reference/cli.ts sizes'
      );
      expect(filesIn(dataDir)).toEqual([]);
    }
  });

  it("names the energy reports too when the City's lots moved, since they are on them", () => {
    const { err } = runStep(newDir(), { check: true, behind: () => ['reference/data/lots'] });
    expect(err).toContain(
      'run npx tsx reference/cli.ts sizes lots, then npx tsx reference/cli.ts sizes fetch, ' +
        'then npx tsx reference/cli.ts sizes'
    );
  });

  it('makes no size while a question has no answer', () => {
    const dataDir = newDir();
    const left = () => ['sizes whole: 3 with no answer'];
    expect(() => runStep(dataDir, { left })).toThrow(
      new CannotRun('sizes whole: 3 with no answer')
    );
    expect(filesIn(dataDir)).toEqual([]);
  });

  it('asks what has no answer before it says that the sizes are current', () => {
    const dataDir = newDir();
    runStep(dataDir);
    const left = () => ['sizes whole: 3 with no answer'];
    for (const check of [false, true])
      expect(() => runStep(dataDir, { check, left })).toThrow('sizes whole: 3 with no answer');
  });

  it('writes nothing when a size fails', () => {
    const dataDir = newDir();
    const ran = runStep(dataDir, {
      make: () => ({ sizes: made(), faults: [`${BARE}: left out`] })
    });
    expect(ran.code).toBe(1);
    expect(ran.err).toBe(`${BARE}: left out\nfaults 1: nothing is written`);
    expect(existsSync(join(dataDir, 'sizes'))).toBe(false);
  });
});
