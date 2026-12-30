/** Which Planning case is of a permit's own work, so that the case's floor can size it. */
import type { Subject } from '../lib/claim';
import { yearOf } from '../lib/store';
import { parseAreaFigure } from '../lib/uses';
import { recordView } from '../group/state';
import type { Index, Thing } from '../group/things';
import { sweepBars, type BarCase } from '../history/bars';
import type { ThingClaims } from '../history/gather';
import type { HistoryEvent } from '../history/kinds';
import { atOrAbove } from '../history/new-structure';
import type { ThingSummary } from '../history/summary';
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
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const PLANNING_COLUMNS = 'datasf-planning-floor-area#';
const CHANGES = ['addsFloorArea', 'removesFloorArea', 'changesUse', 'homesFromGarage'];

/** Whether Planning's columns give the case any floor but parking. */
const isSized = ({ thing, figures }: ThingSummary): boolean =>
  thing.values.kind === 'planning-case' &&
  figures.some((f) => {
    const area = parseAreaFigure(f.values.figure);
    return (
      (area?.side === 'before' || area?.side === 'after') &&
      area.use !== 'parking' &&
      f.figures.value > 0 &&
      f.from.some((id) => id.startsWith(PLANNING_COLUMNS))
    );
  });

/** Whether the work makes, takes away or moves floor: what a case may size. */
function movesFloor({ thing: { values } }: ThingSummary): boolean {
  if (values.kind === 'building' || values.kind === 'demolition') return true;
  const alters = values.kind === 'alteration' || values.kind === 'space-alteration';
  return alters && CHANGES.some((c) => values[c] === 'yes');
}

const lotsOf = (s: ThingSummary): string[] =>
  (s.thing.values.lots ?? '').split(',').filter(Boolean);

/** A day, or a year where no day is given. */
function dayOf(s: ThingSummary, event?: HistoryEvent): string | null {
  const days = s.events.flatMap(({ values, when }) =>
    when && (event === undefined || values.event === event)
      ? ['day' in when ? when.day : String(when.year)]
      : []
  );
  return days.sort(cmp)[0] ?? null;
}
/** When it was filed; else its first day, else the year its number begins with. */
function filedOn(s: ThingSummary, event: HistoryEvent): string | null {
  const year = yearOf(s.thing.about.id);
  return dayOf(s, event) ?? dayOf(s) ?? (year === 'other' ? null : year);
}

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

/**
 * Every sized case of the thing's project, and each on its lots filed from 10 years before to 2
 * after its permit.
 */
export function casePairs(dataDir: string): CasePair[] {
  const { things, projectOf } = readHistory(dataDir);
  const byProject = new Map<string, string[]>();
  const byLot = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, at: string, key: string): void => {
    const list = to.get(at);
    if (list) list.push(key);
    else to.set(at, [key]);
  };
  const filed = new Map<string, string | null>();
  for (const [key, s] of things) {
    if (!isSized(s)) continue;
    filed.set(key, filedOn(s, 'application-filed'));
    const project = projectOf.get(key);
    if (project !== undefined) add(byProject, project, key);
    for (const lot of lotsOf(s)) add(byLot, lot, key);
  }
  const out: CasePair[] = [];
  for (const [thing, s] of things) {
    if (!movesFloor(s)) continue;
    const own = new Set(byProject.get(projectOf.get(thing) ?? ''));
    const permit = filedOn(s, 'permit-filed');
    const onLot = new Set(lotsOf(s).flatMap((lot) => byLot.get(lot) ?? []));
    for (const key of own) out.push({ thing, case: key, sameProject: true });
    for (const key of onLot) {
      const day = filed.get(key)!;
      if (!own.has(key) && permit && day && inReach(day, permit))
        out.push({ thing, case: key, sameProject: false });
    }
  }
  return out.sort((a, b) => cmp(a.thing, b.thing) || cmp(a.case, b.case));
}

export interface CaseJob extends SizesJob {
  sameProject: boolean;
  /** Whether the work is a new building. */
  building: boolean;
}

/** The first day a record was filed, as its own sources give it. */
const filedIn = (t: Thing): string | null =>
  t.days.find((d) => d.event === 'filed' && !d.year_only)?.day ?? null;

/** How far the case was filed from the permit, in words: days are read badly, so code says it. */
function filedApart(permit: Thing, planningCase: Thing): string {
  const [a, b] = [filedIn(permit), filedIn(planningCase)];
  if (a === null || b === null) return 'not known';
  const years = (Date.parse(b) - Date.parse(a)) / (365.25 * 24 * 60 * 60 * 1000);
  const whole = Math.round(Math.abs(years));
  if (whole === 0) return `less than a year ${years <= 0 ? 'before' : 'after'} the permit`;
  return `about ${whole} year${whole === 1 ? '' : 's'} ${years < 0 ? 'before' : 'after'} the permit`;
}

const QUESTION = 'approved_work';

/**
 * One request a pair, of both records whole. That a source ties the two (Planning names the
 * permit), or that the grouping joined them, is not shown: pairs so tied would pass on that alone,
 * and carry the bar for the pairs that have no tie.
 */
export function caseWanted(
  pairs: CasePair[],
  things: Map<string, ThingClaims>,
  index: Index,
  table: SizesTable
): CaseJob[] {
  return pairs.map(({ thing, case: key, sameProject }) => {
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
    return { ...job, sameProject, building };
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
 * By thing, the cases at or above the bar, latest approval first. In-project cases need only not
 * be under `noBar`.
 */
export function casesOfWork(dataDir: string, table: SizesTable): Map<string, string[]> {
  const { bar, noBar } = table.bars;
  const pairs = casePairs(dataDir);
  const answers = readSizesAnswers(dataDir, 'case');
  // With no answer there is nothing to look up, and the evidence is slow to read.
  const wanted = answers.size > 0 ? wantedOf(dataDir, table, pairs) : [];
  const out = new Map<string, string[]>();
  pairs.forEach((pair, i) => {
    const item = answers.get(wanted[i]?.hash);
    const chance = item ? answerOf(item, QUESTION).chance : null;
    const takes = pair.sameProject
      ? chance === null || noBar === null || atOrAbove(chance, noBar)
      : chance !== null && bar !== null && atOrAbove(chance, bar);
    if (!takes) return;
    const list = out.get(pair.thing);
    if (list) list.push(pair.case);
    else out.set(pair.thing, [pair.case]);
  });
  const { things } = readHistory(dataDir);
  const approved = (key: string): string => dayOf(things.get(key)!, 'entitlement-approved') ?? '';
  for (const list of out.values()) list.sort((a, b) => cmp(approved(b), approved(a)) || cmp(a, b));
  return out;
}

const SWEPT = sweepBars([]).rows.map((r) => r.bar);
/** Of those let in, the share that must be right; of those put out, the most that may be. */
const RIGHT_LET_IN = 0.95;
const RIGHT_PUT_OUT = 0.05;

/** The share of the cases read right, by weight; null of none. */
function rightOf(cases: BarCase[]): number | null {
  const sum = (of: BarCase[]): number => of.reduce((n, c) => n + c.squareFeet, 0);
  return cases.length === 0 ? null : sum(cases.filter((c) => c.right === 'yes')) / sum(cases);
}
const row = (bar: number, side: string, cases: BarCase[], right: number | null): string =>
  `${bar} ${side} ${cases.length} right ${right === null ? '-' : right.toFixed(3)}`;

/** The lowest bar at which at least 95 of 100 pairs let in are right. */
export function letInBar(cases: BarCase[]): { rows: string[]; chosen: number | null } {
  const swept = SWEPT.map((bar) => {
    const of = cases.filter((c) => atOrAbove(c.chance, bar));
    return { bar, of, right: rightOf(of) };
  });
  return {
    rows: swept.map((s) => row(s.bar, 'lets in', s.of, s.right)),
    chosen: swept.find((s) => s.right !== null && s.right >= RIGHT_LET_IN)?.bar ?? null
  };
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
  (sameProject: boolean, building: boolean) =>
  (wanted: CaseJob[]): string[] =>
    wanted
      .filter((w) => w.sameProject === sameProject && w.building === building)
      .map((w) => w.thing);

export const CASE_OF_WORK: SizesQuestion<CaseJob> = {
  name: 'case',
  table: 'case-of-work',
  wanted: (dataDir, table) => wantedOf(dataDir, table),
  counts: (wanted) => {
    const inProject = wanted.filter((w) => w.sameProject).length;
    return `in one project ${inProject} on a lot only ${wanted.length - inProject}`;
  },
  draws: [
    { name: 'in one project, a building', take: 25, ids: idsOf(true, true) },
    { name: 'in one project, other work', take: 25, ids: idsOf(true, false) },
    { name: 'on a lot only, a building', take: 50, ids: idsOf(false, true) },
    { name: 'on a lot only, other work', take: 50, ids: idsOf(false, false) }
  ],
  // Each bar rests on the pairs it decides: `bar` lets in a case on the lot, `noBar` puts out one
  // of the project.
  bars: [
    { name: 'bar', question: QUESTION, over: (w) => !w.sameProject, choose: letInBar },
    { name: 'noBar', question: QUESTION, over: (w) => w.sameProject, choose: putOutBar }
  ]
};
