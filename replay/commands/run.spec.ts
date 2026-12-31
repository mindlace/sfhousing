import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskedData, ListedEngine } from '../engines';
import { inStep } from '../run/swings';
import { run } from './run';

const made = vi.hoisted(() => ({
  broken: false,
  /** What the engine was last given. */
  given: null as null | { day: string; months: number; at: string },
  /** The dataset today's engine was last asked to read. */
  data: null as null | AskedData,
  /** What the pace model was last given. */
  fitted: null as null | { years: string[]; before: unknown; first: string }
}));

// The command's inputs, each small: the real ones take minutes and the shared cache.
vi.mock('../record/sites', async () => {
  const { building, CONTEXT, historyOf } = await import('../test/make');
  const history = historyOf([
    building({ homes: 3, events: { authorised: '2005-03-01' } }),
    building({ homes: 8, events: { authorised: '1995-03-01' } })
  ]);
  return { theRecord: () => ({ history, context: CONTEXT, key: 'a-record' }) };
});
vi.mock('../engines', async () => {
  const { building, historyOf } = await import('../test/make');
  const engine: ListedEngine = {
    id: 'tried',
    reads: { start: 'day', market: null },
    run(start, market, months, seed) {
      if (made.broken && seed === 2) throw new Error('broke');
      const at = start.day.slice(0, 7);
      made.given = { day: start.day, months, at: market.month(at, NOTHING).at };
      return historyOf([], { from: start.day });
    }
  };
  const NOTHING = { homesAuthorised: 0, homesCompleted: 0, homesRemoved: 0 };
  const reads = { start: 'nothing' as const, market: null };
  const own: ListedEngine = { id: 'own', reads, ownYearsOnly: true, run: () => historyOf([]) };
  const today = async (data: AskedData): Promise<ListedEngine> => {
    made.data = data;
    return {
      ...engine,
      reads: { start: 'city', market: null },
      run: (start) =>
        historyOf(
          [building({ homes: 2, events: { authorised: `${start.day.slice(0, 4)}-05-01` } })],
          {
            from: start.day
          }
        )
    };
  };
  return {
    ENGINES: {
      tried: async () => engine,
      own: async () => own,
      today,
      'today-without-cases': today
    }
  };
});
vi.mock('../guesses/readings', async (original) => {
  const runs = (id: string) => ({ id, cells: new Map(), cannotSay: [] });
  return {
    ...(await original<typeof import('../guesses/readings')>()),
    keptGuesses: () => [runs('record-years'), runs('pace-model')],
    paceTerms: () => []
  };
});
vi.mock('../market/recorded', () => ({
  recordedMarket: (_points: unknown, first: string) => ({
    month: (at: string) => ({ at: at === first ? at : 'another' })
  })
}));
vi.mock('../market/series', async (original) => ({
  ...(await original<typeof import('../market/series')>()),
  readSeries: () => [],
  readCityPermits: () =>
    Array.from({ length: 20 }, (_, i) => ({ year: 1988 + i, homes: 1000 + 10 * ((i * 7) % 11) }))
}));
vi.mock('../guesses/pace-model', () => ({
  paceModelGuess: (
    record: { cell: string }[],
    before: { cell: string; value: number }[],
    _market: unknown,
    first: string
  ) => {
    made.fitted = { years: record.map((r) => r.cell), before: before[0], first };
    return {
      id: 'pace-model',
      cells: new Map(
        Array.from({ length: 15 }, (_, i) => [
          `pace/homes-authorised|${1990 + i}`,
          [before[0].value + i, before[0].value + 2 * i]
        ])
      ),
      cannotSay: []
    };
  }
}));
vi.mock('../guesses/work-model', () => ({
  workModelTerms: (_record: unknown, market: { month(at: string): { at: string } }) => {
    const line = 'work/authorised-all';
    // The market of the test knows the month it starts in alone.
    if (market.month('2004-01').at !== '2004-01') throw new Error('starts in another month');
    const fit = { line, constant: 1200, lastYear: 0.1, officeVacancy: -34, errors: [] };
    return { fit, without: [{ ...fit, lastYear: -0.1 }] };
  }
}));
vi.mock('../start/state', () => ({
  readStart: () => ({
    day: '2005-01-01',
    rollYear: 2007,
    lots: [],
    underWay: [],
    jobsUnderWay: Array.from({ length: 3 }, () => ({ job: { events: [] }, floor: null })),
    office: {
      ...{ day: '2005-01-01', lostSqft: 0, approved: [] },
      ...{ smallSqft: 314_714, largeSqft: 385_861 }
    },
    counts: {
      ...{ buildingsUnderWay: 0, carriedBack: 0, fromPlanning: 0, noSize: 0 },
      floor: { recorded: 3, heldBack: 5, none: 2, plans: 0, jobs: 1, jobsHeldBack: 1 }
    }
  })
}));
vi.mock('./start-check', () => ({ startComparison: () => ({ gap: 0.5, causes: [] }) }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'replay-run-'));
  made.broken = false;
  made.given = null;
  made.data = null;
  made.fitted = null;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function ran(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const code = await run(args, io, root);
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const written = (name: string) => readFileSync(join(root, 'scratch/replay', name), 'utf8');

describe('run', () => {
  it('writes the text and the data, and exits 0 whatever the score', async () => {
    const got = await ran('tried', '--seeds', '3');
    expect(got.code).toBe(0);
    expect(`${got.out}\n`).toBe(written('tried-3-seeds.txt'));
    expect(got.out).toContain('seeds 1 to 3');
    expect(JSON.parse(written('tried-3-seeds.json'))).toMatchObject({ engine: 'tried', seeds: 3 });
  });

  it('says what the start has of floor and of office space', async () => {
    const got = await ran('tried', '--seeds', '2', '--json');
    const { floor, office } = JSON.parse(got.out).start;
    expect(floor[0]).toEqual({ what: 'buildings', known: 3, heldBack: 5, notKnown: 2 });
    expect(floor[1]).toMatchObject({ known: 1, heldBack: 1, notKnown: 1 });
    expect(office).toEqual({ smallSqft: 314_714, largeSqft: 385_861 });
  });

  it('fits the model of work space from the January before the window', async () => {
    const got = await ran('tried', '--seeds', '2');
    expect(got.out).toMatch(/\n {2}authorised-all +1200 .*-34 \(-34 to -34\)\n/);
    expect(got.out).toContain('Change sign when years are left out: last year (authorised-all).');
  });

  it("sets the engine's totals beside the record's, in parts if it reads the city", async () => {
    const got = await ran('today', '--seeds', '3', '--json');
    const { rows } = JSON.parse(got.out).totals;
    expect(rows[0]).toEqual({
      what: 'buildings authorised',
      part: false,
      engine: 1,
      record: 1
    });
    expect(rows[3]).toMatchObject({ what: 'of projects begun later', engine: 1, record: 1 });
    const other = await ran('tried', '--seeds', '3', '--json');
    expect(JSON.parse(other.out).totals.rows[3]).toMatchObject({ engine: null, record: 1 });
  });

  it('keeps a short trial apart from a full run', async () => {
    const full = await ran('tried');
    const written100 = written('tried.txt');
    expect(`${full.out}\n`).toBe(written100);
    await ran('tried', '--seeds', '2');
    expect(written('tried.txt')).toBe(written100);
    expect(JSON.parse(written('tried.json'))).toMatchObject({ seeds: 100 });
    expect(written('tried-2-seeds.txt')).toContain('seeds 1 to 2');
  });

  it('prints the data with --json', async () => {
    const got = await ran('tried', '--json', '--seeds', '2');
    expect(JSON.parse(got.out)).toEqual(JSON.parse(written('tried-2-seeds.json')));
  });

  it('reads each guess against the other', async () => {
    for (const [asked, other] of [
      ['record-years', 'pace-model'],
      ['pace-model', 'record-years']
    ]) {
      const got = await ran(asked, '--seeds', '2', '--json');
      expect(got.code).toBe(0);
      expect(JSON.parse(got.out).guesses.map((g: { id: string }) => g.id)).toEqual([other]);
    }
  });

  it('stops at an engine that throws, and writes nothing', async () => {
    made.broken = true;
    const got = await ran('tried', '--seeds', '3');
    expect(got.code).toBe(1);
    expect(got.err).toContain('engine tried, seed 2: broke');
    expect(existsSync(join(root, 'scratch'))).toBe(false);
  });

  it('could not run where scratch/ cannot be made, and says so in one line', async () => {
    writeFileSync(join(root, 'scratch'), 'a file');
    const got = await ran('tried', '--seeds', '2');
    expect(got.code).toBe(2);
    expect(got.err).toMatch(/^cannot write .*tried-2-seeds\.txt and \.json: [^\n]+$/);
  });

  it('replaces neither file when one cannot be written', async () => {
    const out = join(root, 'scratch/replay');
    mkdirSync(join(out, 'tried-2-seeds.json'), { recursive: true });
    writeFileSync(join(out, 'tried-2-seeds.txt'), 'the run before');
    const got = await ran('tried', '--seeds', '2');
    expect(got.code).toBe(2);
    expect(written('tried-2-seeds.txt')).toBe('the run before');
    expect(readdirSync(out).sort()).toEqual(['tried-2-seeds.json', 'tried-2-seeds.txt']);
  });

  it('could not run what it was not asked rightly', async () => {
    for (const args of [
      [],
      ['nonsense'],
      ['toString'],
      ['tried', '--seeds'],
      ['tried', '--seeds', '0'],
      ['tried', '--seeds', '1.5'],
      ['tried', 'more'],
      ['tried', '--from'],
      ['tried', '--from', '2005'],
      ['tried', '--dataset', 'a-folder'],
      ['tried', '--version', 'v'],
      ['today', '--dataset'],
      ['today', '--dataset', 'a-folder', '--version', 'v']
    ]) {
      const got = await ran(...args);
      expect(got.code).toBe(2);
      expect(got.err).toContain(
        'run tried | own | today | today-without-cases | record-years | pace-model ' +
          '[--from 1990] [--seeds <n>] [--json]'
      );
    }
  });

  it("reads today's engine's dataset from a folder, a version or else the tree's", async () => {
    await ran('today', '--dataset', 'a-folder', '--seeds', '2');
    expect(made.data).toEqual({ dir: 'a-folder' });
    await ran('today', '--from', '1990', '--seeds', '2', '--version', 'v');
    expect(made.data).toEqual({ version: 'v' });
    await ran('today', '--seeds', '2');
    expect(made.data).toEqual({});
    await ran('today-without-cases', '--dataset', 'other', '--seeds', '2');
    expect(made.data).toEqual({ dir: 'other' });
  });
});

describe('run --from 1990', () => {
  it('starts the engine in 1990 for 180 months, beside the pace model', async () => {
    const got = await ran('tried', '--from', '1990', '--seeds', '2');
    expect(got.code).toBe(0);
    expect(made.given).toEqual({ day: '1990-01-01', months: 180, at: '1990-01' });
    expect(got.out).toContain('Swings, 1990 to 2004, from the 2005 city');
    expect(`${got.out}\n`).toBe(written('tried-from-1990-2-seeds.txt'));
    const data = JSON.parse(written('tried-from-1990-2-seeds.json'));
    expect(data.sides.map((s: { id: string }) => s.id)).toEqual(['tried', 'pace-model']);
  });

  it('sets the Census count of 1990 to 2004 beside the runs', async () => {
    const got = await ran('tried', '--from', '1990', '--seeds', '2', '--json');
    const census = Array.from({ length: 15 }, (_, i) => 1000 + 10 * (((i + 2) * 7) % 11));
    const average = census.reduce((a, b) => a + b, 0) / 15;
    const data = JSON.parse(got.out);
    const rows: { cell: string; census: number }[] = data.sides[0].rows;
    const row = (cell: string) => rows.find((r) => r.cell === cell)!.census;
    expect(row('highest-year')).toBeCloseTo(Math.max(...census) / average, 12);
    expect(row('lowest-year')).toBeCloseTo(Math.min(...census) / average, 12);
    // The history's own series has homes in 1995 alone.
    const own = census.map((_, i) => (i === 5 ? 8 : 0));
    expect(data.historyInStep).toBeCloseTo(inStep(own, census)!, 12);
    expect(data.reads).toEqual({ start: 'day', market: null });
  });

  it('fits the pace model on 2005 to 2025 and starts it at their mean', async () => {
    await ran('tried', '--from', '1990', '--seeds', '2');
    expect(made.fitted!.years).toEqual(Array.from({ length: 21 }, (_, i) => String(2005 + i)));
    expect(made.fitted!.first).toBe('1990-01');
    expect(made.fitted!.before).toMatchObject({ cell: '1989', value: 3 / 21 });
  });

  it('leaves the main run’s files alone', async () => {
    await ran('tried');
    const before = written('tried.txt');
    await ran('tried', '--from', '1990');
    expect(written('tried.txt')).toBe(before);
    expect(written('tried-from-1990.txt')).toContain('seeds 1 to 100');
  });

  it('runs the pace model as the engine, once in the table', async () => {
    const got = await ran('pace-model', '--from', '1990', '--seeds', '2', '--json');
    expect(got.code).toBe(0);
    expect(JSON.parse(got.out).sides.map((s: { id: string }) => s.id)).toEqual(['pace-model']);
    // It starts from no city, so the page's heading names none.
    const text = written('pace-model-from-1990-2-seeds.txt');
    expect(text).toContain('Swings, 1990 to 2004\n');
    expect(text).not.toContain('2005 city');
    // Its notes are of the run of 2005 and would say the wrong thing here.
    expect(JSON.parse(got.out).concessions).toEqual([]);
  });

  it('refuses what has no market or only its own years, in one line', async () => {
    for (const name of ['record-years', 'own']) {
      const got = await ran(name, '--from', '1990');
      expect(got.code).toBe(2);
      expect(got.err).toMatch(new RegExp(`^${name} [^\\n]+ cannot be run from 1990$`));
    }
    expect(existsSync(join(root, 'scratch'))).toBe(false);
  });
});
