/** A guess that knows nothing of the order of years: each year again one of the record's. */

import { WORK_USES, type FloorUse } from '../../reference/lib/uses';
import { yearOf } from '../lib/days';
import { cut, type MeasureContext, type ReplayedHistory, type Thing, type When } from '../lib/form';
import { pick, seeded } from '../lib/random';
import { allLines, measure } from '../measures';
import { AFFORDABLE_GROUPS, mostlyAffordable } from '../measures/affordable';
import { IRREGULARITY_CELLS, irregularityOf } from '../measures/irregularity';
import { stepItems } from '../measures/pace';
import { yearsOf } from '../measures/ranges';
import { floorItems, YEAR_GROUPS } from '../measures/work/counted';
import { moves } from '../measures/work/moves';
import { pace as workPace } from '../measures/work/pace';
import { sizeAt } from '../measures/work/shares';
import { movedYears } from '../engines/moved-years';
import { runsOf, type Runs } from '../score/score';

/**
 * One run's years: for each of `targets` one year of `pool`, the same for every line. A line that
 * does not reach that year, `own` being the years it does, draws again among its own; lines of the
 * same years draw again alike.
 */
export function yearDraws(targets: number[], pool: number[], draw: () => number) {
  const common = new Map(targets.map((target) => [target, pick(pool, draw)]));
  const again = new Map<string, number>();
  return (target: number, own: number[]): number => {
    const year = common.get(target)!;
    if (own.includes(year)) return year;
    const key = `${target} ${own.join()}`;
    if (!again.has(key)) again.set(key, pick(own, draw));
    return again.get(key)!;
  };
}

/** Puts one run's value in a cell of `cells`, which holds a value or null for each of `runs`. */
export function cellSetter(cells: Runs['cells'], runs: number) {
  return (line: string, cell: string, run: number, value: number | null): void => {
    const key = `${line}|${cell}`;
    let values = cells.get(key);
    if (!values) cells.set(key, (values = Array<number | null>(runs).fill(null)));
    values[run] = value;
  };
}

/** The yearly line an irregularity line reads, and what each year's buildings give it. */
interface Series {
  line: string;
  flow: string;
  /** The sum of the squared sizes of the buildings of each year. */
  squares: Map<number, number>;
}

function squaresByYear(items: { when: When; size: number }[]): Map<number, number> {
  const squares = new Map<number, number>();
  for (const { when, size } of items)
    squares.set(yearOf(when), (squares.get(yearOf(when)) ?? 0) + size ** 2);
  return squares;
}

const STEPS = ['authorised', 'completed'] as const;
/** The flows of work space that have lines of irregularity, by the end of their ids. */
const IRREGULAR_WORK: { id: string; uses: readonly FloorUse[] }[] = [
  { id: 'office', uses: ['office'] },
  { id: 'all', uses: WORK_USES }
];

function seriesOf(record: ReplayedHistory): Series[] {
  const things = record.projects.flatMap((p) => p.things);
  const mostly = new Set(record.projects.flatMap((p) => [...mostlyAffordable(p)]));
  const groups = [
    { prefix: 'irregularity/', homes: 'pace/', of: things },
    ...AFFORDABLE_GROUPS.map(({ id, homes, irregularity }) => ({
      prefix: irregularity,
      homes,
      of: things.filter((t) => mostly.has(t.id) === (id === 'mostly'))
    }))
  ];
  const sizesOf = (of: Thing[], step: (typeof STEPS)[number]) =>
    stepItems(of, step).homes.map(({ event, amount }) => ({ when: event.when, size: amount }));
  return [
    ...groups.flatMap(({ prefix, homes, of }) =>
      STEPS.map((step) => ({
        line: `${prefix}homes-${step}`,
        flow: `${homes}homes-${step}`,
        squares: squaresByYear(sizesOf(of, step))
      }))
    ),
    ...IRREGULAR_WORK.flatMap(({ id, uses }) =>
      STEPS.map((step) => ({
        line: `work/irregular-${id}-${step}`,
        flow: `work/${step}-${id}`,
        squares: squaresByYear(
          floorItems(record, step, uses).map((item) => ({
            when: item.event.when,
            size: sizeAt(item, 'squareFeet')
          }))
        )
      }))
    )
  ];
}

/** The flows of work space, by year and by group of years. */
const FLOWS = [workPace, moves];
const GROUPED = FLOWS.flatMap((part) => part.lines.flatMap((l) => (l.yearly ? [] : l.id)));

/** What each flow by group of years comes to in each single year. */
function groupedByYear(
  record: ReplayedHistory,
  context: MeasureContext
): Map<string, Map<number, number>> {
  const found = new Map(GROUPED.map((line) => [line, new Map<number, number>()]));
  for (const year of yearsOf(context)) {
    const alone: MeasureContext = {
      ...context,
      from: `${year}-01-01`,
      until: `${year}-12-31`,
      ranges: false
    };
    for (const { line, value } of FLOWS.flatMap((part) => part.read(record, alone)))
      found.get(line)?.set(year, value!);
  }
  return found;
}

/** The years each seed draws for those of the window, and draws again for a line. */
const drawsOf = (seeds: number[], years: number[]) =>
  seeds.map((seed) => yearDraws(years, years, seeded(seed)));

/**
 * The cells of the lines read from the drawn years alone, and which lines those are. A yearly line
 * takes the drawn year's value, and one by group of years the mean over the years drawn for the
 * group. Irregularity is read from the series so drawn.
 */
export function drawnLines(
  record: ReplayedHistory,
  context: MeasureContext,
  seeds: number[]
): { cells: Runs['cells']; lines: Set<string> } {
  const years = yearsOf(context);
  const yearly = new Set(allLines().flatMap((line) => (line.yearly ? line.id : [])));
  const byLine = Map.groupBy(measure(record, { ...context, ranges: false }), (r) => r.line);
  const held = cut(record, context.until);
  const series = seriesOf(held).filter((s) => byLine.has(s.flow));
  const grouped = [...groupedByYear(held, context)].filter(([line]) => byLine.has(line));
  const cells: Runs['cells'] = new Map();
  const set = cellSetter(cells, seeds.length);

  drawsOf(seeds, years).forEach((drawnOf, run) => {
    const values = new Map<string, Map<number, number>>();
    for (const [line, readings] of byLine) {
      if (!yearly.has(line)) continue;
      const had = new Map(
        readings.flatMap((r) => (r.value === null ? [] : [[Number(r.cell), r.value] as const]))
      );
      const own = [...had.keys()];
      if (own.length === 0) continue;
      const got = new Map<number, number>();
      for (const { cell } of readings) {
        const value = had.get(drawnOf(Number(cell), own))!;
        got.set(Number(cell), value);
        set(line, cell, run, value);
      }
      values.set(line, got);
    }
    for (const { line, flow, squares } of series) {
      const got = values.get(flow);
      if (!got) continue;
      const own = byLine.get(flow)!.map((r) => Number(r.cell));
      const apart = [...got.keys()].map((year) => squares.get(drawnOf(year, own)) ?? 0);
      const read = irregularityOf([...got.values()], apart.reduce((a, b) => a + b, 0) / got.size);
      for (const [cell, key] of IRREGULARITY_CELLS) set(line, cell, run, read[key]);
    }
    for (const [line, had] of grouped)
      for (const { cell, from, to } of YEAR_GROUPS) {
        const drawn = years.filter((year) => year >= from && year <= to);
        if (drawn.length === 0) continue;
        const total = drawn.reduce((sum, year) => sum + had.get(drawnOf(year, years))!, 0);
        set(line, cell, run, total / drawn.length);
      }
  });
  return { cells, lines: new Set([...yearly, ...GROUPED, ...series.map((s) => s.line)]) };
}

/**
 * A run draws, for each year of the window, one of the record's years. What `drawnLines` reads
 * comes from those years. Every other line is measured on the record's projects moved by the same
 * draws (measuring flows there would lose the late completions of projects moved to earlier years).
 * With `drawnOnly` those are left out, which take most of the time.
 */
export function recordYearsGuess(
  record: ReplayedHistory,
  context: MeasureContext,
  seeds: number[],
  drawnOnly = false
): Runs {
  // The yearly lines say when work began, so nothing is added to what the record cannot say. The
  // waits that need that day are measured on the moved projects, so they have no cells.
  const { cells: drawn, lines } = drawnLines(record, context, seeds);
  const guess = { id: 'record-years', cells: drawn, cannotSay: record.cannotSay };
  if (drawnOnly) return guess;
  const years = yearsOf(context);
  function* moved(): Generator<ReplayedHistory> {
    for (const drawnOf of drawsOf(seeds, years)) {
      const history = movedYears(record, (year) => drawnOf(year, years));
      // The record dates work begun only from about 2015, so a building moved from earlier years
      // would read as one where work never began.
      yield { ...history, cannotSay: [...history.cannotSay, 'event:work-began'] };
    }
  }
  const measured = runsOf('record-years', moved(), context);
  const cells = new Map([
    ...[...measured.cells].filter(([key]) => !lines.has(key.slice(0, key.indexOf('|')))),
    ...drawn
  ]);
  return { ...guess, cells };
}
