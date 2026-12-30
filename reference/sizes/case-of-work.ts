/** Which Planning case is of a permit's own work, so that the case's floor can size it. */
import type { Subject } from '../lib/claim';
import { parseAreaFigure } from '../lib/uses';
import { recordView } from '../group/state';
import type { Index, Thing } from '../group/things';
import { sweepBars, type BarCase } from '../history/bars';
import type { ThingClaims } from '../history/gather';
import { atOrAbove } from '../history/new-structure';
import type { ThingSummary } from '../history/summary';
import { dayOf, filedOn } from './days';
import { readHistory, readRecords } from './inputs';
import {
  answerOf,
  readSizesAnswers,
  sizesJob,
  type SizesJob,
  type SizesQuestion
} from './question';
import type { SizesTable } from './rules';

/** `thing` and `case` are thing keys. */
export interface CasePair {
  thing: string;
  case: string;
  sameProject: boolean;
  /** Whether the case's own record names the permit. The grouping joins no permit two cases name. */
  named: boolean;
  /**
   * Whether the thing has a case of its own, one of its project or that names it, whether or not
   * that case states a floor. Such a thing takes no other case for sharing its lot.
   */
  hasOwnCase: boolean;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** The source of Planning's columns of square feet by use. */
export const PLANNING_FLOOR = 'datasf-planning-floor-area';
const PLANNING_COLUMNS = `${PLANNING_FLOOR}#`;
/** What the history says of an alteration's work, each `yes` or not. */
export const CHANGES: readonly string[] = [
  'addsFloorArea',
  'removesFloorArea',
  'changesUse',
  'homesFromGarage'
];

const isCase = ({ thing }: ThingSummary): boolean => thing.values.kind === 'planning-case';
/** Whether Planning's columns give the case any floor but parking. */
const isSized = ({ figures }: ThingSummary): boolean =>
  figures.some((f) => {
    const area = parseAreaFigure(f.values.figure);
    return (
      (area?.side === 'before' || area?.side === 'after') &&
      area.use !== 'parking' &&
      f.figures.value > 0 &&
      f.from.some((id) => id.startsWith(PLANNING_COLUMNS))
    );
  });

/** Whether it is an alteration that the history says adds, takes away or moves floor. */
export function altersFloor({ thing: { values } }: ThingSummary): boolean {
  const alters = values.kind === 'alteration' || values.kind === 'space-alteration';
  return alters && CHANGES.some((c) => values[c] === 'yes');
}
/** Whether the work makes, takes away or moves floor: what a case may size. */
export const movesFloor = (s: ThingSummary): boolean =>
  ['building', 'demolition'].includes(s.thing.values.kind) || altersFloor(s);

/** Today's lots of a thing. */
export const lotsOf = (s: ThingSummary): string[] =>
  (s.thing.values.lots ?? '').split(',').filter(Boolean);

const YEARS_BEFORE = 10;
const YEARS_AFTER = 2;
const firstOf = (day: string): string => (day.length === 4 ? `${day}-01-01` : day);
const lastOf = (day: string): string => (day.length === 4 ? `${day}-12-31` : day);
const plusYears = (day: string, years: number): string =>
  `${Number(day.slice(0, 4)) + years}${day.slice(4)}`;
/** Whether a case was filed from 10 years before its permit to 2 after; a year alone can be any day. */
const inReach = (filed: string, permit: string): boolean =>
  lastOf(filed) >= plusYears(firstOf(permit), -YEARS_BEFORE) &&
  firstOf(filed) <= plusYears(lastOf(permit), YEARS_AFTER);

/** By permit, the cases whose own record names it. */
function casesNaming(dataDir: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of readRecords(dataDir).index.statements) {
    if (s.kind !== 'permit') continue;
    const cases = out.get(s.to);
    if (cases) cases.add(s.from);
    else out.set(s.to, new Set([s.from]));
  }
  return out;
}

/** The cases of a permit's project, and those that name it, that state no floor. */
export function casesWithoutFloor(dataDir: string): (permit: string) => string[] {
  const { things, projectOf } = readHistory(dataDir);
  const naming = casesNaming(dataDir);
  const byProject = new Map<string, string[]>();
  for (const [key, s] of things) {
    const project = projectOf.get(key);
    if (!isCase(s) || isSized(s) || project === undefined) continue;
    byProject.set(project, [...(byProject.get(project) ?? []), key]);
  }
  return (permit) => {
    const named = [...(naming.get(permit) ?? [])].filter((key) => {
      const s = things.get(key);
      return s !== undefined && isCase(s) && !isSized(s);
    });
    return [...new Set([...(byProject.get(projectOf.get(permit) ?? '') ?? []), ...named])];
  };
}

/** Orders cases by approval, the latest first, those with no such day last and by number. */
export function byApproval(dataDir: string): (a: string, b: string) => number {
  const { things } = readHistory(dataDir);
  const approved = (key: string): string => dayOf(things.get(key)!, 'entitlement-approved') ?? '';
  return (a, b) => cmp(approved(b), approved(a)) || cmp(a, b);
}

/**
 * Every sized case of the thing's project, each that names its permit, and each on its lots filed
 * from 10 years before to 2 after its permit.
 */
export function casePairs(dataDir: string): CasePair[] {
  const { things, projectOf } = readHistory(dataDir);
  const byPermit = casesNaming(dataDir);
  const byProject = new Map<string, string[]>();
  const byLot = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, at: string, key: string): void => {
    const list = to.get(at);
    if (list) list.push(key);
    else to.set(at, [key]);
  };
  const filed = new Map<string, string | null>();
  const projectsWithCase = new Set<string>();
  for (const [key, s] of things) {
    if (!isCase(s)) continue;
    const project = projectOf.get(key);
    if (project !== undefined) projectsWithCase.add(project);
    if (!isSized(s)) continue;
    filed.set(key, filedOn(s, 'application-filed'));
    if (project !== undefined) add(byProject, project, key);
    for (const lot of lotsOf(s)) add(byLot, lot, key);
  }
  const out: CasePair[] = [];
  for (const [thing, s] of things) {
    if (!movesFloor(s)) continue;
    const project = projectOf.get(thing) ?? '';
    const own = new Set(byProject.get(project));
    const permit = filedOn(s, 'permit-filed');
    const naming = byPermit.get(thing) ?? new Set();
    const onLot = lotsOf(s)
      .flatMap((lot) => byLot.get(lot) ?? [])
      .filter((key) => {
        const day = filed.get(key)!;
        return permit !== null && day !== null && inReach(day, permit);
      });
    const sized = [...naming].filter((key) => filed.has(key));
    const hasOwnCase = projectsWithCase.has(project) || naming.size > 0;
    for (const key of new Set([...own, ...sized, ...onLot]))
      out.push({ thing, case: key, sameProject: own.has(key), named: naming.has(key), hasOwnCase });
  }
  return out.sort((a, b) => cmp(a.thing, b.thing) || cmp(a.case, b.case));
}

/** Whether the case is taken as of the work until an answer says no: `noBar` decides it. */
const isOwn = (p: Pick<CasePair, 'sameProject' | 'named'>): boolean => p.sameProject || p.named;

export interface CaseJob extends SizesJob {
  sameProject: boolean;
  named: boolean;
  hasOwnCase: boolean;
  /** Whether the work is a new building. */
  building: boolean;
}

/** The first day a record was filed, as its own sources give it. */
const filedIn = (t: Thing): string | null =>
  t.days.find((d) => d.event === 'filed' && !d.year_only)?.day ?? null;

/** How many years after the permit another record was filed, less than 0 before it. */
export function yearsApart(permit: Thing, other: Thing): number | null {
  const [a, b] = [filedIn(permit), filedIn(other)];
  if (a === null || b === null) return null;
  return (Date.parse(b) - Date.parse(a)) / (365.25 * 24 * 60 * 60 * 1000);
}

/** The same in words: days are read badly, so code says it. */
export function filedApart(permit: Thing, other: Thing): string {
  const years = yearsApart(permit, other);
  if (years === null) return 'not known';
  const whole = Math.round(Math.abs(years));
  if (whole === 0) return `less than a year ${years <= 0 ? 'before' : 'after'} the permit`;
  return `about ${whole} year${whole === 1 ? '' : 's'} ${years < 0 ? 'before' : 'after'} the permit`;
}

const QUESTION = 'same_work';

/**
 * One request a pair, of both records whole. That the case names the permit, or that the grouping
 * joined the two, is not shown: the answer is of what the records say of the work, and code reads
 * the tie.
 */
export function caseWanted(
  pairs: CasePair[],
  things: Map<string, ThingClaims>,
  index: Index,
  table: SizesTable
): CaseJob[] {
  return pairs.map(({ thing, case: key, sameProject, named, hasOwnCase }) => {
    const permit = index.things.get(thing)!;
    const planningCase = index.things.get(key)!;
    const about: Subject = things.get(thing)!.subject;
    const job = sizesJob({
      thing: `${thing}+${key}`,
      about,
      with: things.get(key)!.subject,
      from: [permit.firstClaim, planningCase.firstClaim],
      state: {
        permit: recordView(permit),
        planning_case: recordView(planningCase),
        shared_sites: permit.sites.filter((s) => planningCase.sites.includes(s)),
        case_filed: filedApart(permit, planningCase)
      },
      questions: { [QUESTION]: table.questions[QUESTION] },
      table
    });
    const building = permit.kind === 'new-building permit' || permit.kind === 'named building';
    return { ...job, sameProject, named, hasOwnCase, building };
  });
}

function wantedOf(
  dataDir: string,
  table: SizesTable,
  pairs: CasePair[] = casePairs(dataDir)
): CaseJob[] {
  const { things, index } = readRecords(dataDir);
  return caseWanted(pairs, things, index, table);
}

/**
 * By thing, the cases at or above the bar, latest approval first. A case of the project, or one
 * that names the permit, need only not be under `noBar`. A thing with such a case, sized or not,
 * takes none that is on its lot alone, whatever was answered.
 */
export function casesOfWork(dataDir: string, table: SizesTable): Map<string, string[]> {
  const { bar, noBar } = table.bars;
  const pairs = casePairs(dataDir);
  const answers = readSizesAnswers(dataDir, 'case');
  const wanted = wantedOf(dataDir, table, pairs);
  const out = new Map<string, string[]>();
  pairs.forEach((pair, i) => {
    const item = answers.get(wanted[i].hash);
    const chance = item ? answerOf(item, QUESTION).chance : null;
    const takes = isOwn(pair)
      ? chance === null || noBar === null || atOrAbove(chance, noBar)
      : !pair.hasOwnCase && chance !== null && bar !== null && atOrAbove(chance, bar);
    if (!takes) return;
    const list = out.get(pair.thing);
    if (list) list.push(pair.case);
    else out.set(pair.thing, [pair.case]);
  });
  const order = byApproval(dataDir);
  for (const list of out.values()) list.sort(order);
  return out;
}

const SWEPT = sweepBars([]).rows.map((r) => r.bar);
/** Of those let in, the share that must be right; of those put out, the most that may be. */
const RIGHT_LET_IN = 0.95;
const RIGHT_PUT_OUT = 0.05;

/**
 * The share of the cases read right, by weight, to a millionth; null of none. The weights are
 * fractions, and a sum of them may miss 95 of 100 in the last bit.
 */
function rightOf(cases: BarCase[]): number | null {
  const sum = (of: BarCase[]): number => of.reduce((n, c) => n + c.squareFeet, 0);
  if (cases.length === 0) return null;
  const share = sum(cases.filter((c) => c.right === 'yes')) / sum(cases);
  return Math.round(share * 1e6) / 1e6;
}
const row = (bar: number, side: string, cases: BarCase[], right: number | null): string =>
  `${bar} ${side} ${cases.length} right ${right === null ? '-' : right.toFixed(3)}`;

/**
 * The lowest bar at which at least 95 of 100 pairs let in are right. With `leastRight`, there is no
 * bar where fewer readings than that let in are right, and a last row says so.
 */
export function letInBar(
  cases: BarCase[],
  leastRight = 0
): { rows: string[]; chosen: number | null } {
  const swept = SWEPT.map((bar) => {
    const of = cases.filter((c) => atOrAbove(c.chance, bar));
    return { bar, of, right: rightOf(of) };
  });
  const rows = swept.map((s) => row(s.bar, 'lets in', s.of, s.right));
  // A higher bar lets in no more, so where this one rests on too few, each above it does too.
  const lowest = swept.find((s) => s.right !== null && s.right >= RIGHT_LET_IN);
  const count = lowest?.of.filter((c) => c.right === 'yes').length ?? 0;
  if (lowest === undefined || count >= leastRight) return { rows, chosen: lowest?.bar ?? null };
  const why = `no bar: ${lowest.bar} rests on ${count} readings that are right, and must on ${leastRight} or more`;
  return { rows: [...rows, why], chosen: null };
}

/** The highest bar under which at most 5 of 100 pairs are right. */
export function putOutBar(cases: BarCase[]): { rows: string[]; chosen: number | null } {
  const swept = SWEPT.map((bar) => {
    const of = cases.filter((c) => !atOrAbove(c.chance, bar));
    return { bar, of, right: rightOf(of) };
  });
  return {
    rows: swept.map((s) => row(s.bar, 'puts out', s.of, s.right)),
    chosen: swept.findLast((s) => s.right !== null && s.right <= RIGHT_PUT_OUT)?.bar ?? null
  };
}

const idsOf =
  (own: boolean, building: boolean) =>
  (wanted: CaseJob[]): string[] =>
    wanted.filter((w) => isOwn(w) === own && w.building === building).map((w) => w.thing);

export const CASE_OF_WORK: SizesQuestion<CaseJob> = {
  name: 'case',
  table: 'case-of-work',
  wanted: (dataDir, table) => wantedOf(dataDir, table),
  counts: (wanted) => {
    const inProject = wanted.filter((w) => w.sameProject).length;
    const own = wanted.filter(isOwn).length;
    return (
      `in one project ${inProject} named by the case alone ${own - inProject}` +
      ` on a lot only ${wanted.length - own}`
    );
  },
  draws: [
    { name: 'of the project or naming the permit, a building', take: 25, ids: idsOf(true, true) },
    { name: 'of the project or naming the permit, other work', take: 25, ids: idsOf(true, false) },
    { name: 'on a lot only, a building', take: 50, ids: idsOf(false, true) },
    { name: 'on a lot only, other work', take: 50, ids: idsOf(false, false) }
  ],
  // Each bar rests on the pairs it decides: `bar` lets in a case on the lot of a permit with none of
  // its own, `noBar` puts out one of the project or that names the permit. The lists above hold the
  // pairs that neither decides too.
  bars: [
    { name: 'bar', question: QUESTION, over: (w) => !w.hasOwnCase, choose: letInBar },
    { name: 'noBar', question: QUESTION, over: isOwn, choose: putOutBar }
  ]
};
