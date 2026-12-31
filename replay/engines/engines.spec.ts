import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importsOf } from '../../reference/lib/imports';
import { guessCode } from '../guesses/readings';
import type { Engine, EngineState, ReplayedHistory, Thing } from '../lib/form';
import { measure } from '../measures';
import { coverage, runsOf, scoreRuns, type LineScore } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { workThings } from '../test/work';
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

describe('an average year', () => {
  it('cannot say floor, which its buildings do not have', () => {
    const history = averageYear(record).run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
    expect(history.projects.flatMap((p) => p.things).some((t) => t.floor)).toBe(false);
    expect(history.cannotSay).toContain('floor-area');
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
    const runs = (first: number) =>
      runsOf(
        `from ${first}`,
        Array.from({ length: 100 }, (_, i) =>
          engine.run(NO_START, NO_MARKET, 252, first + i, NO_LAWS)
        ),
        CONTEXT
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
      'kinds/new-homes-unknown',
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
