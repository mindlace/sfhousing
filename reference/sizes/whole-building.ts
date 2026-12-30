/** Whether a change of use takes the whole building, or a part of it. */
import { resolve } from 'node:path';
import type { Thing } from '../group/things';
import { atOrAbove } from '../history/new-structure';
import type { ThingSummary } from '../history/summary';
import { wholeJobs, type WholeJob } from '../history/whole-jobs';
import { parseAreaFigure } from '../lib/uses';
import { casesOfWork, filedApart, letInBar, lotsOf, putOutBar } from './case-of-work';
import { dayOf, filedOn } from './days';
import { readRolls, rollAt } from './extract';
import type { RollRun } from './form';
import { readHistory, readRecords } from './inputs';
import { permitView } from './permit-view';
import {
  answerOf,
  readSizesAnswers,
  sizesJob,
  type SizesJob,
  type SizesQuestion
} from './question';
import { readSizesTable, type SizesTable } from './rules';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const keyOf = (id: string): string => `permit:${id}`;
const yearIn = (day: string): number => Number(day.slice(0, 4));

/** What the Assessor's use codes are of, in words. */
const CODES: Record<string, string> = {
  SRES: 'houses and condominiums',
  MRES: 'buildings of several homes',
  COMO: 'offices',
  COMR: 'shops and restaurants',
  COMH: 'hotels',
  COMM: 'commerce of other kinds',
  IND: 'industry and storage',
  GOVT: 'government',
  MISC: 'other uses'
};

/** What one year's roll lists on a job's lots. */
interface RollView {
  year: number;
  when: 'before the work' | 'after the permit was filed';
  square_feet: number;
  by_use: Record<string, number>;
  /** Left out, as the year built is, where the roll has none. */
  stories?: number;
  homes: number;
  built?: number;
}

/**
 * The last roll up to the year of the filing that lists floor on the lots, else the first after it;
 * null where no roll lists any. A year whose floor is blank is passed over.
 */
function rollBy(rolls: Map<string, RollRun[]>, lots: string[], filed: number): RollView | null {
  const runs = lots.map((lot) => rolls.get(lot) ?? []);
  const shown = (year: number): RollRun[] => runs.flatMap((of) => rollAt(of, year) ?? []);
  const hasFloor = (year: number): boolean => shown(year).some((r) => r.floor > 0);
  const first = Math.min(...runs.flat().map((r) => r.first));
  const last = Math.max(...runs.flat().map((r) => r.last));
  const years = Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
  const before = years.findLast((year) => year <= filed && hasFloor(year));
  const year = before ?? years.find((y) => y > filed && hasFloor(y));
  if (year === undefined) return null;
  const listed = shown(year);
  const byUse: Record<string, number> = {};
  for (const [code, floor] of listed.flatMap((r) => Object.entries(r.useCodes))) {
    const use = CODES[code] ?? 'use not given';
    if (floor > 0) byUse[use] = (byUse[use] ?? 0) + floor;
  }
  const [stories, built] = [
    Math.max(...listed.map((r) => r.stories)),
    Math.max(...listed.map((r) => r.built))
  ];
  return {
    year,
    when: before === undefined ? 'after the permit was filed' : 'before the work',
    square_feet: sum(listed.map((r) => r.floor)),
    by_use: byUse,
    ...(stories > 0 ? { stories } : {}),
    homes: sum(listed.map((r) => r.homes)),
    ...(built > 0 ? { built } : {})
  };
}

/** The rules of the repository that `dataDir` is in. */
const rulesBeside = (dataDir: string, name: Parameters<typeof readSizesTable>[1]): SizesTable =>
  readSizesTable(resolve(dataDir, '../..'), name);

const changesUse = (s: ThingSummary): boolean => s.thing.values.changesUse === 'yes';

/** The uses the history reads before and after a work; a side it does not know is left out. */
function changeOf({ thing: { values } }: ThingSummary): { from?: string[]; to?: string[] } {
  const [from, to] = [values.usesBefore, values.usesAfter].map((uses) =>
    (uses ?? '').split(',').filter(Boolean)
  );
  return { ...(from.length > 0 ? { from } : {}), ...(to.length > 0 ? { to } : {}) };
}

const FLOOR_SOURCE = 'datasf-planning-floor-area';
type Sides = [before: number | null, after: number | null];

/** Planning's columns of a case by use, parking among them; not a use with no floor on either side. */
function floorOf({ figures }: Thing): Record<string, Sides> {
  const byUse: Record<string, Sides> = {};
  for (const { source, amounts } of figures) {
    if (source !== FLOOR_SOURCE) continue;
    for (const [name, squareFeet] of Object.entries(amounts)) {
      const area = parseAreaFigure(name);
      if (area?.side !== 'before' && area?.side !== 'after') continue;
      (byUse[area.use] ??= [null, null])[area.side === 'before' ? 0 : 1] = squareFeet;
    }
  }
  return Object.fromEntries(
    Object.entries(byUse)
      .filter(([, sides]) => sides.some((n) => n !== null && n > 0))
      .sort(([a], [b]) => cmp(a, b))
  );
}

/** A Planning case as it is shown beside a job; a day that is not known is left out. */
function caseView(record: Thing, s: ThingSummary, others: number) {
  const [filed, decided] = [dayOf(s, 'application-filed'), dayOf(s, 'entitlement-approved')];
  return {
    id: record.subject.id,
    descriptions: record.descriptions.map((d) => d.text),
    ...(filed ? { filed } : {}),
    ...(decided ? { decided } : {}),
    floor: floorOf(record),
    ...(others > 0 ? { other_cases: others } : {})
  };
}

const YEARS_APART = 3;
/** The square feet on the roll over which a building is large: half of the hand-read set is of these. */
const LARGE = 10_000;

export interface WholeBuildingJob extends SizesJob {
  /** The ids of the job's permits. */
  permits: string[];
  /** The floor the roll lists on its lots; null with no roll. */
  squareFeet: number | null;
}

/**
 * One request a job that changes a use, named by its counted permit. A garage or storage made into
 * homes is no change of use of the history's, and a job of nothing else is not asked of.
 */
function wantedOf(dataDir: string, table: SizesTable): WholeBuildingJob[] {
  const { things, projects } = readHistory(dataDir);
  const records = readRecords(dataDir);
  const rolls = readRolls(dataDir);
  const cases = casesOfWork(dataDir, rulesBeside(dataDir, 'case-of-work'));
  const membersOf = ({ permits }: WholeJob): ThingSummary[] =>
    permits.map((id) => things.get(keyOf(id))!);
  const jobs = wholeJobs(projects, things)
    .filter((job) => membersOf(job).some(changesUse))
    .map((job) => {
      const counted = things.get(keyOf(job.counted))!;
      const members = membersOf(job);
      return {
        ...{ job, counted },
        // A revision may list as the use before what the first permit makes: the changing one tells.
        teller: changesUse(counted) ? counted : members.find(changesUse)!,
        lots: [...new Set(members.flatMap(lotsOf))],
        filed: Math.min(...members.map((s) => yearIn(filedOn(s, 'permit-filed') ?? '9999')))
      };
    });
  const byLot = new Map<string, typeof jobs>();
  for (const j of jobs) for (const lot of j.lots) byLot.set(lot, [...(byLot.get(lot) ?? []), j]);

  return jobs
    .map(({ job, teller, lots, filed }) => {
      const own = records.index.things.get(keyOf(job.counted))!;
      const beside = [...new Set(lots.flatMap((lot) => byLot.get(lot)!))]
        .filter((o) => o.job !== job && Math.abs(o.filed - filed) <= YEARS_APART)
        .sort((a, b) => a.filed - b.filed || cmp(a.job.counted, b.job.counted));
      const roll = rollBy(rolls, lots, filed);
      const ids = [job.counted, ...job.permits.filter((id) => id !== job.counted)];
      const [ownCase, ...others] = new Set(ids.flatMap((id) => cases.get(keyOf(id)) ?? []));
      const request = sizesJob({
        thing: own.key,
        about: own.subject,
        from: job.permits.map((id) => records.index.things.get(keyOf(id))!.firstClaim),
        state: {
          permits: job.permits.map((id) => permitView(records, keyOf(id))),
          change: changeOf(teller),
          ...(roll ? { roll } : {}),
          ...(ownCase === undefined
            ? {}
            : {
                planning_case: caseView(
                  records.index.things.get(ownCase)!,
                  things.get(ownCase)!,
                  others.length
                )
              }),
          other_changes: beside.map((o) => ({
            permits: o.job.permits,
            filed: filedApart(own, records.index.things.get(keyOf(o.job.counted))!),
            descriptions: [
              ...new Set(
                o.job.permits.flatMap((id) =>
                  records.index.things.get(keyOf(id))!.descriptions.map((d) => d.text)
                )
              )
            ],
            change: changeOf(o.teller)
          }))
        },
        questions: { [QUESTION]: table.questions[QUESTION] },
        table
      });
      return { ...request, permits: job.permits, squareFeet: roll?.square_feet ?? null };
    })
    .sort((a, b) => cmp(a.thing, b.thing));
}

const QUESTION = 'whole_building';

/**
 * By the thing key of any permit of a job: whether the job changes the use of its whole building.
 * `unsure` between the two bars, with no answer or no bar, and for a permit that nothing is asked
 * of. The rules are those beside the data, when none are given.
 */
export function wholeBuilding(
  dataDir: string,
  table?: SizesTable
): (job: string) => 'yes' | 'no' | 'unsure' {
  const answers = readSizesAnswers(dataDir, 'whole');
  // With no answer there is nothing to look up, and the evidence is slow to read.
  if (answers.size === 0) return () => 'unsure';
  const rules = table ?? rulesBeside(dataDir, 'whole-building');
  const { whole, part } = rules.bars;
  // Where a few clean cases put the bar of the whole under that of a part, both must pass.
  const yes = whole === null ? null : Math.max(whole, part ?? whole);
  const no = part === null ? null : Math.min(part, whole ?? part);
  const chances = new Map<string, number>();
  for (const { hash, permits } of wantedOf(dataDir, rules)) {
    const item = answers.get(hash);
    if (item) for (const id of permits) chances.set(keyOf(id), answerOf(item, QUESTION).chance);
  }
  return (job) => {
    const chance = chances.get(job);
    if (chance === undefined) return 'unsure';
    if (yes !== null && atOrAbove(chance, yes)) return 'yes';
    return no !== null && !atOrAbove(chance, no) ? 'no' : 'unsure';
  };
}

const isLarge = ({ squareFeet }: WholeBuildingJob): boolean => (squareFeet ?? 0) > LARGE;
const idsOf =
  (large: boolean) =>
  (wanted: WholeBuildingJob[]): string[] =>
    wanted.filter((w) => isLarge(w) === large).map((w) => w.thing);

export const WHOLE_BUILDING: SizesQuestion<WholeBuildingJob> = {
  name: 'whole',
  table: 'whole-building',
  wanted: wantedOf,
  counts: (wanted) => {
    const none = wanted.filter((w) => w.squareFeet === null).length;
    const large = wanted.filter(isLarge).length;
    return (
      `over 10,000 square feet on the roll ${large} up to that ${wanted.length - large - none}` +
      ` with no roll ${none}`
    );
  },
  draws: [
    { name: 'over 10,000 square feet on the roll', take: 40, ids: idsOf(true) },
    { name: 'up to that, or on no roll', take: 40, ids: idsOf(false) }
  ],
  // `whole` lets a job in as one of the whole building, `part` puts one out as of a part.
  bars: [
    { name: 'whole', question: QUESTION, choose: letInBar },
    { name: 'part', question: QUESTION, choose: putOutBar }
  ]
};
