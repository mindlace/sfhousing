import { describe, expect, it } from 'vitest';
import type { CannotSay, Reading } from '../lib/form';
import { allLines } from '../measures';
import { scoreRuns, type Runs } from '../score/score';
import { reportData, reportText, type ReportInput } from './report';

const PACE = 'pace/homes-authorised';
const OF_100 = (...first: number[]): (number | null)[] => [
  ...first,
  ...Array<null>(100 - first.length).fill(null)
];
const all = (value: number) => Array<number>(100).fill(value);

const record = (line: string, cell: string, value: number | null, low = value, high = value) =>
  ({ line, cell, value, low, high, n: 1 }) satisfies Reading;

const truth: Reading[] = [
  record(PACE, '2005', 1000, 900, 1100),
  record(PACE, '2006', 2000),
  record(PACE, '2007', 3000),
  record(PACE, '2008', null),
  record('size/buildings', '1', 0.5),
  record('size/buildings', '2-4', 0.5),
  record('endings/filed-finished', '2005 to 2009 after 1', 0.25),
  record('time/filed-to-issued', '6', 0.75),
  record('kinds/new-homes', '2005', 7)
];

const runs = (id: string, cells: Record<string, (number | null)[]>, cannotSay: CannotSay[] = []) =>
  ({ id, cells: new Map(Object.entries(cells)), cannotSay }) satisfies Runs;

const engine = runs(
  'tried',
  {
    [`${PACE}|2005`]: all(1000),
    [`${PACE}|2006`]: [...Array<number>(63).fill(2500), ...Array<null>(37).fill(null)],
    [`${PACE}|2007`]: OF_100(...Array<number>(37).fill(3000)),
    [`${PACE}|2008`]: all(5),
    'size/buildings|1': all(0.5),
    'size/buildings|2-4': all(0.2)
  },
  ['building-lives', 'floor-area']
);
const guess = runs('record-years', {
  [`${PACE}|2005`]: all(1400),
  'kinds/new-homes|2005': all(7)
});

const FIT = { line: PACE, constant: 30, lastYear: 0.4, priceChange: 100, errors: [] };

const input: ReportInput = {
  engine: {
    id: 'tried',
    notes: { concessions: ['is told the answer'], setToMatchPace: [], eventsGiven: [] }
  },
  seeds: 100,
  months: 252,
  start: {
    buildingsUnderWay: 100,
    notIssued: 10,
    carriedBack: 20,
    carriedBackHomes: 345,
    fromPlanning: 30,
    noSize: 5,
    quiet: 1,
    lotsNotOnRoll: 2,
    floor: { recorded: 0, carriedBack: 0, none: 0, plans: 0, jobs: 0, lotsByShape: 0 }
  },
  startYear: 2005,
  recordKey: '0123456789abcdef',
  cannotSay: engine.cannotSay,
  scores: scoreRuns(truth, engine, [guess]),
  totals: [
    { what: 'homes authorised', part: false, engine: 5500.4, record: 6000 },
    { what: 'of projects begun later', part: true, engine: null, record: 2 }
  ],
  startGap: 0.471,
  startCauses: [
    { cause: 'finished within a year of a roll', lots: 3, homes: -40, over: 9, under: -49 },
    { cause: 'sizes differ', lots: 1, homes: 7, over: 7, under: 0 }
  ],
  paceModel: [
    {
      fit: FIT,
      without: [
        { ...FIT, priceChange: -20 },
        { ...FIT, lastYear: 0.6 }
      ]
    }
  ]
};

const text = reportText(input);
const rows = text.split('\n');
/** The rows under a line's title, to the next line or blank. */
function block(id: string): string {
  const from = rows.findIndex((r) => r.startsWith(`${id}  `));
  const rest = rows.slice(from + 1);
  const to = rest.findIndex((r) => !r.startsWith(' '));
  return rest.slice(0, to).join('\n');
}
const rowOf = (id: string, cell: string): string =>
  block(id)
    .split('\n')
    .find((r) => r.startsWith(`  ${cell} `))!;

describe('the report', () => {
  it('begins with the run and the start', () => {
    for (const said of [
      'Engine: tried',
      'seeds 1 to 100',
      'January 2005 to December 2025 (252 months)',
      '0123456789abcdef'
    ])
      expect(text).toContain(said);
    expect(text).toMatch(/Buildings under way +100\n/);
    expect(text).toContain("by where the count of each one's homes comes from");
    expect(text).toMatch(/buildings with their own figure +45\n/);
    expect(text).toMatch(/buildings with Planning's figure +30\n/);
    expect(text).toMatch(/buildings with later permits' figure +20, which is 345 homes\n/);
    expect(text).toMatch(/buildings with no figure +5\n/);
    expect(text).toContain('The 2007 state, built as the start is, against the 2015 roll: missed');
    expect(text).toContain('missed (gap 0.471, bar 0.1)');
    expect(text).toContain('npx tsx replay/cli.ts start-check');
  });

  it('names the causes of the gap, with their homes over and under', () => {
    expect(text).toContain("homes the history has over and under the roll's");
    expect(text).toMatch(/\n +finished within a year of a roll +9 +-49\n/);
    expect(text).toMatch(/\n +sizes differ +7 +0\n/);
    expect(reportData(input).start.check.causes).toEqual(input.startCauses);
  });

  it('says met of a gap within the bar', () => {
    expect(reportText({ ...input, startGap: 0.1 })).toContain('met (gap 0.1, bar 0.1)');
  });

  it('prints what the engine was given, and none for nothing', () => {
    expect(text).toContain('is told the answer');
    expect(text).toContain('Settings chosen to match the yearly totals: none');
    expect(text).toContain('Events given to the run: none');
  });

  it('prints a row a cell, and the guess over the cells both score', () => {
    expect(rowOf(PACE, '2005')).toMatch(/1000 +900 to 1100 +1000 +1000 to 1000 +inside +0$/);
    expect(block(PACE)).toContain('mean score of tried: 250 over 2 cells');
    expect(block(PACE)).toContain(
      'tried is better than record-years. Over 1 cell both score: tried 0, record-years 400.'
    );
  });

  it('prints counts of runs when some had no value', () => {
    expect(rowOf(PACE, '2006')).toContain('63 of 100 runs');
    expect(rowOf(PACE, '2007')).toContain('no score: under half the runs, 37 of 100 runs');
    expect(rowOf(PACE, '2008')).toContain('no score: the record has no value');
  });

  it('opens with a row a family, and no row over all of them', () => {
    const from = rows.indexOf('How each family did');
    const table = rows.slice(from, rows.indexOf('', from));
    expect(from).toBeGreaterThan(0);
    expect(from).toBeLessThan(rows.findIndex((r) => r.startsWith('The start, ')));
    const row = (family: string) => table.find((r) => r.startsWith(`  ${family} `))!;
    expect(row('pace')).toMatch(/^ {2}pace +1 +2 +3 +1 +0 +0 +11$/);
    expect(table[table.indexOf(row('pace')) + 1]).toContain('too few independent years to judge');
    expect(row('size')).toMatch(/^ {2}size +1 +2 +2 +0 +0 +0 +3$/);
    expect(row('endings')).toMatch(/^ {2}endings +missing +missing +1 +- +- +- +6$/);
    const families = [...new Set(allLines().map((l) => l.family))];
    expect(table.flatMap((r) => families.filter((f) => r.startsWith(`  ${f} `)))).toEqual(families);
    expect(table.join(' ')).toContain(
      'No row adds the families up: they measure different things.'
    );
    expect(table.join(' ')).toContain('below');
    expect(table.filter((r) => r.length > 100)).toEqual([]);
    const family = reportData(input).byFamily.find((f) => f.family === 'endings')!;
    expect(family).toMatchObject({ inside: null, scored: null, recordCells: 1 });
    expect(family.guesses['record-years']).toMatchObject({ better: null, notCompared: 6 });
  });

  it('says whose verdict a row, the legend and the table give', () => {
    const scored = (engine: number, other: number) =>
      reportText({
        ...input,
        scores: scoreRuns(truth, runs('tried', { [`${PACE}|2005`]: all(engine) }), [
          runs('record-years', { [`${PACE}|2005`]: all(other) })
        ])
      });
    expect(scored(1400, 1000)).toContain(
      'tried is worse than record-years. Over 1 cell both score: tried 400, record-years 0.'
    );
    expect(scored(1000, 1001)).toContain('no finding between tried and record-years. Over 1');
    expect(text).toContain('tried is judged against each guess');
    expect(text).toContain('lines where tried is better, worse than');
    expect(rows.find((r) => /better +worse/.test(r))).toBeDefined();
    expect(text).toContain('record is');
  });

  it('counts lines with too few runs in a column of their own', () => {
    const few = runs('tried', { [`${PACE}|2005`]: [1000, 1000, 1000] });
    const got = reportText({ ...input, seeds: 3, scores: scoreRuns(truth, few, [guess, guess]) });
    expect(got).toMatch(/\n {2}pace +1 +1 +3 +0 +0 +0 +11 +1\n/);
  });

  it('says nothing more under a line the engine cannot say', () => {
    expect(block('endings/filed-finished')).toBe(
      '  missing: tried cannot say what became of a building (the record has 1 cell)'
    );
    expect(block('kinds/new-homes')).toBe('  missing: tried gives nothing (the record has 1 cell)');
    expect(block('size/buildings')).toContain(
      'tried is not compared with record-years, which gives nothing'
    );
  });

  it('says in words that there is no line with many records to count', () => {
    const paceOnly = runs('tried', { [`${PACE}|2005`]: all(1000) });
    const got = reportText({ ...input, scores: scoreRuns(truth, paceOnly, [guess]) });
    expect(got).toContain(
      'Inside its 80% range: nothing to count. tried has no score on any of the 5 cells with ' +
        'many\n  records that the record has.'
    );
    expect(got).not.toContain('0 of 0');
  });

  it('keeps the terms of the pace model in their columns', () => {
    const wide = { ...FIT, constant: -0.111, lastYear: -0.394, priceChange: 0.00128 };
    const fits = [{ fit: wide, without: [{ ...wide, lastYear: -0.00128 }] }];
    const got = reportText({ ...input, paceModel: fits });
    expect(got).toMatch(/homes-authorised +-0\.111 \(-0\.111 to -0\.111\) {2,}-0\.394 \(/);
  });

  it('prints a family it cannot judge as missing, never as 0', () => {
    expect(block('time/filed-to-issued')).toContain('missing: tried cannot say what became of');
    expect(block('endings/filed-finished')).not.toMatch(/ 0 /);
  });

  it('lists what neither the engine nor a guess gives', () => {
    expect(block('kinds/new-homes')).toContain('missing: tried gives nothing');
    expect(block('size/buildings')).toContain(
      'tried is not compared with record-years, which gives nothing'
    );
    const cannot = text.slice(text.indexOf('What cannot be said'));
    expect(cannot).toMatch(
      /tried cannot say what became of a building, which leaves out:\n +time\/filed-to-issued/
    );
    expect(cannot).toContain(
      'tried cannot say how much floor area a building has, which leaves out no line'
    );
    expect(cannot).toMatch(
      /tried gives nothing, though the record has values, for:\n +kinds\/new-homes/
    );
    expect(cannot).toMatch(/record-years gives nothing, though [^\n]+:\n +size\/buildings/);
  });

  it('names what a guess cannot say', () => {
    const silent = runs('silent', {}, ['building-lives']);
    const tried = runs('tried', { 'time/filed-to-issued|6': all(0.75) });
    const got = reportText({ ...input, scores: scoreRuns(truth, tried, [silent]) });
    expect(got).toContain(
      'tried is not compared with silent, which cannot say what became of a building'
    );
  });

  it('says in plain words what cannot be said, for all that a line needs', () => {
    const needs = [...new Set(allLines().flatMap((l) => l.needs))];
    const held = allLines().map((l) => record(l.id, 'all', 1));
    const mute = runs('tried', {}, [...needs, 'floor-area']);
    const got = reportText({
      ...input,
      cannotSay: mute.cannotSay,
      scores: scoreRuns(held, mute, [])
    });
    expect(needs.length).toBeGreaterThan(10);
    for (const name of [...needs, 'floor-area'])
      expect(got).not.toMatch(new RegExp(`(cannot say|or) ${name}[ ,(]`));
    expect(got).toContain('cannot say which buildings are one project or whether a site was put');
    expect(got.split('\n').filter((r) => r.includes('cannot say') && r.length > 100)).toEqual([]);
  });

  it('keeps a long range out of the next column', () => {
    const cell = 'endings/filed-finished|2005 to 2009 after 10';
    const [line, name] = cell.split('|');
    const got = reportText({
      ...input,
      scores: scoreRuns(
        [record(line, name, 0.000885)],
        runs('tried', {
          [cell]: [...Array<number>(50).fill(0.000885), ...Array(50).fill(0.00456)]
        }),
        []
      )
    });
    expect(got).toMatch(
      /2005 to 2009 after 10 +0\.000885 +0\.000885 to 0\.000885 +0\.00\d+ +0\.000885 to 0\.00456 {2,}inside/
    );
    expect(got).toMatch(/cell +record +record's range +middle +80% of runs +record is +score/);
  });

  it('keeps the columns of a range of small shares apart', () => {
    const small = [record('endings/filed-finished', '2005 to 2009 after 10', 0.00267)];
    const got = reportText({
      ...input,
      scores: scoreRuns(
        small,
        runs('tried', { 'endings/filed-finished|2005 to 2009 after 10': all(0.00268) }),
        []
      )
    });
    expect(got).toMatch(
      /2005 to 2009 after 10 +0\.00267 +0\.00267 to 0\.00267 +0\.00268 +0\.00268 to 0\.00268 +outside/
    );
  });

  it('says when there are too few runs to compare', () => {
    const few = runs('tried', { [`${PACE}|2005`]: [1000, 1000, 1000] });
    const got = reportText({ ...input, seeds: 3, scores: scoreRuns(truth, few, [guess]) });
    expect(got).toContain('too few runs to compare tried with record-years.');
    expect(got).not.toContain('better than record-years');
  });

  it('counts the cells inside over the lines with many records', () => {
    expect(text).toContain(
      'Inside its 80% range: 1 of 2 cells with many records (about 8 in 10 is right)'
    );
  });

  it('prints the pace count without a conclusion', () => {
    expect(text).toContain('Pace: 1 of 2 years inside. Too few independent years to judge.');
  });

  it('prints no total over families', () => {
    expect(text).not.toMatch(/total score|overall/i);
  });

  it('sets the totals over the years apart, as no sign of skill', () => {
    const from = rows.indexOf('Totals over 2005 to 2025: no sign of skill');
    expect(from).toBeGreaterThan(rows.findIndex((r) => r.startsWith('Inside its 80% range')));
    const table = rows.slice(from, rows.indexOf('', from));
    expect(table.join(' ')).toContain('can have the right total with every year, size and place');
    expect(table.find((r) => r.startsWith('  homes authorised '))).toMatch(/ 5500 +6000$/);
    expect(table.find((r) => r.startsWith('    of projects begun later '))).toMatch(/ - +2$/);
    expect(table.at(-1)).toBe('  -: tried does not say.');
    expect(reportData(input).totals.rows).toEqual(input.totals);
    expect(reportData(input).totals.note).toContain('no sign of skill');
  });

  it('prints floor area as a measure with no data', () => {
    expect(text).toContain('Floor area by use: a measure with no data.');
  });

  it('says how the pace model was fitted and which terms change sign', () => {
    const model = text.slice(text.indexOf('The pace model'));
    expect(model).toContain('fitted on the same years it is scored on, so its scores flatter it');
    expect(model).toMatch(
      /homes-authorised +30 \(30 to 30\) +0\.4 \(0\.4 to 0\.6\) +100 \(-20 to 100\)/
    );
    expect(model).toContain(
      'Change sign when years are left out: price change (homes-authorised).'
    );
  });

  it('has each line once, under its family', () => {
    for (const line of allLines())
      expect(rows.filter((r) => r.startsWith(`${line.id}  `))).toHaveLength(1);
    expect(rows.filter((r) => r.startsWith('== '))).toContain('== affordable');
  });

  it('holds in its data what the text says', () => {
    const data = reportData(input);
    expect(JSON.parse(JSON.stringify(data))).toEqual(data);
    expect(data.inside).toMatchObject({ inside: 1, scored: 2 });
    expect(data.pace).toEqual({ inside: 1, scored: 2 });
    expect(data.start.check).toEqual({
      met: false,
      gap: 0.471,
      bar: 0.1,
      causes: input.startCauses,
      command: 'npx tsx replay/cli.ts start-check'
    });
    const line = data.families.flatMap((f) => f.lines).find((l) => l.id === PACE)!;
    expect(line.meanScore).toBe(250);
    expect(line.cells.find((c) => c.cell === '2007')).toMatchObject({
      runsWithValue: 37,
      score: null,
      noScore: 'under half the runs'
    });
    expect(line.against['record-years']).toMatchObject({
      verdict: 'better',
      cells: 1,
      guessScore: 400,
      engineScore: 0
    });
    expect(data.floorArea).toBe('a measure with no data');
  });
});

describe('what an engine reads', () => {
  const reads = { start: 'day' as const, market: null };
  const told = { ...input, engine: { ...input.engine, reads } };

  it('is printed with the run, and held in its data', () => {
    expect(reportText(told)).toContain(
      '\nWhat it reads: of the start, only its day; of the market, nothing\n'
    );
    expect(reportData(told).reads).toEqual(reads);
  });

  it('is not said of a guess, which is no listed engine', () => {
    expect(reportText(input)).not.toContain('What it reads');
  });
});
