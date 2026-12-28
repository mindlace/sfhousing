/** A guess that knows nothing of the order of years: each year again one of the record's. */

import { yearOf } from '../lib/days';
import { cut, type MeasureContext, type ReplayedHistory, type Thing } from '../lib/form';
import { pick, seeded } from '../lib/random';
import { allLines, measure } from '../measures';
import { mostlyAffordable } from '../measures/affordable';
import { irregularityOf } from '../measures/irregularity';
import { stepItems } from '../measures/pace';
import { yearsOf } from '../measures/ranges';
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

/** The yearly line of homes an irregularity line reads, and what each year's buildings give it. */
interface Series {
  line: string;
  homes: string;
  /** The sum of the squared sizes of the buildings of each year. */
  squares: Map<number, number>;
}

function squaresByYear(things: Thing[], step: 'authorised' | 'completed'): Map<number, number> {
  const squares = new Map<number, number>();
  for (const { event, amount } of stepItems(things, step).homes)
    squares.set(yearOf(event.when), (squares.get(yearOf(event.when)) ?? 0) + amount ** 2);
  return squares;
}

function seriesOf(record: ReplayedHistory): Series[] {
  const things = record.projects.flatMap((p) => p.things);
  const mostly = new Set(record.projects.flatMap((p) => [...mostlyAffordable(p)]));
  const groups = [
    { prefix: 'irregularity/', homes: 'pace/', of: things },
    {
      prefix: 'affordable/mostly-irregularity-',
      homes: 'affordable/mostly-',
      of: things.filter((t) => mostly.has(t.id))
    },
    {
      prefix: 'affordable/rest-irregularity-',
      homes: 'affordable/rest-',
      of: things.filter((t) => !mostly.has(t.id))
    }
  ];
  return groups.flatMap(({ prefix, homes, of }) =>
    (['authorised', 'completed'] as const).map((step) => ({
      line: `${prefix}homes-${step}`,
      homes: `${homes}homes-${step}`,
      squares: squaresByYear(of, step)
    }))
  );
}

const CELLS = [
  ['variance-ratio', 'varianceRatio'],
  ['year-on-year', 'yearOnYear'],
  ['follows-last', 'followsLast']
] as const;

/**
 * A run draws, for each year of the window, one of the record's years. A yearly line takes that
 * year's value, and irregularity is read from the series so drawn. Every other line is measured on
 * the record's projects moved by the same draws (measuring yearly lines there would lose the late
 * completions of projects moved to earlier years).
 */
export function recordYearsGuess(
  record: ReplayedHistory,
  context: MeasureContext,
  seeds: number[]
): Runs {
  const years = yearsOf(context);
  const readings = measure(record, context);
  const yearly = new Set(allLines().flatMap((line) => (line.yearly ? line.id : [])));
  const byLine = Map.groupBy(
    readings.filter((r) => yearly.has(r.line)),
    (r) => r.line
  );
  const series = seriesOf(cut(record, context.until)).filter((s) => byLine.has(s.homes));
  const drawn = seeds.map((seed) => yearDraws(years, years, seeded(seed)));

  function* moved() {
    for (const drawnOf of drawn) {
      const history = movedYears(record, (year) => drawnOf(year, years));
      // The record dates work begun only from about 2015, so a building moved from earlier years
      // would read as one where work never began.
      yield { ...history, cannotSay: [...history.cannotSay, 'event:work-began'] };
    }
  }
  const measured = runsOf('record-years', moved(), context);
  const replaced = new Set([...yearly, ...series.map((s) => s.line)]);
  const cells = new Map(
    [...measured.cells].filter(([key]) => !replaced.has(key.slice(0, key.indexOf('|'))))
  );
  const set = cellSetter(cells, seeds.length);

  drawn.forEach((drawnOf, run) => {
    const values = new Map<string, Map<number, number>>();
    for (const [line, held] of byLine) {
      const had = new Map(
        held.flatMap((r) => (r.value === null ? [] : [[Number(r.cell), r.value] as const]))
      );
      const own = [...had.keys()];
      if (own.length === 0) continue;
      const got = new Map<number, number>();
      for (const { cell } of held) {
        const value = had.get(drawnOf(Number(cell), own))!;
        got.set(Number(cell), value);
        set(line, cell, run, value);
      }
      values.set(line, got);
    }
    for (const { line, homes, squares } of series) {
      const got = values.get(homes);
      if (!got) continue;
      const own = byLine.get(homes)!.map((r) => Number(r.cell));
      const apart = [...got.keys()].map((year) => squares.get(drawnOf(year, own)) ?? 0);
      const read = irregularityOf([...got.values()], apart.reduce((a, b) => a + b, 0) / got.size);
      for (const [cell, key] of CELLS) set(line, cell, run, read[key]);
    }
  });
  // The yearly lines say when work began, so the guess says all the record does.
  return { id: 'record-years', cells, cannotSay: record.cannotSay };
}
