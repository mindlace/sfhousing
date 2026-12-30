/** `sizes report`: how many have a size and from what, and square feet by year and use. */
import type { ThingSummary } from '../history/summary';
import { FLOOR_USES, type FloorUse } from '../lib/uses';
import { keyOf } from './job-work';
import {
  FLAGS,
  NO_SIZES,
  PROJECT_FLAGS,
  type Amount,
  type ByUse,
  type JobSize,
  type ProjectFlag,
  type ProjectSize,
  type SizeSource,
  type Spreads,
  type ThingSize
} from './form';
import { flagText, noneText, notCountedText, projectFlagText, sourceText } from './plain';
import { asOne, rangeOfSum } from './range';
import type { Sizes } from './read';
import { completedOn, yearIn } from './spreads';

export interface Table {
  title: string;
  head: string[];
  body: string[][];
  note?: string;
}
export interface ReportFrom {
  things: ReadonlyMap<string, ThingSummary>;
  /** Dollars that each permit declares, by thing. */
  costs: ReadonlyMap<string, number>;
  /** The projects' plans that are the floor of a building or of a later plan. */
  leftOut: ProjectSize[];
}

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const whole = (n: number): string => Math.round(n).toLocaleString('en-US');
const thousands = (n: number): string => whole(n / 1000);
const share = (part: number, all: number): string =>
  all === 0 ? '-' : `${((100 * part) / all).toFixed(1)}%`;
/** The middle of the widths, high less low over the size. */
function middleWidth(amounts: Amount[]): string {
  const widths = amounts
    .filter((a) => a.squareFeet > 0)
    .map((a) => (a.high - a.low) / a.squareFeet)
    .sort((a, b) => a - b);
  if (widths.length === 0) return '-';
  const at = (widths.length - 1) / 2;
  return `${Math.round(50 * (widths[Math.floor(at)] + widths[Math.ceil(at)]))}%`;
}

const CLASSES = ['homes only', 'homes and other uses', 'other uses only', 'no use found'] as const;
function classOfUses(uses: string): (typeof CLASSES)[number] {
  const list = uses.split(',').filter(Boolean);
  if (list.length === 0) return 'no use found';
  if (!list.includes('housing')) return 'other uses only';
  return list.length === 1 ? 'homes only' : 'homes and other uses';
}

/** A building or a demolition with what the report groups it by. */
interface Row {
  size: ThingSize;
  kind: 'building' | 'demolition';
  state: string;
  of: (typeof CLASSES)[number];
  year: number | null;
  cost: number;
}
function rowsOf(sizes: Sizes, { things, costs }: ReportFrom): Row[] {
  return [...sizes.things.values()].map((size) => {
    const s = things.get(size.thing)!;
    const { kind, state, usesBefore = '', usesAfter = '' } = s.thing.values;
    const completed = completedOn(s);
    return {
      size,
      kind: kind as Row['kind'],
      state,
      of: classOfUses(size.side === 'after' ? usesAfter : usesBefore),
      year: completed === null ? null : yearIn(completed),
      cost: costs.get(size.thing) ?? 0
    };
  });
}
const totalsOf = (rows: Row[]): Amount[] => rows.flatMap(({ size }) => size.total ?? []);
const isSized = ({ size }: Row): boolean => size.total !== null;
const costOf = (rows: Row[]): number => sum(rows.map((r) => r.cost));

const SINCE = [2005, 2025];
function coverage(rows: Row[]): Table {
  const isSince = ({ state, year }: Row): boolean =>
    state === 'delivered' && year !== null && year >= SINCE[0] && year <= SINCE[1];
  const groups: [name: string, holds: (r: Row) => boolean][] = [
    ['delivered', (r) => r.state === 'delivered'],
    [`of those, ${SINCE.join(' to ')}`, isSince],
    ['open', (r) => r.state === 'open']
  ];
  const body = (['building', 'demolition'] as const).flatMap((kind) =>
    groups.flatMap(([name, holds]) =>
      CLASSES.flatMap((of) => {
        const own = rows.filter((r) => r.kind === kind && r.of === of && holds(r));
        const sized = own.filter(isSized);
        if (own.length === 0) return [];
        return [
          [
            ...[`${kind}s`, name, of, whole(own.length), whole(sized.length)],
            share(sized.length, own.length),
            whole(costOf(own) / 1e6),
            share(costOf(sized), costOf(own)),
            thousands(sum(totalsOf(sized).map((a) => a.squareFeet))),
            middleWidth(totalsOf(sized))
          ]
        ];
      })
    )
  );
  return {
    title: 'Buildings and demolitions with a size',
    head: [
      ...['What', 'State', 'Uses', 'Number', 'With a size', 'Share'],
      ...['Cost, $M', 'Share of cost', 'Sq ft, 1,000s', 'Middle width']
    ],
    body,
    note: 'The width is the high less the low, over the size.'
  };
}

function bySource(rows: Row[]): Table {
  const sourcesIn = (of: Row[]): SizeSource[] =>
    (Object.keys(sourceText) as SizeSource[]).filter((s) =>
      of.some((r) => r.size.total?.source === s)
    );
  return {
    title: 'What gives the total',
    head: ['What', 'State', 'Source', 'Number', 'Cost, $M', 'Sq ft, 1,000s', 'Middle width'],
    body: (['building', 'demolition'] as const).flatMap((kind) =>
      ['delivered', 'open'].flatMap((state) => {
        const own = rows.filter((r) => r.kind === kind && r.state === state);
        return sourcesIn(own).map((source) => {
          const from = own.filter((r) => r.size.total?.source === source);
          return [
            ...[`${kind}s`, state, sourceText[source], whole(from.length)],
            whole(costOf(from) / 1e6),
            thousands(sum(totalsOf(from).map((a) => a.squareFeet))),
            middleWidth(totalsOf(from))
          ];
        });
      })
    )
  };
}

const PARTS = ['added', 'removed', 'moved'] as const;
type Part = (typeof PARTS)[number];
const movesOf = (j: JobSize): Amount[] => j.moved.flatMap((m) => m.amount ?? []);
const amountsOf = (j: JobSize, part: Part): Amount[] =>
  part === 'moved' ? movesOf(j) : Object.values(j[part]);
const isSizedJob = (j: JobSize): boolean => PARTS.some((part) => amountsOf(j, part).length > 0);

function jobsTable(jobs: JobSize[], costs: ReportFrom['costs']): Table {
  /** The largest cost of a job's permits: a revision may repeat it. */
  const cost = (of: JobSize[]): number =>
    sum(of.map((j) => Math.max(0, ...j.permits.map((id) => costs.get(keyOf(id)) ?? 0))));
  return {
    title: 'Jobs that change floor or its use',
    head: ['State', 'Number', 'In a total', 'With a size', 'Share', 'Cost, $M', 'Share of cost'],
    body: (['delivered', 'open'] as const).map((state) => {
      const own = jobs.filter((j) => j.state === state);
      const counted = own.filter((j) => j.notCounted === undefined);
      const sized = counted.filter(isSizedJob);
      return [
        ...[state, whole(own.length), whole(counted.length), whole(sized.length)],
        share(sized.length, counted.length),
        whole(cost(counted) / 1e6),
        share(cost(sized), cost(counted))
      ];
    })
  };
}
function jobsBySource(jobs: JobSize[]): Table {
  const body = (['delivered', 'open'] as const).flatMap((state) =>
    PARTS.flatMap((part) => {
      const all = jobs.filter((j) => j.state === state).flatMap((j) => amountsOf(j, part));
      return (Object.keys(sourceText) as SizeSource[]).flatMap((source) => {
        const own = all.filter((a) => a.source === source);
        if (own.length === 0) return [];
        return [
          [
            ...[state, part, sourceText[source], whole(own.length)],
            thousands(sum(own.map((a) => a.squareFeet))),
            middleWidth(own)
          ]
        ];
      });
    })
  );
  return {
    title: 'What gives the size of a job',
    head: ['State', 'Floor', 'Source', 'Sizes', 'Sq ft, 1,000s', 'Middle width'],
    body
  };
}

/** One row a name that is there, with how many of each kind of thing have it. */
function counted(
  title: string,
  names: [name: string, text: string][],
  has: { building: string[]; demolition: string[]; job: string[] }
): Table {
  const count = (list: string[], name: string): number => list.filter((n) => n === name).length;
  return {
    title,
    head: ['Name', 'What it says', 'Buildings', 'Demolitions', 'Jobs'],
    body: names.flatMap(([name, text]) => {
      const each = [has.building, has.demolition, has.job].map((list) => count(list, name));
      return sum(each) === 0 ? [] : [[name, text, ...each.map(whole)]];
    })
  };
}

/** The floor of a year of one kind, by use, and how many of it have no size. */
interface Yearly {
  year: number | null;
  what: 'built' | 'added' | 'moved to' | 'moved from' | 'taken out' | 'demolished';
  floors: [FloorUse | 'parking', Amount][];
  /** What it comes to without parking, as one: the uses of a building or a job err together. */
  all: Amount[];
  unsized: boolean;
}
const WHATS: Yearly['what'][] = [
  ...(['built', 'added', 'moved to', 'moved from', 'taken out', 'demolished'] as const)
];
const entries = (of: ByUse) => Object.entries(of) as [FloorUse, Amount][];

function yearlyOf(rows: Row[], jobs: JobSize[], things: ReportFrom['things']): Yearly[] {
  const ofThings = rows
    .filter((r) => r.state === 'delivered' && r.size.sameAs === undefined)
    .map(({ kind, year, size }): Yearly => ({
      year,
      what: kind === 'building' ? 'built' : 'demolished',
      floors: entries(size.byUse),
      all: size.total ? [size.total] : [],
      unsized: size.total === null
    }));
  const ofJobs = jobs
    .filter((j) => j.state === 'delivered')
    .flatMap((j): Yearly[] => {
      const days = j.permits.flatMap((id) => completedOn(things.get(keyOf(id))!) ?? []);
      const year = days.length === 0 ? null : yearIn(days.sort().at(-1)!);
      const isOf = (value: string): boolean =>
        j.permits.some((id) => things.get(keyOf(id))!.thing.values[value] === 'yes');
      const [added, removed] = [entries(j.added), entries(j.removed)];
      const sized = j.moved.flatMap((m) => (m.amount ? [{ ...m, amount: m.amount }] : []));
      const isCounted = j.notCounted === undefined;
      const row = (what: Yearly['what'], floors: Yearly['floors'], unsized: boolean): Yearly[] => {
        const own = floors.flatMap(([use, a]) => (use === 'parking' ? [] : [a]));
        const all = own.length > 0 ? [asOne(own)] : [];
        return floors.length > 0 || unsized ? [{ year, what, floors, all, unsized }] : [];
      };
      const isMoveUnsized = j.moved.length > sized.length;
      /** The floors by use, those of one use as one. */
      const byUse = (of: Yearly['floors']): Yearly['floors'] =>
        [...new Set(of.map(([use]) => use))].map((use) => [
          use,
          asOne(of.flatMap(([u, a]) => (u === use ? [a] : [])))
        ]);
      // Floor that is told as moved has its size there.
      const isAddUnsized = added.length === 0 && !j.flags.includes('told-as-moved');
      return [
        ...row('added', added, isCounted && isAddUnsized && isOf('addsFloorArea')),
        ...row('taken out', removed, isCounted && removed.length === 0 && isOf('removesFloorArea')),
        ...row('moved to', byUse(sized.map((m) => [m.to, m.amount])), isMoveUnsized),
        ...row('moved from', byUse(sized.map((m) => [m.from, m.amount])), isMoveUnsized)
      ];
    });
  return [...ofThings, ...ofJobs];
}

function byYear(all: Yearly[], spreads: Spreads): Table {
  const years = [...new Set(all.map((y) => y.year))].sort(
    (a, b) => (a ?? Infinity) - (b ?? Infinity)
  );
  const cell = (amounts: Amount[]): string => {
    if (amounts.length === 0) return '';
    const { value, low, high } = rangeOfSum(amounts, spreads);
    return `${thousands(value)} (${thousands(low)} to ${thousands(high)})`;
  };
  const uses = [...FLOOR_USES, 'parking'] as const;
  return {
    title: 'Square feet by year and use, in thousands',
    head: ['Year', 'Floor', ...uses, 'All but parking', 'Of', 'With no size'],
    body: years.flatMap((year) =>
      WHATS.flatMap((what) => {
        const own = all.filter((y) => y.year === year && y.what === what);
        if (own.length === 0) return [];
        const of = (use: FloorUse | 'parking'): Amount[] =>
          own.flatMap((y) => y.floors.flatMap(([u, a]) => (u === use ? [a] : [])));
        return [
          [
            ...[year === null ? 'not known' : String(year), what],
            ...uses.map((use) => cell(of(use))),
            cell(own.flatMap((y) => y.all)),
            whole(own.length),
            whole(own.filter((y) => y.unsized).length)
          ]
        ];
      })
    ),
    note:
      'By the year the work was finished. Floor moved from one use to another is in both of its ' +
      'rows, and in neither what is built nor what is demolished.'
  };
}

/** The plans of projects with no building yet, and the floor of the lots by their shapes. */
function plansAndLots(sizes: Sizes, leftOut: ProjectSize[]): Table {
  const floor = (of: { squareFeet: number }[]): string =>
    thousands(sum(of.map((a) => a.squareFeet)));
  const row = (name: string, plans: ProjectSize[]): string[] => [
    ...[name, whole(plans.length), floor(plans.flatMap((p) => Object.values(p.after)))]
  ];
  const plans = [...sizes.projects.values()];
  const byFlag = (name: string, of: ProjectSize[]): string[][] =>
    PROJECT_FLAGS.flatMap((flag: ProjectFlag) => {
      const own = of.filter((p) => p.flags.includes(flag));
      return own.length === 0 ? [] : [row(`${name}: ${projectFlagText[flag]}`, own)];
    });
  const lots = [...sizes.lots.values()];
  return {
    title: 'Plans with no building yet, and what stood on the lots',
    head: ['What', 'Number', 'Sq ft after, 1,000s'],
    body: [
      row('plans', plans),
      ...byFlag('of them', plans),
      ...byFlag('left out, the same floor', leftOut),
      ['lots, by the shapes of 2023', whole(lots.length), floor(lots)]
    ],
    note: 'A plan may be in both rows "of them", and has a low of 0 there.'
  };
}

/** The report's tables. Those given up are in none of them but in a line of their own. */
export function reportOf(sizes: Sizes, from: ReportFrom): Table[] {
  const all = rowsOf(sizes, from);
  const live = all.filter((r) => r.state !== 'ended');
  const own = live.filter((r) => r.size.sameAs === undefined);
  const of = (kind: Row['kind']): Row[] => own.filter((r) => r.kind === kind);
  const inTotal = sizes.jobs.filter((j) => j.notCounted === undefined);
  const nones = (rows: Row[]): string[] => rows.flatMap((r) => r.size.none ?? []);
  const flags = (rows: Row[]): string[] => rows.flatMap((r) => r.size.flags);
  /** A job's reasons, each once. */
  const nonesOfJob = (j: JobSize): string[] => [
    ...new Set([j.none, ...j.moved.map((m) => m.none)].filter((n) => n !== undefined))
  ];
  const outside = Object.entries(notCountedText).map(([name, text]) => [
    `jobs: ${text}`,
    whole(sizes.jobs.filter((j) => j.notCounted === name).length)
  ]);
  const ended = (kind: Row['kind']): string =>
    whole(all.filter((r) => r.state === 'ended' && r.kind === kind).length);
  return [
    coverage(own),
    bySource(own),
    jobsTable(sizes.jobs, from.costs),
    jobsBySource(inTotal),
    counted(
      'Why there is no size',
      NO_SIZES.map((n) => [n, noneText[n]]),
      {
        building: nones(of('building')),
        demolition: nones(of('demolition')),
        job: inTotal.flatMap(nonesOfJob)
      }
    ),
    counted(
      'Flags',
      FLAGS.map((f) => [f, flagText[f]]),
      {
        building: flags(of('building')),
        demolition: flags(of('demolition')),
        job: inTotal.flatMap((j) => j.flags)
      }
    ),
    {
      title: 'In no total',
      head: ['What', 'Number'],
      body: [
        ['buildings given up', ended('building')],
        ['demolitions given up', ended('demolition')],
        ["permits that repeat another's building", whole(live.length - own.length)],
        ...outside
      ]
    },
    plansAndLots(sizes, from.leftOut),
    byYear(yearlyOf(live, sizes.jobs, from.things), sizes.spreads)
  ];
}

/** Tables as text: in columns, or as markdown. */
export function linesOf(tables: Table[], markdown: boolean): string[] {
  return tables.flatMap(({ title, head, body, note }) => {
    const width = head.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
    const line = (cells: string[]): string =>
      markdown
        ? `| ${cells.join(' | ')} |`
        : cells
            .map((c, i) => c.padEnd(width[i]))
            .join('  ')
            .trimEnd();
    return [
      markdown ? `### ${title}` : title,
      ...(markdown ? [''] : []),
      line(head),
      ...(markdown ? [`|${head.map(() => ' --- |').join('')}`] : []),
      ...body.map(line),
      ...(note ? (markdown ? ['', note] : [note]) : []),
      ''
    ];
  });
}
