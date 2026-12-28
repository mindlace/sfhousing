/**
 * An engine's score as facts (`reportData`) and as the text made from them (`reportText`), so the
 * two hold the same.
 */

import { GUESS_IDS, GUESS_SAYS, type GuessId } from '../guesses/readings';
import type { PaceFit } from '../guesses/pace-model';
import { monthAt } from '../lib/days';
import type { Engine, Family, StartCounts } from '../lib/form';
import { coverage, type CellScore, type LineScore } from '../score/score';
import { START_BAR } from '../start/compare';

export interface ReportInput {
  engine: Pick<Engine, 'id' | 'notes'>;
  seeds: number;
  months: number;
  start: StartCounts;
  startYear: number;
  recordKey: string;
  /** What the engine's runs said they cannot say; the lines show only what leaves one out. */
  cannotSay: string[];
  scores: LineScore[];
  startGap: number;
  /** One for each pace line the model fits. */
  paceModel: { fit: PaceFit; without: PaceFit[] }[];
}

const START_CHECK = 'npx tsx replay/cli.ts start-check';
const FLOOR_AREA = 'a measure with no data';
const PACE_NOTE = 'It is fitted on the same years it is scored on, so its scores flatter it.';
const TERMS = [
  ['constant', 'constant'],
  ['lastYear', 'last year'],
  ['priceChange', 'price change']
] as const;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
const monthSaid = (month: string): string =>
  `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

function cellData(cell: CellScore, runs: number) {
  const noScore =
    cell.record.value === null
      ? 'the record has no value'
      : cell.crps === null
        ? 'under half the runs'
        : null;
  return {
    cell: cell.cell,
    record: cell.record.value,
    low: cell.record.low,
    high: cell.record.high,
    runsWithValue: cell.runsWithValue,
    runs,
    middle: cell.middle,
    low80: cell.low80,
    high80: cell.high80,
    inside: cell.inside,
    score: cell.crps,
    noScore
  };
}
type CellData = ReturnType<typeof cellData>;

function lineData(score: LineScore) {
  const { line, recordCells } = score;
  const missing =
    recordCells === 0
      ? null
      : score.missing.length > 0
        ? { cannotSay: score.missing }
        : score.givesNothing
          ? { cannotSay: [] as string[] }
          : null;
  return {
    id: line.id,
    title: line.title,
    recordCells,
    /** Set when the record has values and the engine none; `cannotSay` empty: it gives nothing. */
    missing,
    cells: recordCells === 0 || missing ? [] : score.cells.map((c) => cellData(c, score.runs)),
    scoredCells: score.scored,
    meanScore: score.meanCrps,
    against: Object.fromEntries(
      Object.entries(score.against).map(([id, a]) => [
        id,
        {
          verdict: a.verdict,
          guessScore: a.meanCrps,
          engineScore: a.ownCrps,
          cells: a.cells,
          cannotSay: a.cannotSay,
          givesNothing: a.givesNothing
        }
      ])
    )
  };
}
type LineData = ReturnType<typeof lineData>;

/** The lines by what leaves them out: each thing that cannot be said, then lines given nothing. */
function gaps(cannotSay: string[], lines: { id: string; needs: string[] | null }[]) {
  return {
    cannotSay: cannotSay.map((what) => ({
      what,
      lines: lines.filter((l) => l.needs?.includes(what)).map((l) => l.id)
    })),
    givesNothing: lines.filter((l) => l.needs?.length === 0).map((l) => l.id)
  };
}

function paceData(paceModel: ReportInput['paceModel']) {
  const lines = paceModel.map(({ fit, without }) => ({
    line: fit.line,
    terms: TERMS.map(([key, name]) => {
      const others = without.map((w) => w[key]);
      return {
        name,
        value: fit[key],
        low: Math.min(fit[key], ...others),
        high: Math.max(fit[key], ...others),
        changesSign: others.some((o) => Math.sign(o) !== Math.sign(fit[key]))
      };
    })
  }));
  return { note: PACE_NOTE, lines };
}

export function reportData(r: ReportInput) {
  const { start, scores } = r;
  const year = r.startYear;
  const guesses = [...new Set(scores.flatMap((s) => Object.keys(s.against)))];
  const held = scores.filter((s) => s.recordCells > 0);
  const pace = scores.filter((s) => s.line.family === 'pace');
  const sum = (of: 'inside' | 'scored') => pace.reduce((total, s) => total + s[of], 0);
  /** What the engine cannot say: as its runs said it, else as the lines show it. */
  const unsaid = [...new Set([...r.cannotSay, ...scores.flatMap((s) => s.missing)])];
  const families = [...Map.groupBy(scores, (s): Family => s.line.family)].map(([family, of]) => ({
    family,
    lines: of.map(lineData)
  }));
  return {
    engine: r.engine.id,
    from: `${year}-01`,
    until: monthAt(`${year}-01`, r.months - 1),
    months: r.months,
    seeds: r.seeds,
    recordKey: r.recordKey,
    start: {
      day: `${year}-01-01`,
      buildingsUnderWay: start.buildingsUnderWay,
      sizeKnown: start.buildingsUnderWay - start.fromPlanning - start.carriedBack - start.noSize,
      fromPlanning: start.fromPlanning,
      carriedBack: start.carriedBack,
      carriedBackHomes: start.carriedBackHomes,
      noSize: start.noSize,
      check: {
        met: r.startGap <= START_BAR,
        gap: r.startGap,
        bar: START_BAR,
        command: START_CHECK
      }
    },
    concessions: r.engine.notes?.concessions ?? [],
    setToMatchPace: r.engine.notes?.setToMatchPace ?? [],
    eventsGiven: r.engine.notes?.eventsGiven ?? [],
    guesses: guesses.map((id) => ({
      id,
      says: GUESS_IDS.includes(id as GuessId) ? GUESS_SAYS[id as GuessId] : ''
    })),
    families,
    inside: coverage(scores),
    pace: { inside: sum('inside'), scored: sum('scored') },
    gaps: gaps(
      unsaid,
      held.map((s) => ({
        id: s.line.id,
        needs: s.missing.length > 0 ? s.missing : s.givesNothing ? [] : null
      }))
    ),
    guessGaps: guesses.map((id) => ({
      id,
      ...gaps(
        [...new Set(held.flatMap((s) => s.against[id].cannotSay))],
        held.map((s) => ({
          id: s.line.id,
          needs:
            s.against[id].cannotSay.length > 0
              ? s.against[id].cannotSay
              : s.against[id].givesNothing
                ? []
                : null
        }))
      )
    })),
    floorArea: FLOOR_AREA,
    paceModel: paceData(r.paceModel)
  };
}
export type Report = ReturnType<typeof reportData>;

/** Large figures whole, small ones to three figures. */
function shown(value: number | null): string {
  if (value === null) return '-';
  return String(Math.abs(value) >= 100 ? Math.round(value) : Number(value.toPrecision(3)));
}

const span = (low: number | null, high: number | null): string =>
  low === null ? '-' : `${shown(low)} to ${shown(high)}`;

const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Words in rows of at most 100 characters, each begun with `indent` spaces. */
function wrapped(words: string[], indent: number): string[] {
  const rows: string[] = [];
  let row = '';
  for (const piece of words) {
    if (row && indent + row.length + 1 + piece.length > 100) {
      rows.push(row);
      row = '';
    }
    row = row ? `${row} ${piece}` : piece;
  }
  if (row) rows.push(row);
  return rows.map((r) => ' '.repeat(indent) + r);
}

/** Line ids in such rows, with commas between. */
const idRows = (ids: string[]): string[] =>
  wrapped(
    ids.map((id, i) => (i < ids.length - 1 ? `${id},` : id)),
    4
  );

/** A row of a table; the widths hold the longest cell name and a range of small shares. */
const columns = (
  cell: string,
  record: string,
  range: string,
  middle: string,
  most: string,
  inside: string,
  score: string
): string =>
  `  ${cell.padEnd(21)}${record.padStart(8)}  ${range.padEnd(19)}${middle.padStart(8)}  ` +
  `${most.padEnd(19)}${inside.padEnd(9)}${score}`;

function cellRow(c: CellData): string {
  const short = c.runsWithValue < c.runs ? `${c.runsWithValue} of ${c.runs} runs` : '';
  const score =
    c.noScore === null
      ? [shown(c.score), short]
      : [`no score: ${c.noScore}`, c.noScore === 'under half the runs' ? short : ''];
  return columns(
    c.cell,
    shown(c.record),
    span(c.low, c.high),
    shown(c.middle),
    span(c.low80, c.high80),
    c.inside === null ? '-' : c.inside ? 'inside' : 'outside',
    score.filter(Boolean).join(', ')
  );
}

function againstRow(engine: string, id: string, a: LineData['against'][string]): string {
  if (a.verdict === 'not compared') {
    const why =
      a.cannotSay.length > 0
        ? `, it cannot say ${a.cannotSay.join(' and ')}`
        : a.givesNothing
          ? ', it gives nothing'
          : ', no cell both score';
    return `  ${id}: not compared${why}`;
  }
  const verdict = a.verdict === 'too few runs' ? 'too few runs to compare' : a.verdict;
  return (
    `  ${id}: ${verdict}. Over ${counted(a.cells, 'cell')} both score: ` +
    `guess ${shown(a.guessScore)}, ${engine} ${shown(a.engineScore)}.`
  );
}

function lineRows(engine: string, line: LineData): string[] {
  const rows = [`${line.id}  ${line.title}`];
  if (line.recordCells === 0) return [...rows, '  the record has no value'];
  if (line.missing) {
    const why =
      line.missing.cannotSay.length > 0
        ? `${engine} cannot say ${line.missing.cannotSay.join(' and ')}`
        : `${engine} gives nothing`;
    rows.push(`  missing: ${why} (the record has ${counted(line.recordCells, 'cell')})`);
  } else {
    rows.push(columns('cell', 'record', "record's range", 'middle', '80% of runs', '', 'score'));
    rows.push(...line.cells.map(cellRow));
    rows.push(
      line.meanScore === null
        ? '  no mean score: no cell is scored'
        : `  mean score ${shown(line.meanScore)} over ${counted(line.scoredCells, 'cell')}`
    );
  }
  return [...rows, ...Object.entries(line.against).map(([id, a]) => againstRow(engine, id, a))];
}

const listed = (label: string, said: string[]): string[] =>
  said.length === 0 ? [`${label}: none`] : [`${label}:`, ...said.map((s) => `  ${s}`)];

/** What the engine, or the guess `id`, leaves out and why. */
function gapRows(id: string, of: Report['gaps']): string[] {
  const rows = of.cannotSay.flatMap(({ what, lines }) => {
    const head = `  ${id} cannot say ${what}`;
    return lines.length === 0
      ? [`${head}, which leaves out no line`]
      : [`${head}, which leaves out:`, ...idRows(lines)];
  });
  if (of.givesNothing.length === 0) return rows;
  return [
    ...rows,
    `  ${id} gives nothing, though the record has values, for:`,
    ...idRows(of.givesNothing)
  ];
}

const count = (n: number): string => String(n).padStart(7);

function startRows(start: Report['start']): string[] {
  const { check } = start;
  return [
    `The start, ${Number(start.day.slice(8))} ${monthSaid(start.day.slice(0, 7))}`,
    `  buildings under way                         ${count(start.buildingsUnderWay)}`,
    `    homes from the building's own figure      ${count(start.sizeKnown)}`,
    `    homes taken from Planning                 ${count(start.fromPlanning)}`,
    `    homes carried back from later permits     ${count(start.carriedBack)} buildings, ` +
      `${start.carriedBackHomes} homes`,
    `    homes unknown                             ${count(start.noSize)}`,
    `  The start checked against the 2015 roll: ${check.met ? 'met' : 'missed'} ` +
      `(gap ${Number(check.gap.toFixed(3))}, bar ${check.bar})`,
    "    The gap is how far the history's added homes, 2007 to 2015, are from the roll's,",
    "    as a share of the roll's.",
    `    Its causes: ${check.command}`
  ];
}

const LEGEND = [
  'How to read the tables',
  "  record       the history's figure; record's range: what other recorded days could make it",
  '  middle       the middle run',
  '  80% of runs  from the run a tenth of the way up to the run nine tenths of the way up',
  "  inside       the record's range and the 80% of runs meet",
  "  score        how far the runs are from the record, in the line's own units. Lower is closer;",
  '               0 is every run on the record. A cell under half the runs have is not scored.',
  '  Under each line, each guess: better or worse needs a difference at least half as wide as the',
  "  record's range and more than chance between runs gives; else it is no finding. A side that",
  '  draws at random needs 5 runs to be compared.'
];

function paceRows(model: Report['paceModel']): string[] {
  const flips = TERMS.flatMap(([, name]) => {
    const lines = model.lines
      .filter((l) => l.terms.some((t) => t.name === name && t.changesSign))
      .map((l) => l.line.replace('pace/', ''));
    return lines.length > 0 ? `${name} (${lines.join(', ')})` : [];
  });
  const row = (line: string, cells: string[]) =>
    `  ${line.padEnd(22)}${cells.map((c) => c.padEnd(26)).join('')}`.trimEnd();
  return [
    'The pace model (a guess)',
    model.note,
    "The square root of a year's figure = constant + last year x the square root of the year",
    'before + price change x the change in county home price, in constant dollars (0.1 is 10% up).',
    'In brackets: the least and most a term is when about five years are left out in turn.',
    row(
      'pace line',
      TERMS.map(([, name]) => name)
    ),
    ...model.lines.map((l) =>
      row(
        l.line.replace('pace/', ''),
        l.terms.map((t) => `${shown(t.value)} (${shown(t.low)} to ${shown(t.high)})`)
      )
    ),
    ...wrapped(`Change sign when years are left out: ${flips.join('; ') || 'none'}.`.split(' '), 0)
  ];
}

export function reportText(r: ReportInput): string {
  const d = reportData(r);
  const out = [
    `Replay of San Francisco, ${monthSaid(d.from)} to ${monthSaid(d.until)} (${d.months} months)`,
    `Engine: ${d.engine}`,
    `Runs: ${d.seeds}, seeds 1 to ${d.seeds}`,
    `Record: ${d.recordKey}`,
    '',
    ...startRows(d.start),
    '',
    ...listed('Concessions', d.concessions),
    ...listed('Settings chosen to match the yearly totals', d.setToMatchPace),
    ...listed('Events given to the run', d.eventsGiven),
    ...listed(
      'Guesses it is compared with',
      d.guesses.map((g) => (g.says ? `${g.id}: ${g.says}` : g.id))
    ),
    '',
    ...LEGEND
  ];
  for (const { family, lines } of d.families) {
    out.push('', `== ${family}`);
    for (const line of lines) out.push(...lineRows(d.engine, line));
  }
  out.push(
    '',
    `Inside its 80% range: ${d.inside.inside} of ${d.inside.scored} cells with many records ` +
      '(about 8 in 10 is right)',
    `  ${d.inside.recordCells - d.inside.scored} of the ${d.inside.recordCells} such cells the ` +
      'record has are not scored: their line is left out, or under half the runs',
    '  have a value.',
    `Pace: ${d.pace.inside} of ${d.pace.scored} years inside. Too few independent years to judge.`,
    '  A year of each pace line counts once.',
    '',
    'What cannot be said, and the lines left out',
    ...gapRows(d.engine, d.gaps),
    ...d.guessGaps.flatMap((guess) => gapRows(guess.id, guess)),
    `Floor area by use: ${d.floorArea}.`,
    '',
    ...paceRows(d.paceModel)
  );
  return out.map((row) => row.trimEnd()).join('\n');
}
