/** Which permits make or change one floor, so that it is counted once and none is lost. */
import { yearOf } from '../lib/store';
import { parseAreaFigure } from '../lib/uses';
import type { Thing } from '../group/things';
import { sweepBars, unsureFromOf } from '../history/bars';
import type { HistoryEvent } from '../history/kinds';
import { atOrAbove } from '../history/new-structure';
import { areaChanged } from '../history/space-jobs';
import type { ThingSummary } from '../history/summary';
import { wholeJobs } from '../history/whole-jobs';
import { readHistory, readRecords, type History } from './inputs';
import { swept } from './known';
import { permitView } from './permit-view';
import {
  answerOf,
  readSizesAnswers,
  sizesJob,
  type SizesJob,
  type SizesQuestion
} from './question';
import type { SizesTable } from './rules';

/** `works` are two alterations, `buildings` two new buildings. */
export type PairKind = 'works' | 'building-and-work' | 'buildings';
/** Two thing keys, the smaller first. */
export interface FloorPair {
  a: string;
  b: string;
  kind: PairKind;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (a: string, b: string): string => (cmp(a, b) < 0 ? `${a}+${b}` : `${b}+${a}`);
const CHANGES = ['addsFloorArea', 'removesFloorArea', 'changesUse', 'homesFromGarage'];

const isBuilding = (s: ThingSummary): boolean => s.thing.values.kind === 'building';
/** Whether it makes or changes floor and was not given up. */
function makesFloor(s: ThingSummary): boolean {
  const { values } = s.thing;
  if (values.state === 'ended') return false;
  const alters = values.kind === 'alteration' || values.kind === 'space-alteration';
  return isBuilding(s) || (alters && CHANGES.some((c) => values[c] === 'yes'));
}

/** Its first day, or year where no day is given. */
function dayOf(s: ThingSummary, event?: HistoryEvent): string | null {
  const days = s.events.flatMap(({ values, when }) =>
    when && (event === undefined || values.event === event)
      ? ['day' in when ? when.day : String(when.year)]
      : []
  );
  return days.sort(cmp)[0] ?? null;
}
/** When it was filed; else its first day, else the year its number begins with. */
function filedOn(s: ThingSummary): string | null {
  const year = yearOf(s.thing.about.id);
  return dayOf(s, 'permit-filed') ?? dayOf(s) ?? (year === 'other' ? null : year);
}

const YEARS_APART = 5;
/** Whether the second was filed within five years of the first, no later; a year can be any day. */
function isNear(first: string, second: string): boolean {
  const from = second.length === 4 ? `${second}-01-01` : second;
  const last = first.length === 4 ? `${first}-12-31` : first;
  return from <= `${Number(last.slice(0, 4)) + YEARS_APART}${last.slice(4)}`;
}

/** Two permits that may make the same floor: of one job, or on one lot and filed within five years. */
export function floorPairs(dataDir: string): FloorPair[] {
  const { things, projects } = readHistory(dataDir);
  const out = new Map<string, FloorPair>();
  const add = (one: string, other: string): void => {
    const [a, b] = [one, other].sort(cmp);
    const buildings = [a, b].filter((key) => isBuilding(things.get(key)!)).length;
    const kind = (['works', 'building-and-work', 'buildings'] as const)[buildings];
    out.set(pairKey(a, b), { a, b, kind });
  };
  for (const { permits } of wholeJobs(projects, things))
    permits.forEach((id, i) => {
      for (const other of permits.slice(i + 1)) add(`permit:${id}`, `permit:${other}`);
    });

  const byLot = new Map<string, { key: string; filed: string }[]>();
  for (const [key, s] of things) {
    const filed = makesFloor(s) ? filedOn(s) : null;
    if (filed === null) continue;
    for (const lot of new Set((s.thing.values.lots ?? '').split(',').filter(Boolean))) {
      const list = byLot.get(lot);
      if (list) list.push({ key, filed });
      else byLot.set(lot, [{ key, filed }]);
    }
  }
  for (const list of byLot.values()) {
    list.sort((x, y) => cmp(x.filed, y.filed));
    list.forEach((x, i) => {
      for (const y of list.slice(i + 1)) if (isNear(x.filed, y.filed)) add(x.key, y.key);
    });
  }
  return [...out.values()].sort((x, y) => cmp(x.a, y.a) || cmp(x.b, y.b));
}

const PLANNING_COLUMNS = 'datasf-planning-floor-area#';
/** The floor after the work, parking left out, of the figures that `gives` lets in. */
function floorAfter(s: ThingSummary | undefined, gives: (from: string[]) => boolean): number {
  let sum = 0;
  for (const f of s?.figures ?? []) {
    const area = parseAreaFigure(f.values.figure);
    if (area?.side === 'after' && area.use !== 'parking' && gives(f.from)) sum += f.figures.value;
  }
  return sum;
}

/**
 * The square feet a permit states, 0 for none: what a work changes; of a building Planning's
 * figure where it is the only building of its project, else what its own words give.
 */
function statedSizes({ things, projects, projectOf }: History): (key: string) => number {
  const caseOf = new Map(projects.map((p) => [p.about.id, p.values.floorAreaCase]));
  const buildings = new Map<string, number>();
  for (const [key, s] of things)
    if (isBuilding(s) && s.thing.values.state !== 'ended') {
      const project = projectOf.get(key) ?? '';
      buildings.set(project, (buildings.get(project) ?? 0) + 1);
    }
  return (key) => {
    const s = things.get(key)!;
    if (!isBuilding(s)) return areaChanged(s);
    const project = projectOf.get(key) ?? '';
    const planned =
      buildings.get(project) === 1
        ? floorAfter(things.get(`case:${caseOf.get(project)}`), (from) =>
            from.some((id) => id.startsWith(PLANNING_COLUMNS))
          )
        : 0;
    return planned || floorAfter(s, () => true);
  };
}

function middleOf(sizes: number[]): number | null {
  const sorted = [...sizes].sort((a, b) => a - b);
  const at = (sorted.length - 1) / 2;
  return sorted.length === 0 ? null : (sorted[Math.floor(at)] + sorted[Math.ceil(at)]) / 2;
}

/**
 * The square feet a wrong answer would lose or count twice: the smaller of the pair's two sizes. A
 * permit that states none takes the middle size of the buildings, or of the works, that state one.
 */
function pairSizes(dataDir: string): (pair: FloorPair) => number {
  const history = readHistory(dataDir);
  const stated = statedSizes(history);
  const sizes: { building: number[]; work: number[] } = { building: [], work: [] };
  const typeOf = (key: string) => (isBuilding(history.things.get(key)!) ? 'building' : 'work');
  for (const [key, s] of history.things) {
    const size = makesFloor(s) ? stated(key) : 0;
    if (size > 0) sizes[typeOf(key)].push(size);
  }
  const middle = { building: middleOf(sizes.building), work: middleOf(sizes.work) };
  return ({ a, b }) => {
    const known = [a, b].map((key) => stated(key) || middle[typeOf(key)]).filter((n) => n !== null);
    return known.length === 0 ? 1 : Math.min(...known);
  };
}

const daysOf = (t: Thing, event: Thing['days'][number]['event']): string[] =>
  t.days
    .filter((d) => d.event === event && !d.year_only)
    .map((d) => d.day)
    .sort(cmp);

/**
 * How long after the earlier permit the later one was filed, and how far the earlier one had come:
 * days are read badly, so code says it.
 */
function laterFiled(earlier: Thing, later: Thing): string {
  const [first] = daysOf(earlier, 'filed');
  const [day] = daysOf(later, 'filed');
  if (first === undefined || day === undefined) return 'not known';
  const years = Math.round((Date.parse(day) - Date.parse(first)) / (365.25 * 24 * 60 * 60 * 1000));
  const apart =
    day === first
      ? 'on the day the earlier permit was filed'
      : `${years === 0 ? 'less than a year' : years === 1 ? 'about 1 year' : `about ${years} years`}` +
        ' after the earlier permit was filed';
  const [issued] = daysOf(earlier, 'issued');
  const completed = daysOf(earlier, 'completed').at(-1);
  if (completed !== undefined && completed <= day) return `${apart}, once it was completed`;
  if (issued === undefined) return apart;
  if (issued > day) return `${apart}, before it was issued`;
  return completed === undefined
    ? `${apart}, once it was issued; its completion is not on record`
    : `${apart}, once it was issued and before it was completed`;
}

export interface FloorJob extends SizesJob {
  kind: PairKind;
  squareFeet: number;
}

const QUESTION = 'same_floor';

/** One request a pair, of both records whole. That the history takes the two for one job is not
 *  shown, nor a Planning case that names both. */
function wantedOf(
  dataDir: string,
  table: SizesTable,
  pairs: FloorPair[] = floorPairs(dataDir)
): FloorJob[] {
  const records = readRecords(dataDir);
  const squareFeet = pairSizes(dataDir);
  return pairs.map((pair) => {
    const [a, b] = [pair.a, pair.b].map((key) => records.index.things.get(key)!);
    const filed = (t: Thing): string => daysOf(t, 'filed')[0] ?? '';
    const [earlier, later] =
      filed(a) !== '' && filed(b) !== '' && filed(b) < filed(a) ? [b, a] : [a, b];
    const job = sizesJob({
      thing: pairKey(pair.a, pair.b),
      about: a.subject,
      with: b.subject,
      from: [a.firstClaim, b.firstClaim],
      state: {
        earlier: permitView(records, earlier.key),
        later: permitView(records, later.key),
        shared_sites: earlier.sites.filter((s) => later.sites.includes(s)),
        later_filed: laterFiled(earlier, later)
      },
      questions: { [QUESTION]: table.questions[QUESTION] },
      table
    });
    return { ...job, kind: pair.kind, squareFeet: squareFeet(pair) };
  });
}

/**
 * Whether two permits, by thing key, make one floor. `unsure` from `unsureFrom` up to the bar, and
 * for a pair of `floorPairs` with no answer or no bar: there the history's own join stands. Two
 * permits that are no pair of it are never one floor.
 */
export function sameFloor(
  dataDir: string,
  table: SizesTable
): (a: string, b: string) => 'yes' | 'no' | 'unsure' {
  const { bar, unsureFrom } = table.bars;
  const { things } = readHistory(dataDir);
  const pairs = floorPairs(dataDir);
  const answers = readSizesAnswers(dataDir, 'floor');
  // With no answer there is nothing to look up, and the evidence is slow to read.
  const wanted = answers.size > 0 ? wantedOf(dataDir, table, pairs) : [];
  const chances = new Map<string, number | null>();
  pairs.forEach(({ a, b }, i) => {
    const item = answers.get(wanted[i]?.hash);
    chances.set(pairKey(a, b), item ? answerOf(item, QUESTION).chance : null);
  });
  return (a, b) => {
    for (const key of [a, b])
      if (!things.has(key)) throw new Error(`sameFloor: ${key} is no thing key of the history`);
    if (a === b) return 'yes';
    const chance = chances.get(pairKey(a, b));
    if (chance === undefined) return 'no';
    if (chance === null || bar === null) return 'unsure';
    if (atOrAbove(chance, bar)) return 'yes';
    return unsureFrom === null || atOrAbove(chance, unsureFrom) ? 'unsure' : 'no';
  };
}

const ofKind =
  (kind: PairKind) =>
  (wanted: FloorJob[]): string[] =>
    wanted.filter((w) => w.kind === kind).map((w) => w.thing);

export const SAME_FLOOR: SizesQuestion<FloorJob> = {
  name: 'floor',
  table: 'same-floor',
  wanted: (dataDir, table) => wantedOf(dataDir, table),
  counts: (wanted) =>
    `works ${ofKind('works')(wanted).length}` +
    ` a building and a work ${ofKind('building-and-work')(wanted).length}` +
    ` buildings ${ofKind('buildings')(wanted).length}`,
  draws: [
    { name: 'works', take: 60, ids: ofKind('works') },
    { name: 'a building and a work', take: 50, ids: ofKind('building-and-work') },
    { name: 'buildings', take: 40, ids: ofKind('buildings') }
  ],
  bars: [
    // Floor lost and floor counted twice are then about equal.
    { name: 'bar', question: QUESTION, choose: swept('nearest') },
    {
      name: 'unsureFrom',
      question: QUESTION,
      choose: (cases) => ({ rows: [], chosen: unsureFromOf(cases, sweepBars(cases).chosen) })
    }
  ],
  weight: (job) => job.squareFeet
};
