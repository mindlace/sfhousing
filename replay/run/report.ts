/**
 * An engine's score as facts (`reportData`) and as the text made from them (`reportText`), so the
 * two hold the same.
 */

import type { ListedEngine, Reads } from '../engines';
import { GUESS_IDS, GUESS_SAYS, type GuessId } from '../guesses/readings';
import type { PaceFit } from '../guesses/pace-model';
import type { WorkFit } from '../guesses/work-model';
import type { OfficeLeft } from '../law/office-limit';
import { monthAt, yearOf } from '../lib/days';
import type { CannotSay, Family, StartCounts } from '../lib/form';
import { coverage, type CellScore, type LineScore, type Verdict } from '../score/score';
import type { MeasuredLine } from '../measures/unit';
import { START_BAR, type Comparison } from '../start/compare';
import {
  COUNT_WORDS,
  countSaid,
  inRows,
  sayOf,
  shown,
  thousands,
  titleRows,
  wrapped,
  type Say
} from './figures';
import { SWING_YEARS, type SwingRow } from './swings';
import type { TotalRow } from './totals';

/** The engine a report is of; a guess is no listed engine and says nothing of what it reads. */
export type ReportedEngine = Pick<ListedEngine, 'id' | 'notes'> & { reads?: Reads };

export interface ReportInput {
  engine: ReportedEngine;
  seeds: number;
  months: number;
  start: StartCounts;
  /** All of them, also those with no size. */
  jobsUnderWay: number;
  /** What may still be approved under the office limit. */
  office: OfficeLeft;
  startYear: number;
  recordKey: string;
  /** What the engine's runs said they cannot say; the lines show only what leaves one out. */
  cannotSay: CannotSay[];
  scores: LineScore[];
  totals: TotalRow[];
  startGap: number;
  startCauses: Comparison['causes'];
  /** One for each pace line the model fits. */
  paceModel: { fit: PaceFit; without: PaceFit[] }[];
  /** The model of work space; null when it was not fitted. */
  workModel: { fit: WorkFit; without: WorkFit[] } | null;
}

const START_CHECK = 'npx tsx replay/cli.ts start-check';
/** What each name of `cannotSay` (lib/form.ts) says, after "cannot say". */
const UNSAID: Record<CannotSay, string> = {
  'event:permit-filed': 'when a permit was filed',
  'event:issued': 'when a permit was issued',
  'event:work-began': 'when work on a building began',
  'kind:alteration': 'which buildings were altered',
  'kind:demolition': 'what was demolished',
  'kind:planning-case': 'which Planning cases there were',
  projects: 'which buildings are one project',
  'building-lives': 'what became of a building',
  'buildings-without-homes': 'which buildings without homes were put up',
  'demolitions-without-homes': 'which buildings without homes were taken down',
  'affordable-homes': 'how many homes are affordable',
  stories: 'how many stories a building has',
  lots: 'which lots a building stands on',
  'site:combined': 'whether a site was put together from several lots',
  'site:earlier-use': 'what stood on a site before',
  'site:lot-area': 'how large a site is',
  'floor-area': 'how much floor area a building has',
  'floor-jobs': 'which jobs added floor or changed its use',
  'office-approvals': 'which offices were approved'
};
const unsaidWords = (names: CannotSay[]): string => names.map((n) => UNSAID[n]).join(' or ');
const FITTED_NOTE = 'It is fitted on the same years it is scored on, so its scores flatter it.';
const TOTALS_NOTE =
  'A run can have the right total with every year, size and place wrong, so a total is no sign ' +
  'of skill. Each row takes its own middle run: parts need not add up.';
const PACE_TERMS = [
  ['constant', 'constant'],
  ['lastYear', 'last year'],
  ['priceChange', 'price change']
] as const;
const WORK_TERMS = [
  ['constant', 'constant'],
  ['lastYear', 'last year'],
  ['officeVacancy', 'office vacancy']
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
    n: cell.record.n,
    unsized: cell.record.unsized,
    estimated: cell.record.estimated,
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
  const { recordCells } = score;
  const line: MeasuredLine = score.line;
  const missing =
    recordCells === 0
      ? null
      : score.missing.length > 0
        ? { cannotSay: score.missing }
        : score.givesNothing
          ? { cannotSay: [] as CannotSay[] }
          : null;
  return {
    id: line.id,
    title: line.title,
    /** What its figures and its scores are in; null for a count, a share or a ratio. */
    unit: line.unit ?? null,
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

const CAUTION: Partial<Record<Family, string>> = {
  pace: 'too few independent years to judge',
  work: 'a year may be as much again, for floor with no size, and few buildings make most of it'
};

/**
 * One family: its cells, and how many of its lines each guess is beside. With nothing scored the
 * counts of cells inside and scored, and of verdicts, are null: they say nothing, and 0 would.
 */
function familyData(family: Family, of: LineScore[], guesses: string[]) {
  const sum = (key: 'inside' | 'scored' | 'recordCells') =>
    of.reduce((total, s) => total + s[key], 0);
  const scored = sum('scored');
  const held = <T>(value: T): T | null => (scored > 0 ? value : null);
  return {
    family,
    inside: held(sum('inside')),
    scored: held(scored),
    recordCells: sum('recordCells'),
    caution: CAUTION[family] ?? null,
    guesses: Object.fromEntries(
      guesses.map((id) => {
        const lines = (verdict: Verdict) =>
          of.filter((s) => s.against[id].verdict === verdict).length;
        return [
          id,
          {
            better: held(lines('better')),
            worse: held(lines('worse')),
            noFinding: held(lines('no finding')),
            tooFew: held(lines('too few runs')),
            notCompared: lines('not compared')
          }
        ];
      })
    )
  };
}

/** The lines by what leaves them out: each thing that cannot be said, then lines given nothing. */
function gaps(cannotSay: CannotSay[], lines: { id: string; needs: CannotSay[] | null }[]) {
  return {
    cannotSay: cannotSay.map((what) => ({
      what,
      lines: lines.filter((l) => l.needs?.includes(what)).map((l) => l.id)
    })),
    givesNothing: lines.filter((l) => l.needs?.length === 0).map((l) => l.id)
  };
}

/** A model's terms on each line it is fitted on, and how far each moves with years left out. */
function modelData<Term extends string>(
  terms: readonly (readonly [Term, string])[],
  fits: { fit: { line: string } & Record<Term, number>; without: Record<Term, number>[] }[]
) {
  const lines = fits.map(({ fit, without }) => ({
    line: fit.line,
    terms: terms.map(([key, name]) => {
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
  return { note: FITTED_NOTE, lines };
}

/**
 * How much of the work under way has a floor by use that the engine is given, one known only from
 * later, and none.
 */
const startFloor = ({ floor }: StartCounts, jobs: number) => [
  {
    what: 'buildings',
    known: floor.recorded,
    heldBack: floor.heldBack,
    notKnown: floor.none
  },
  {
    what: 'jobs on standing buildings',
    known: floor.jobs,
    heldBack: floor.jobsHeldBack,
    notKnown: jobs - floor.jobs - floor.jobsHeldBack
  },
  {
    what: 'plans of projects with only a Planning case',
    known: floor.plans,
    heldBack: null,
    notKnown: null
  }
];

export function reportData(r: ReportInput) {
  const { start, scores } = r;
  const year = r.startYear;
  const guesses = [...new Set(scores.flatMap((s) => Object.keys(s.against)))];
  const held = scores.filter((s) => s.recordCells > 0);
  const pace = scores.filter((s) => s.line.family === 'pace');
  const sum = (of: 'inside' | 'scored') => pace.reduce((total, s) => total + s[of], 0);
  /** What the engine cannot say: as its runs said it, else as the lines show it. */
  const unsaid = [...new Set([...r.cannotSay, ...scores.flatMap((s) => s.missing)])];
  const grouped = [...Map.groupBy(scores, (s): Family => s.line.family)];
  const families = grouped.map(([family, of]) => ({ family, lines: of.map(lineData) }));
  return {
    engine: r.engine.id,
    reads: r.engine.reads,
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
      floor: startFloor(start, r.jobsUnderWay),
      office: { smallSqft: r.office.smallSqft, largeSqft: r.office.largeSqft },
      check: {
        met: r.startGap <= START_BAR,
        gap: r.startGap,
        bar: START_BAR,
        causes: r.startCauses,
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
    byFamily: grouped.map(([family, of]) => familyData(family, of, guesses)),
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
    totals: { note: TOTALS_NOTE, rows: r.totals },
    paceModel: modelData(PACE_TERMS, r.paceModel),
    workModel: r.workModel && modelData(WORK_TERMS, [r.workModel])
  };
}
export type Report = ReturnType<typeof reportData>;

const span = (low: number | null, high: number | null, say = shown): string =>
  low === null ? '-' : `${say(low)} to ${say(high)}`;

const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Line ids in rows, with commas between. */
const idRows = (ids: string[]): string[] =>
  wrapped(
    ids.map((id, i) => (i < ids.length - 1 ? `${id},` : id)),
    4
  );

/**
 * The rows of a table: the cell, the record, its range, the middle, the 80% of runs, whether it is
 * inside, the score and what is to say of it. A column is wider than usual where one of its entries
 * needs it. What is said of a score stands under its row, which has no room for it.
 */
function tableRows(table: string[][]): string[] {
  const wide = (column: number, usual: number, gap: number) =>
    Math.max(usual, ...table.map((row) => row[column].length + gap));
  const [cell, record, range] = [wide(0, 21, 0), wide(1, 8, 2), wide(2, 19, 0)];
  const [middle, most] = [wide(3, 8, 2), wide(4, 19, 2)];
  return table.flatMap((r) => {
    const row =
      `  ${r[0].padEnd(cell)}${r[1].padStart(record)}  ${r[2].padEnd(range)}` +
      `${r[3].padStart(middle)}  ${r[4].padEnd(most)}${r[5].padEnd(11)}${r[6]}`;
    return r[7] ? [row, `    ${r[7]}`] : row;
  });
}

function cellRow(c: CellData, say: Say): string[] {
  const short = c.runsWithValue < c.runs ? `${c.runsWithValue} of ${c.runs} runs` : '';
  const note =
    c.noScore === null
      ? short
      : [`no score: ${c.noScore}`, c.noScore === 'under half the runs' ? short : '']
          .filter(Boolean)
          .join(', ');
  return [
    c.cell,
    say(c.record),
    span(c.low, c.high, say),
    say(c.middle),
    span(c.low80, c.high80, say),
    c.inside === null ? '-' : c.inside ? 'inside' : 'outside',
    say(c.score),
    note
  ];
}

/** The records behind each cell where some have no size or an estimated one. */
function behindRows(cells: CellData[]): string[] {
  const held = cells.filter((c) => (c.unsized ?? 0) + (c.estimated ?? 0) > 0);
  if (held.length === 0) return [];
  const pieces = held.map((c, i) => `${c.cell}: ${countSaid(c)}${i < held.length - 1 ? ';' : ''}`);
  return [
    '  behind the record, where some have no size or an estimated one:',
    ...wrapped(pieces, 4)
  ];
}

/** The verdict on the engine against the guess `id`, naming both. */
function againstRow(engine: string, id: string, a: LineData['against'][string], say: Say): string {
  if (a.verdict === 'not compared') {
    const why =
      a.cannotSay.length > 0
        ? `, which cannot say ${unsaidWords(a.cannotSay)}`
        : a.givesNothing
          ? ', which gives nothing'
          : ': no cell both score';
    return `${engine} is not compared with ${id}${why}`;
  }
  const verdict =
    a.verdict === 'too few runs'
      ? `too few runs to compare ${engine} with ${id}`
      : a.verdict === 'no finding'
        ? `no finding between ${engine} and ${id}`
        : `${engine} is ${a.verdict} than ${id}`;
  return (
    `${verdict}. Over ${counted(a.cells, 'cell')} both score: ` +
    `${engine} ${say(a.engineScore)}, ${id} ${say(a.guessScore)}.`
  );
}

function lineRows(engine: string, line: LineData): string[] {
  const rows = titleRows(line);
  if (line.recordCells === 0) return [...rows, '  the record has no value'];
  // A line with nothing of the engine's has nothing to compare, and the row says why.
  if (line.missing) {
    const why =
      line.missing.cannotSay.length > 0
        ? `${engine} cannot say ${unsaidWords(line.missing.cannotSay)}`
        : `${engine} gives nothing`;
    const cells = counted(line.recordCells, 'cell');
    return [...rows, ...inRows(`missing: ${why} (the record has ${cells})`, 2)];
  }
  const say = sayOf(line, shown);
  return [
    ...rows,
    ...tableRows([
      ['cell', 'record', "record's range", 'middle', '80% of runs', 'record is', 'score', ''],
      ...line.cells.map((c) => cellRow(c, say))
    ]),
    ...behindRows(line.cells),
    line.meanScore === null
      ? `  no mean score for ${engine}: no cell is scored`
      : `  mean score of ${engine}: ${say(line.meanScore)} ` +
        `over ${counted(line.scoredCells, 'cell')}`,
    ...Object.entries(line.against).flatMap(([id, a]) =>
      inRows(againstRow(engine, id, a, say), 2, 4)
    )
  ];
}

const START_READ = { nothing: 'nothing', day: 'only its day', city: 'its city' };

const readsSaid = ({ start, market }: Reads): string =>
  `of the start, ${START_READ[start]}; of the market, ${market ?? 'nothing'}`;

const listed = (label: string, said: string[]): string[] =>
  said.length === 0 ? [`${label}: none`] : [`${label}:`, ...said.flatMap((s) => inRows(s, 2, 4))];

/** What the engine, or the guess `id`, leaves out and why. */
function gapRows(id: string, of: Report['gaps']): string[] {
  const rows = of.cannotSay.flatMap(({ what, lines }) => {
    const head = `${id} cannot say ${unsaidWords([what])}, which leaves out`;
    return lines.length === 0
      ? inRows(`${head} no line`, 2, 4)
      : [...inRows(`${head}:`, 2, 4), ...idRows(lines)];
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
  const size = (what: string, n: number) => `    ${what.padEnd(40)}${count(n)}`;
  const cause = (name: string, over: number | string, under: number | string) =>
    `      ${name.padEnd(42)}${String(over).padStart(7)}${String(under).padStart(8)}`;
  const floor = (what: string, of: (number | string)[]) =>
    `    ${what.padEnd(45)}${of.map((n) => String(n).padStart(11)).join('')}`;
  return [
    `The start, ${Number(start.day.slice(8))} ${monthSaid(start.day.slice(0, 7))}`,
    `  ${'Buildings under way'.padEnd(42)}${count(start.buildingsUnderWay)}`,
    "  by where the count of each one's homes comes from:",
    size('buildings with their own figure', start.sizeKnown),
    size("buildings with Planning's figure", start.fromPlanning),
    `${size("buildings with later permits' figure", start.carriedBack)}, ` +
      `which is ${start.carriedBackHomes} homes`,
    size('buildings with no figure', start.noSize),
    '  How many have a known floor by use (held back: known only from later, and not given):',
    floor('', ['known', 'held back', 'not known']),
    ...start.floor.map((f) => floor(f.what, [f.known, f.heldBack ?? '-', f.notKnown ?? '-'])),
    `  Office space the yearly limit still allows: ${thousands(start.office.smallSqft)} square feet ` +
      `in small buildings, ${thousands(start.office.largeSqft)} in large`,
    `  The 2007 state, built as the start is, against the 2015 roll: ` +
      `${check.met ? 'met' : 'missed'} (gap ${Number(check.gap.toFixed(3))}, bar ${check.bar})`,
    "    The gap is how far the history's added homes, 2007 to 2015, are from the roll's,",
    "    as a share of the roll's.",
    "    Its causes, in homes the history has over and under the roll's:",
    cause('cause', 'over', 'under'),
    ...check.causes.map((c) => cause(c.cause, c.over, c.under)),
    `    The lots behind them: ${check.command}`
  ];
}

/** The family table: a row a family, and for each guess a count of lines by verdict. */
function familyRows(engine: string, byFamily: Report['byFamily'], guesses: string[]): string[] {
  const few = byFamily.some((f) => guesses.some((id) => (f.guesses[id].tooFew ?? 0) > 0));
  const heads = ['better', 'worse', 'none', 'n/c', ...(few ? ['few'] : [])];
  const group = (cells: string[]) => `  ${cells.map((c) => c.padStart(6)).join('')}`;
  /** To the first guess's columns: two spaces, the family's name and its three counts of cells. */
  const before = ' '.repeat(2 + 13 + 3 * 8);
  const cell = (value: number | null) => (value === null ? '-' : String(value));
  const row = (family: string, of: string[], rest: string[][]) =>
    `  ${family.padEnd(13)}${of.map((c) => c.padStart(8)).join('')}${rest.map(group).join('')}`;
  const rows = byFamily.flatMap((f) => [
    row(
      f.family,
      [
        f.inside === null ? 'missing' : String(f.inside),
        f.scored === null ? 'missing' : String(f.scored),
        String(f.recordCells)
      ],
      guesses.map((id) => {
        const g = f.guesses[id];
        const counts = [g.better, g.worse, g.noFinding, g.notCompared];
        return [...counts, ...(few ? [g.tooFew] : [])].map(cell);
      })
    ),
    ...(f.caution ? [`    ${f.caution}`] : [])
  ]);
  return [
    'How each family did',
    `${before}  lines where ${engine} is better, worse than`,
    before + guesses.map((id) => `  ${id}`.padEnd(2 + heads.length * 6)).join(''),
    row(
      'family',
      ['inside', 'scored', 'record'],
      guesses.map(() => heads)
    ),
    ...rows,
    "  inside, scored, record: cells (one figure of one line) inside the runs' 80% range, scored,",
    '  and held by the record. none: no finding; n/c: not compared' +
      (few ? '; few: too few runs.' : '.'),
    '  No row adds the families up: they measure different things.',
    '  Each line is set out below, under its family.'
  ];
}

/** How to read the tables; the verdicts are on `engine`. */
const legend = (engine: string): string[] => [
  'How to read the tables',
  "  record       the history's figure; record's range: what other recorded days, and for floor the",
  '               sizes, could make it',
  '  middle       the middle run',
  '  80% of runs  from the run a tenth of the way up to the run nine tenths of the way up',
  "  record is    inside when the record's range and the 80% of runs meet, else outside",
  "  score        how far the runs are from the record, in the line's own units. Lower is closer;",
  '               0 is every run on the record. A cell under half the runs have is not scored.',
  '  k            thousands of square feet',
  "  n            what is behind the record's figure: buildings, jobs or approvals",
  ...inRows(`with no size ${COUNT_WORDS.unsized}`, 2, 15),
  `  estimated    ${COUNT_WORDS.estimated}`,
  ...inRows(
    `Under each line, ${engine} is judged against each guess. Better or worse needs the same ` +
      'answer with the record at its figure, at the low and at the high of its range, each by ' +
      'more than chance between runs gives; else it is no finding. A side that draws at random ' +
      'needs 5 runs to be compared.',
    2
  )
];

/** A model's terms as a table, a row a line, under what the model is. */
function modelRows(
  { note, lines }: Report['paceModel'],
  { head, family, formula }: { head: string; family: Family; formula: string[] }
): string[] {
  const names = lines[0]?.terms.map((t) => t.name) ?? [];
  const nameOf = (line: string) => line.replace(`${family}/`, '');
  const flips = names.flatMap((name) => {
    const flipped = lines.filter((l) => l.terms.some((t) => t.name === name && t.changesSign));
    return flipped.length > 0 ? `${name} (${flipped.map((l) => nameOf(l.line)).join(', ')})` : [];
  });
  const table = [
    [`${family} line`, ...names],
    ...lines.map((l) => [
      nameOf(l.line),
      ...l.terms.map((t) => `${shown(t.value)} (${shown(t.low)} to ${shown(t.high)})`)
    ])
  ];
  /** Each column as wide as its widest entry, and two spaces more. */
  const widths = table[0].map((_, i) => Math.max(...table.map((r) => r[i].length)) + 2);
  const aligned = table.map((r) => `  ${r.map((c, i) => c.padEnd(widths[i])).join('')}`.trimEnd());
  return [
    head,
    note,
    ...formula,
    'In brackets: the least and most a term is when about five years are left out in turn.',
    ...aligned,
    ...inRows(`Change sign when years are left out: ${flips.join('; ') || 'none'}.`, 0)
  ];
}

const paceRows = (model: Report['paceModel']): string[] =>
  modelRows(model, {
    head: 'The pace model (a guess)',
    family: 'pace',
    formula: [
      "The square root of a year's figure = constant + last year x the square root of the year",
      'before + price change x the change in county home price, in constant dollars (0.1 is 10% up).'
    ]
  });

const workRows = (model: Report['paceModel']): string[] =>
  modelRows(model, {
    head: 'The model of work space (a guess)',
    family: 'work',
    formula: [
      "The square root of a year's square feet = constant + last year x the square root of the year",
      'before + office vacancy x the percent of offices empty as January sees it.'
    ]
  });

function insideRows(engine: string, { inside, scored, recordCells }: Report['inside']): string[] {
  if (scored === 0) {
    return inRows(
      `Inside its 80% range: nothing to count. ${engine} has no score on any of the ` +
        `${recordCells} cells with many records that the record has.`,
      0,
      2
    );
  }
  return [
    `Inside its 80% range: ${inside} of ${scored} cells with many records (about 8 in 10 is right)`,
    ...inRows(
      `${recordCells - scored} of the ${recordCells} such cells the record has are not scored: ` +
        'their line is left out, or under half the runs have a value.',
      2
    )
  ];
}

function totalRows(d: Report): string[] {
  const { note, rows } = d.totals;
  const row = (what: string, engine: string, record: string) =>
    `  ${what.padEnd(54)}${engine.padStart(10)}${record.padStart(10)}`;
  return [
    `Totals over ${yearOf(d.from)} to ${yearOf(d.until)}: no sign of skill`,
    ...inRows(note, 2),
    row('', 'middle run', 'record'),
    ...rows.map(({ what, part, engine, record }) =>
      row(`${part ? '  ' : ''}${what}`, shown(engine), shown(record))
    ),
    ...(rows.some((r) => r.engine === null) ? [`  -: ${d.engine} does not say.`] : [])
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
    ...familyRows(
      d.engine,
      d.byFamily,
      d.guesses.map((g) => g.id)
    ),
    '',
    ...startRows(d.start),
    '',
    ...(d.reads ? [`What it reads: ${readsSaid(d.reads)}`] : []),
    ...listed('Concessions', d.concessions),
    ...listed('Settings chosen to match the yearly totals', d.setToMatchPace),
    ...listed('Events given to the run', d.eventsGiven),
    ...listed(
      'Guesses it is compared with',
      d.guesses.map((g) => (g.says ? `${g.id}: ${g.says}` : g.id))
    ),
    '',
    ...legend(d.engine)
  ];
  for (const { family, lines } of d.families) {
    out.push('', `== ${family}`);
    for (const line of lines) out.push(...lineRows(d.engine, line));
  }
  out.push(
    '',
    ...insideRows(d.engine, d.inside),
    `Pace: ${d.pace.inside} of ${d.pace.scored} years inside. Too few independent years to judge.`,
    '  A year of each pace line counts once.',
    '',
    ...totalRows(d),
    '',
    'What cannot be said, and the lines left out',
    ...gapRows(d.engine, d.gaps),
    ...d.guessGaps.flatMap((guess) => gapRows(guess.id, guess)),
    '',
    ...paceRows(d.paceModel),
    ...(d.workModel ? ['', ...workRows(d.workModel)] : [])
  );
  return out.map((row) => row.trimEnd()).join('\n');
}

export interface SwingsInput {
  engine: ReportedEngine;
  seeds: number;
  recordKey: string;
  /** The year whose city the runs start from, its dates moved to 1990. */
  startYear: number;
  /** How far the history's own homes authorised are in step with the Census count. */
  historyInStep: number | null;
  /** The engine, then the guess beside it. */
  sides: { id: string; rows: SwingRow[] }[];
}

/** The figures of the swings, under their headings, in the order printed. */
const SWING_FIGURES: [heading: string, figures: [cell: string, said: string][]][] = [
  [
    'Size',
    [
      ['spread', 'spread of the years'],
      ['highest-year', 'highest single year'],
      ['lowest-year', 'lowest single year']
    ]
  ],
  [
    'Length: years from low to high are below 0 when the high comes first',
    [
      ['follows-last', 'follows the year before'],
      ['low-to-high', 'years from low to high']
    ]
  ],
  [
    'Timing',
    [
      ['low-at', 'year of the low (3 years)'],
      ['high-at', 'year of the high (3 years)'],
      ['with-census', 'in step with the Census']
    ]
  ]
];
const YEAR_CELLS = ['low-at', 'high-at'];

export function swingsData(r: SwingsInput) {
  const first = yearOf(SWING_YEARS.from);
  const last = yearOf(SWING_YEARS.until);
  return {
    engine: r.engine.id,
    from: `${first}-01`,
    until: `${last}-12`,
    months: (last - first + 1) * 12,
    seeds: r.seeds,
    recordKey: r.recordKey,
    startYear: r.startYear,
    reads: r.engine.reads,
    historyInStep: r.historyInStep,
    concessions: r.engine.notes?.concessions ?? [],
    setToMatchPace: r.engine.notes?.setToMatchPace ?? [],
    eventsGiven: r.engine.notes?.eventsGiven ?? [],
    sides: r.sides
  };
}

/** A year between two, as a middle or an end of a range may be, to one place. */
const figure = (cell: string, value: number | null): string =>
  value !== null && YEAR_CELLS.includes(cell) ? String(Number(value.toFixed(1))) : shown(value);

function swingRows({ sides, historyInStep }: SwingsInput): string[] {
  const width = Math.max(16, ...sides.map(({ id }) => id.length + 2));
  const line = (said: string, census: string, id: string, rest: string[]) =>
    `  ${said.padEnd(29)}${census.padStart(6)}  ${id.padEnd(width)}` +
    `${rest[0].padStart(6)}  ${rest[1].padEnd(20)}${rest[2]}`;
  const rows = [line('figure', 'Census', 'run by', ['middle', '80% of runs', 'Census is'])];
  for (const [heading, figures] of SWING_FIGURES) {
    rows.push(heading);
    for (const [cell, said] of figures) {
      sides.forEach(({ id, rows: held }, side) => {
        const got = held.find((row) => row.cell === cell)!;
        const range =
          got.low80 === null ? '-' : `${figure(cell, got.low80)} to ${figure(cell, got.high80)}`;
        rows.push(
          line(side === 0 ? `  ${said}` : '', side === 0 ? figure(cell, got.census) : '', id, [
            figure(cell, got.middle),
            range,
            got.inside === null ? '-' : got.inside ? 'inside' : 'outside'
          ])
        );
        if (got.runsWithValue < got.runs) {
          const said =
            got.runsWithValue === 0
              ? `none of the ${got.runs} runs has`
              : `only ${got.runsWithValue} of ${got.runs} runs have`;
          rows.push(`      ${said} this figure`);
        }
      });
      if (cell === 'with-census' && historyInStep !== null) {
        rows.push(
          `      the history itself is ${shown(Number(historyInStep.toFixed(2)))} in step ` +
            'with the Census: an engine built on',
          '      the history cannot be expected to come closer than that'
        );
      }
    }
  }
  return rows;
}

const SWING_KEY = [
  'How to read the table',
  '  Each series of 15 years is divided by its own mean first, so only its shape counts, not how',
  '  many homes. 1 is an average year.',
  '  Census       the Census count of homes permitted in the city',
  "  run by       whose runs; a run's series is its homes authorised in each year",
  '  middle       the middle run',
  '  80% of runs  from the run a tenth of the way up to the run nine tenths of the way up',
  '  Census is    inside when the Census figure is in the 80% of runs, else outside;',
  '               - when under half the runs have the figure',
  '  A wide range holds almost anything: inside a wide range tells little.',
  '  spread of the years      how far a year is from the average year, as a typical distance',
  '                           (standard deviation)',
  '  single year              that year over the average year: 2 is twice the average',
  '  follows the year before  near 1: a high year comes after a high one; near 0: it does not',
  '  low and high (3 years)   the lowest and highest average of three years, named by the middle',
  '                           year, which need not be the single lowest or highest; of equal',
  '                           ones the first',
  '  in step with the Census  the correlation of the two series; the Census with itself is 1,',
  '                           so outside only says the runs are not exactly in step with it;',
  '                           near 0 they do not rise and fall together at all'
];

/** What the engine is given, what it reads of it, and what that leaves to chance. */
function givenRows(id: string, reads: Reads, startYear: number): string[] {
  const { from, until } = SWING_YEARS;
  const said =
    `${id} is given the city of 1 January ${startYear}, its dates moved back ` +
    `${startYear - yearOf(from)} years (not the city of ${yearOf(from)}), and the market of ` +
    `${yearOf(from)} to ${yearOf(until)}, one month at a time. It reads of the start ` +
    `${START_READ[reads.start]}, and of the market ${reads.market ?? 'nothing'}.`;
  const chance =
    reads.market === null
      ? ` It reads no market, so any likeness of its ups and downs to those of ${yearOf(from)} ` +
        `to ${yearOf(until)} is by chance alone: a year of the low or high inside its range is ` +
        'no success.'
      : '';
  return inRows(`${said}${chance}`, 0);
}

export function swingsText(r: SwingsInput): string {
  const d = swingsData(r);
  const span = `${yearOf(d.from)} to ${yearOf(d.until)}`;
  return [
    `Replay of San Francisco, ${monthSaid(d.from)} to ${monthSaid(d.until)} (${d.months} months)`,
    `Engine: ${d.engine}`,
    `Runs: ${d.seeds}, seeds 1 to ${d.seeds}`,
    `History of 2005 to 2025: ${d.recordKey}`,
    '',
    // The pace model starts from no city.
    `Swings, ${span}` +
      (d.sides.every((s) => s.id === 'pace-model') ? '' : `, from the ${d.startYear} city`),
    ...swingRows(r),
    '',
    'This is one stretch of 15 years: read it as a description. It gives no verdict and no total.',
    ...(d.reads ? givenRows(d.engine, d.reads, d.startYear) : []),
    ...(d.sides.some((s) => s.id === 'pace-model')
      ? [
          'pace-model is a guess: each year from the year before and the change in home price.',
          'It is fitted on homes authorised, 2005 to 2025, and starts at their mean.',
          'It starts from no city and reads of the market the county home price only.'
        ]
      : []),
    '',
    ...SWING_KEY,
    ...(r.engine.notes
      ? [
          '',
          `About ${d.engine}, in its own words (written for the run of 2005 to 2025)`,
          ...listed('Concessions', d.concessions),
          ...listed('Settings chosen to match the yearly totals', d.setToMatchPace),
          ...listed('Events given to the run', d.eventsGiven)
        ]
      : [])
  ]
    .map((row) => row.trimEnd())
    .join('\n');
}
