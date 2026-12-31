import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importsOf } from '../../reference/lib/imports';
import { guessCode } from '../guesses/readings';
import { floorOf } from '../lib/floor';
import type {
  Engine,
  EngineState,
  Family,
  FloorJob,
  OfficeApproval,
  ReplayedHistory,
  Thing
} from '../lib/form';
import { FAMILIES, measure } from '../measures';
import { coverage, runsOf, scoreRuns, type LineScore } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { approval, job, workThings } from '../test/work';
import { averageYear } from './average-year';
import { independent } from './independent';
import { ENGINES, NO_LAWS, NO_MARKET, NO_START } from './index';
import { movedYears, shuffledYears, wrongOrder } from './moved-years';
import { recordEngine } from './record';

const HOMES = [
  1733, 3745, 2914, 2424, 155, 263, 2172, 2825, 2809, 4933, 3398, 2308, 3891, 5044, 4812, 3469,
  1624, 2619, 1525, 794, 1882
];
const YEARS = HOMES.map((_, i) => 2005 + i);
const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

/** 60 buildings of a year's homes: 40 of one home, and the rest shared 1 to 6 among 20 larger. */
function yearOfBuildings(year: number, total: number): Thing[] {
  const weights: number[] = Array.from({ length: 60 }, (_, i) => (i < 40 ? 0 : i < 54 ? 1 : 6));
  const parts = weights.reduce((a, b) => a + b, 0);
  const sizes = weights.map((w) => 1 + Math.floor(((total - 60) * w) / parts));
  sizes[59] += total - sizes.reduce((a, b) => a + b, 0);
  return sizes.map((homes, i) => {
    const month = String((i % 12) + 1).padStart(2, '0');
    return building({
      homes,
      lots: [`${1000 + i}001`],
      events: {
        'permit-filed': `${year}-${month}-02`,
        authorised: `${year}-${month}-20`,
        ...(year < 2023 && { completed: `${year + 2}-${month}-20` })
      }
    });
  });
}

const record = historyOf(YEARS.flatMap((year, i) => yearOfBuildings(year, HOMES[i])));
const truth = measure(record, CONTEXT);

const histories = (engine: Engine): ReplayedHistory[] =>
  SEEDS.map((seed) => engine.run(NO_START, NO_MARKET, 252, seed, NO_LAWS));
const scored = (engine: Engine): LineScore[] =>
  scoreRuns(truth, runsOf(engine.id, histories(engine), CONTEXT), []);

function reader(scores: LineScore[]) {
  const line = (id: string) => scores.find((s) => s.line.id === id)!;
  return {
    insideShare: (id: string) => line(id).inside / line(id).scored,
    cellInside: (id: string, cell: string) => line(id).cells.find((c) => c.cell === cell)!.inside
  };
}

describe('the list of engines', () => {
  it("has today's engine with and without the Planning cases that have no building", () => {
    expect(Object.keys(ENGINES).slice(-2)).toEqual(['today', 'today-without-cases']);
  });

  it("does not load today's engine or its dataset until it is asked for", () => {
    const root = resolve(import.meta.dirname, '../..');
    const text = readFileSync(join(root, 'replay/engines/index.ts'), 'utf8');
    expect(importsOf(root, 'replay/engines/index.ts')).toContain('replay/today/engine');
    expect(text).toContain("await import('../today/engine')");
    expect(text).not.toMatch(/^import .*today/m);
    // What the guesses are made with is part of the key they are kept under.
    expect(guessCode(root).filter((f) => f.startsWith('replay/today/'))).toEqual([]);
  });
});

describe('the engine that is the record', () => {
  it('scores the history itself as exact on every line', () => {
    const scores = scored(recordEngine(record));
    const cells = scores.flatMap((s) => s.cells).filter((c) => c.crps !== null);
    expect(cells.length).toBeGreaterThan(300);
    expect(cells.filter((c) => c.crps !== 0 || !c.inside)).toEqual([]);
    expect(coverage(scores).inside).toBe(coverage(scores).scored);
  });
});

describe('the years in the wrong order', () => {
  it('draws every year once', () => {
    expect(new Set(YEARS.map(wrongOrder)).size).toBe(21);
    expect(YEARS.map(wrongOrder).every((y) => YEARS.includes(y))).toBe(true);
    expect([wrongOrder(2005), wrongOrder(2006), wrongOrder(2008)]).toEqual([2005, 2015, 2014]);
  });

  it('fails on pace and passes on sizes', () => {
    const { insideShare, cellInside } = reader(scored(shuffledYears(record)));
    expect(insideShare('pace/homes-authorised')).toBeLessThan(0.5);
    expect(cellInside('irregularity/homes-authorised', 'follows-last')).toBe(false);
    expect(insideShare('size/buildings')).toBe(1);
  });
});

describe('a history of the record’s buildings moved or drawn', () => {
  it('cannot say when work began, which the record dates only from about 2015', () => {
    for (const engine of [shuffledYears(record), independent(record)])
      expect(engine.run(NO_START, NO_MARKET, 252, 1, NO_LAWS).cannotSay).toContain(
        'event:work-began'
      );
  });
});

describe('the floor of an average year', () => {
  const floors = (homes: number, day: string, byUse: Parameters<typeof floorOf>[0]): Thing =>
    building({
      homes,
      events: { authorised: day, completed: day },
      floor: floorOf(byUse)
    });
  // 42 buildings without homes and 42 with, of which 21 hold a shop, all in two of the years.
  const made = historyOf(
    [2006, 2015].flatMap((year) =>
      Array.from({ length: 21 }, (_, i) => [
        floors(0, `${year}-03-01`, { office: 1000 * (i + 1), unknown: 10 }),
        floors(4, `${year}-04-01`, i % 2 ? { housing: 4000 } : { housing: 4000, retail: 500 })
      ]).flat()
    )
  );
  const history = averageYear(made).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
  const readings = measure(history, CONTEXT);
  const values = (line: string) => [
    ...new Set(readings.filter((r) => r.line === `work/${line}`).map((r) => r.value))
  ];

  it('gives every year the mean square feet of each use, authorised and completed', () => {
    for (const step of ['authorised', 'completed']) {
      // 462,000 square feet of offices in 21 years.
      expect(values(`${step}-office`)).toEqual([22_000]);
      expect(values(`${step}-unknown`)).toEqual([20]);
      expect(values(`${step}-housing`)).toEqual([8000]);
      expect(values(`${step}-all`)).toEqual([values(`${step}-retail`)[0]! + 22_000]);
    }
    expect(values('authorised-retail')[0]).toBeCloseTo((22 * 500) / 21, 0);
  });

  it('gives every year the mean number of buildings that hold a use besides housing', () => {
    // Two without homes and one with a shop.
    expect(values('buildings-authorised')).toEqual([3]);
    expect(values('buildings-completed')).toEqual([3]);
  });

  it('says the floor of buildings, and nothing of what becomes of them', () => {
    expect(history.cannotSay).not.toContain('floor-area');
    expect(history.cannotSay).not.toContain('buildings-without-homes');
    expect(history.cannotSay).toContain('building-lives');
  });

  it('leaves its buildings with homes as they are without it', () => {
    const bare = {
      ...made,
      projects: made.projects.map((p) => ({
        ...p,
        things: p.things.map(({ floor: _floor, ...thing }) => thing)
      }))
    };
    const homes = (of: ReplayedHistory) =>
      measure(of, CONTEXT).filter((r) => /^(pace|size|irregularity)/.test(r.line));
    const without = averageYear(bare).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
    expect(homes(history)).toEqual(homes(without));
  });
});

describe('the floor of independent projects', () => {
  it('is that of the buildings drawn', () => {
    const own = building({ events: { authorised: '2010-05-01' }, floor: floorOf({ office: 900 }) });
    const history = independent(historyOf([own])).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
    const drawn = history.projects.flatMap((p) => p.things);
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((t) => t.floor === own.floor || t.floor?.total?.squareFeet === 900)).toBe(
      true
    );
    expect(history.cannotSay).not.toContain('floor-area');
  });
});

describe('an engine that draws no jobs and no approvals', () => {
  it("leaves the record's out, and says so", () => {
    const { things: _things, ...lists } = workThings();
    for (const make of [independent, averageYear]) {
      const history = make({ ...record, ...lists }).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
      expect(Object.keys(history).sort()).toEqual(['cannotSay', 'from', 'projects', 'until']);
      expect(history.cannotSay).toEqual(expect.arrayContaining(['floor-jobs', 'office-approvals']));
    }
  });
});

describe('moving a project', () => {
  const to2008 = (year: number) => (year === 2008 ? 2020 : year);
  const moved = (things: Thing[], sourceOf = to2008) =>
    movedYears(historyOf([], { projects: [{ id: 'p', things }] }), sourceOf).projects;

  const thing = building({
    homes: 4,
    events: { authorised: ['2020-02-29', '2021-01-05'], completed: '2022' }
  });

  it('moves every day and year on it by the same whole years', () => {
    const [{ things }] = moved([thing]);
    expect(things[0].events).toEqual([
      { name: 'authorised', when: '2008-02-29', also: ['2009-01-05'] },
      { name: 'completed', when: '2010', also: [] }
    ]);
    expect(things[0].figures).toEqual([{ name: 'homes', value: 4, when: '2008-02-29' }]);
  });

  it("ends a moved thing's watch when its years run out", () => {
    expect(moved([thing])[0].things[0].seenUntil).toBe('2013-12-31');
    expect(moved([{ ...thing, seenUntil: '2022-06-30' }])[0].things[0].seenUntil).toBe(
      '2010-06-30'
    );
    expect(moved([thing], (y) => y)[0].things[0].seenUntil).toBeUndefined();
  });

  it('takes the year of the first building authorised, else of the first event', () => {
    const filed = building({ events: { 'permit-filed': '2019-01-01', authorised: '2020-01-01' } });
    expect(moved([filed])[0].things[0].events[1].when).toBe('2008-01-01');
    const none = building({ events: { 'permit-filed': '2020-01-01' } });
    expect(moved([none])[0].things[0].events[0].when).toBe('2008-01-01');
  });

  it('leaves what is from before the first day where it is', () => {
    const before = building({ events: { authorised: '2003-05-01', completed: '2006-01-01' } });
    expect(moved([before], (y) => y)).toEqual([{ id: 'p', things: [before] }]);
  });

  it('makes two projects of a project drawn twice', () => {
    const twice = moved([thing], (y) => (y === 2008 || y === 2009 ? 2020 : y === 2020 ? 2008 : y));
    expect(new Set(twice.map((p) => p.id)).size).toBe(2);
    expect(new Set(twice.flatMap((p) => p.things.map((t) => t.id))).size).toBe(2);
  });

  const withJobs = (jobs: FloorJob[], sourceOf = to2008) =>
    movedYears(historyOf([], { projects: [{ id: 'p', things: [thing] }], jobs }), sourceOf);
  const daysOf = (jobs: FloorJob[] = []) =>
    jobs.map((j) => [j.id, j.project, ...j.events.flatMap((e) => [e.when, ...e.also])]);

  it("moves a project's jobs with it", () => {
    // Its own year is 2023, which nothing draws.
    const own = job({
      id: 'j',
      project: 'p',
      events: { authorised: ['2023-03-01', '2022-12-31'], completed: '2024' }
    });
    const drawn = (y: number) => (y === 2008 || y === 2009 ? 2020 : 2005);
    const { projects, jobs } = withJobs([own], drawn);
    expect(projects.map((p) => p.id)).toEqual(['p@2008', 'p@2009']);
    expect(daysOf(jobs)).toEqual([
      ['j@2008', 'p@2008', '2011-03-01', '2010-12-31', '2012'],
      ['j@2009', 'p@2009', '2012-03-01', '2011-12-31', '2013']
    ]);
  });

  it('leaves the jobs of a project from before the first day where they are', () => {
    const before = building({ events: { authorised: '2003-05-01' } });
    const own = job({ id: 'j', project: 'old', events: { completed: '2020-05-01' } });
    const history = historyOf([], { projects: [{ id: 'old', things: [before] }], jobs: [own] });
    expect(movedYears(history, to2008).jobs).toEqual([own]);
  });

  it('moves a job of its own by its own year', () => {
    const jobs = [
      // Of a project with no things in the record, by the year it was authorised.
      job({ id: 'a', project: 'q', events: { filed: '2018-01-01', authorised: '2020-05-01' } }),
      // Never authorised, by its first event.
      job({ id: 'b', project: null, events: { filed: '2020-02-01', completed: '2021-05-01' } }),
      job({ id: 'c', project: null, events: { completed: '2003-05-01' } })
    ];
    const moved = withJobs(jobs, (y) => (y === 2008 ? 2020 : 2005)).jobs;
    expect(daysOf(moved)).toEqual([
      ['c', null, '2003-05-01'],
      ['a@2008', 'q@2008', '2006-01-01', '2008-05-01'],
      ['b@2008', null, '2008-02-01', '2009-05-01']
    ]);
  });

  it('moves each part of an approval that grew by its own year, with what became of it', () => {
    const parts = [
      approval({ id: 'small', project: 'p', when: ['2010-05-01', '2009'], built: '2012-06-01' }),
      approval({
        id: 'more',
        project: 'p',
        when: '2020-05-01',
        built: '2021-06-01',
        builtLast: '2023',
        givenBack: '2024-01-01'
      }),
      approval({ id: 'open', when: '2010-07-01', builtLast: null })
    ];
    const history = historyOf([], { officeApprovals: parts });
    const drawn = (y: number) => (y === 2008 ? 2020 : y === 2015 ? 2010 : 2005);
    const [grown, small, open] = movedYears(history, drawn).officeApprovals!;
    expect(small).toMatchObject({ id: 'small@2015', project: 'p@2015', built: '2017-06-01' });
    expect(small.when).toEqual({ name: 'entitled', when: '2015-05-01', also: ['2014'] });
    expect(small).not.toHaveProperty('builtLast');
    expect(grown).toMatchObject({
      id: 'more@2008',
      project: 'p@2008',
      built: '2009-06-01',
      builtLast: '2011',
      givenBack: '2012-01-01'
    });
    expect(open).toMatchObject({ project: null, built: null, builtLast: null, givenBack: null });
  });

  it("ends a moved approval's watch when its years run out", () => {
    const watch = (given: Partial<OfficeApproval>, drawn: (y: number) => number) => {
      const officeApprovals = [approval({ ...given, when: '2020-05-01' })];
      return movedYears(historyOf([], { officeApprovals }), drawn).officeApprovals![0].seenUntil;
    };
    const to = (target: number) => (y: number) => (y === target ? 2020 : 2005);
    expect(watch({}, to(2008))).toBe('2013-12-31');
    expect(watch({ seenUntil: '2022-06-30' }, to(2008))).toBe('2010-06-30');
    expect(watch({}, to(2020))).toBeUndefined();
    expect(watch({}, to(2022))).toBeUndefined();
  });

  it('moves the day a floor was known, and names the moved thing that holds the same floor', () => {
    const floor = { uses: [], total: null, byUse: {}, known: '2021-02-01', sameAs: 'permit:9' };
    expect(moved([{ ...thing, floor }])[0].things[0].floor).toEqual({
      ...floor,
      known: '2009-02-01',
      sameAs: 'permit:9@2008'
    });
  });

  it("does not take on the permits the record is unsure of, which are the record's alone", () => {
    const unsure = [{ what: 'adds' as const, year: 2020, chance: 0.4 }];
    expect(movedYears(historyOf([], { unsure }), to2008)).not.toHaveProperty('unsure');
  });
});

describe('independent projects', () => {
  const engine = independent(record);

  it('pass on sizes and fail on variation', () => {
    const { insideShare, cellInside } = reader(scored(engine));
    expect(insideShare('size/buildings')).toBeGreaterThanOrEqual(0.8);
    expect(cellInside('irregularity/largest-share', '10%')).toBe(true);
    expect(cellInside('irregularity/homes-authorised', 'variance-ratio')).toBe(false);
  });

  it('give the same score for the same seeds, and another history for another', () => {
    expect(scored(engine)).toEqual(scored(independent(record)));
    expect(histories(engine)[0]).not.toEqual(histories(engine)[1]);
  });

  it('get a finding on at most 1 line in 10 against themselves under other seeds', () => {
    // This record says no floor, so each line of work space would be a tie that tells nothing.
    const homes = (Object.keys(FAMILIES) as Family[]).filter((f) => f !== 'work');
    const runs = (first: number) =>
      runsOf(
        `from ${first}`,
        Array.from({ length: 100 }, (_, i) =>
          engine.run(NO_START, NO_MARKET, 252, first + i, NO_LAWS)
        ),
        CONTEXT,
        false,
        homes
      );
    const verdicts = scoreRuns(truth, runs(1), [runs(1001)])
      .map((s) => s.against['from 1001'].verdict)
      .filter((v) => v !== 'not compared');
    expect(verdicts.length).toBeGreaterThan(20);
    const findings = verdicts.filter((v) => v !== 'no finding');
    expect(findings.length / verdicts.length).toBeLessThanOrEqual(0.1);
  }, 60_000);

  it('say that buildings drawn again pile up on a lot and its block', () => {
    expect(engine.notes!.concessions.join(' ')).toMatch(/lot.*block/);
  });

  it('are buildings only, and say what that leaves out', () => {
    const old = building({ events: { authorised: '2001-01-01' } });
    const withOthers = {
      ...record,
      projects: [
        ...record.projects,
        { id: 'old', things: [old] },
        { id: 'd', things: [{ ...old, id: 'd', kind: 'demolition' as const }] }
      ]
    };
    const history = independent(withOthers).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
    const things = history.projects.flatMap((p) => p.things);
    expect(things.every((t) => t.kind === 'building')).toBe(true);
    expect(history.projects.every((p) => p.things.length === 1)).toBe(true);
    expect(things).toContain(old);
    expect(new Set(things.map((t) => t.id)).size).toBe(things.length);
    expect(history.cannotSay).toEqual([
      'event:work-began',
      'kind:alteration',
      'kind:demolition',
      'kind:planning-case',
      'projects',
      'floor-jobs',
      'office-approvals'
    ]);
  });
});

describe('a run that starts in 1990', () => {
  const start = { ...NO_START, day: '1990-01-01' };
  const context = { from: '1990-01-01', until: '2004-12-31', blocks: 0 };
  const ran = (engine: Engine, seed = 1) => engine.run(start, NO_MARKET, 180, seed, NO_LAWS);
  const homes = (history: ReplayedHistory) =>
    measure(history, context)
      .filter((r) => r.line === 'pace/homes-authorised')
      .map((r) => r.value!);

  it('covers 1990 to 2004 in every engine that can start there', () => {
    const starting = [independent(record), shuffledYears(record), averageYear(record)];
    for (const engine of starting) {
      const history = ran(engine);
      expect([history.from, history.until]).toEqual(['1990-01-01', '2004-12-31']);
      expect(homes(history).every((v) => v > 0)).toBe(true);
      expect(engine.ownYearsOnly).toBeUndefined();
    }
    expect(recordEngine(record).ownYearsOnly).toBe(true);
  });

  it('gives the wrong order and the average year 15 years on, the same', () => {
    const early = homes(ran(shuffledYears(record)));
    const late = shuffledYears(record).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
    expect(early).toEqual(
      measure(late, CONTEXT).flatMap((r) =>
        r.line === 'pace/homes-authorised' && Number(r.cell) < 2020 ? [r.value] : []
      )
    );
    const mean = Math.round(HOMES.reduce((a, b) => a + b, 0) / 21);
    expect(homes(ran(averageYear(record)))).toEqual(Array(15).fill(mean));
  });

  it('draws as many buildings a year as the record holds a year', () => {
    const things = (seed: number) => ran(independent(record), seed).projects.length;
    const drawn = SEEDS.slice(0, 10).map(things);
    const mean = drawn.reduce((a, b) => a + b, 0) / drawn.length;
    expect(mean / 15).toBeGreaterThan(55);
    expect(mean / 15).toBeLessThan(65);
  });

  it('moves the jobs and the approvals of the wrong order as far back as its projects', () => {
    const made = historyOf(
      YEARS.map((year) => building({ events: { authorised: `${year}-03-01` } })),
      {
        jobs: YEARS.map((year) => job({ events: { completed: `${year}-04-01` } })),
        officeApprovals: YEARS.map((year) => approval({ when: `${year}-05-01` }))
      }
    );
    const { jobs, officeApprovals, projects } = ran(shuffledYears(made));
    const years = Array.from({ length: 15 }, (_, i) => String(1990 + i));
    const yearsOfAll = (days: string[]) => days.map((day) => day.slice(0, 4)).sort();
    expect(yearsOfAll(projects.map((p) => p.things[0].events[0].when))).toEqual(years);
    expect(yearsOfAll(jobs!.map((j) => j.events[0].when))).toEqual(years);
    expect(yearsOfAll(officeApprovals!.map((a) => a.when.when))).toEqual(years);
    // One given in the last years of the record was watched for less than the run goes on.
    const watched = officeApprovals!.flatMap((a) => a.seenUntil ?? []);
    expect(watched.length).toBeGreaterThan(0);
    expect(watched.every((day) => day < '2004-12-31')).toBe(true);
  });

  it('holds nothing dated after its last year', () => {
    // Built over 12 years, so every building moved near the end ends after the run does.
    const long = historyOf(
      YEARS.map((year) =>
        building({
          homes: 10,
          events: { authorised: `${year}-03-01`, completed: `${year + 12}-03-01` },
          seenUntil: `${year + 13}-01-01`
        })
      )
    );
    for (const engine of [independent(long), shuffledYears(long)]) {
      const things = ran(engine).projects.flatMap((p) => p.things);
      expect(things.length).toBeGreaterThan(0);
      for (const thing of things) {
        for (const event of thing.events) expect(event.when <= '2004-12-31').toBe(true);
        expect((thing.seenUntil ?? '') < '2004-12-31').toBe(true);
      }
    }
  });

  it('moves what stood before the first day as far back as the start', () => {
    const old = building({ homes: 5000, events: { authorised: '2001-01-01' } });
    const withOld = { ...record, projects: [...record.projects, { id: 'old', things: [old] }] };
    const history = independent(withOld).run(start, NO_MARKET, 180, 1, NO_LAWS);
    const moved = history.projects.map((p) => p.things[0]).find((t) => t.figures[0].value === 5000);
    expect(moved!.events[0].when).toBe('1986-01-01');
  });
});

describe('the average year', () => {
  const history = averageYear(record).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
  const readings = measure(history, CONTEXT);
  const values = (line: string) => readings.filter((r) => r.line === line).map((r) => r.value);
  const mean = Math.round(HOMES.reduce((a, b) => a + b, 0) / 21);

  it('gives every year the mean buildings and homes of the record, at each step', () => {
    expect(values('pace/buildings-authorised')).toEqual(Array(21).fill(60));
    expect(values('pace/homes-authorised')).toEqual(Array(21).fill(mean));
    expect(values('pace/buildings-filed')).toEqual(Array(21).fill(60));
    // 18 of the 21 years see a completion, two years after their authorisation.
    expect(values('pace/buildings-completed')).toEqual(Array(21).fill(Math.round((18 * 60) / 21)));
  });

  it('gives every building the mean size', () => {
    const sizes = history.projects.map((p) => p.things[0].figures[0].value);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(10);
    expect(values('irregularity/homes-authorised')).toEqual([0, null, null]);
  });

  it('draws nothing', () => {
    expect(averageYear(record).run(NO_START, NO_MARKET, 252, 99, NO_LAWS)).toEqual(history);
  });

  it('lists as missing every line it scores nothing on', () => {
    const scores = scored(averageYear(record));
    const silent = scores.filter((s) => s.recordCells > 0 && s.scored === 0 && !s.missing.length);
    expect(silent.map((s) => s.line.id)).toEqual([]);
    for (const id of [
      'size/stories',
      'sites/earlier-use',
      'sites/lot-size',
      'sites/blocks',
      'sites/second-try'
    ])
      expect(scores.find((s) => s.line.id === id)!.missing).not.toEqual([]);
  });

  it('gives no reading for what becomes of a building', () => {
    expect(readings.filter((r) => /^(time|endings)\//.test(r.line))).toEqual([]);
    for (const line of [
      'kinds/stalled',
      'kinds/building-ended',
      'kinds/several-buildings',
      'sites/second-try'
    ])
      expect(values(line)).toEqual([]);
  });
});

describe('what a listed engine reads', () => {
  const engines = [independent(record), shuffledYears(record), averageYear(record)];

  it('says it reads the start’s day alone and no market, and does so', () => {
    for (const engine of engines) {
      expect(engine.reads).toEqual({ start: 'day', market: null });
      // A start with a day only, and a market that throws when asked.
      const start = { day: '1990-01-01' } as EngineState;
      expect(engine.run(start, NO_MARKET, 180, 1, NO_LAWS).from).toBe('1990-01-01');
    }
  });

  it('says the record engine reads nothing', () => {
    expect(recordEngine(record).reads).toEqual({ start: 'nothing', market: null });
  });
});
