/** The size of a building that a change of use takes whole. */
import type { WholeJob } from '../history/whole-jobs';
import type { Use } from '../lib/uses';
import { totalOf } from './buildings';
import { yearIn } from './common';
import { filedOn } from './days';
import { floorOf, idsOfColumns, isFloor, runsBefore } from './demolitions';
import { onceEach } from './figures';
import type { Amount, RollRun, Spreads } from './form';
import {
  byUseOf,
  each,
  keyOf,
  only,
  sum,
  usesCome,
  usesLeft,
  type JobSources,
  type Part,
  type Said,
  type Work
} from './job-work';
import type { Why } from './looked';
import type { BuildingInputs } from './planning';
import { amountFrom, SQUARE_FEET } from './range';
import {
  buildingsShown,
  classOf,
  columnsOf,
  figureOf,
  heightFits,
  isAgreed,
  LAST_BEFORE_FLIGHT,
  shapeOf
} from './spreads';

/** What the Assessor's use codes name; the others (COMM, MISC, GOVT) are of no one use. */
const USE_OF_CODE: Partial<Record<string, Use>> = {
  ...{ SRES: 'housing', MRES: 'housing', COMO: 'office', COMR: 'retail' },
  ...{ COMH: 'hotel', IND: 'industrial' }
};
/**
 * Whether the roll shows homes, or floor of a use, that are not among the building's `uses`. It
 * gives many a building of offices alone 1 home, so one says nothing.
 */
const holdsOther = (runs: RollRun[], uses: Use[]): boolean =>
  runs.some(
    (r) =>
      (r.homes > 1 && !uses.includes('housing')) ||
      Object.entries(r.useCodes).some(([code, floor]) => {
        const use = USE_OF_CODE[code];
        return floor > 0 && use !== undefined && !uses.includes(use);
      })
  );

/** Whether a job changes its whole building; where jobs that make one floor differ, no one knows. */
function answerOf(w: Work, { wholeBuilding }: JobSources): Said {
  const said = each(w.keys.map(wholeBuilding)).filter((answer) => answer !== 'unsure');
  return only(said) ?? 'unsure';
}

/** What the roll or the shape gives of the building on a job's lots, before the work. */
function standing(
  w: Work,
  from: JobSources,
  spreads: Spreads,
  buildingsOn: (lot: string) => string[]
): { total: Amount | null; runs: RollRun[]; isShared: boolean } {
  if (each(w.lots.flatMap(buildingsOn)).length > 1 || buildingsShown(from.shapes, w.lots) > 1)
    return { total: null, runs: [], isShared: true };
  const filed = filedOn(w.counted, 'permit-filed');
  const before = filed === null ? [] : runsBefore(from.rolls, w.lots, yearIn(filed));
  // What stands after a work that adds no floor stood before it.
  const runs = before.length > 0 || w.adds ? before : runsBefore(from.rolls, w.lots, Infinity);
  const shape = w.adds
    ? { volume: null, footprint: null }
    : shapeOf(from.shapes, w.lots, LAST_BEFORE_FLIGHT);
  const stories = figureOf(w.counted, 'stories');
  const { footprint } = shape;
  const b: BuildingInputs = {
    thing: w.keys[0],
    summary: w.counted,
    state: 'delivered',
    ...{ class: classOf(w.before), uses: w.before, codeOnly: [], rooms: 'not-said' },
    ...{ lots: w.lots, lotShared: false, part: 0, cases: [], beside: [], roll: floorOf(runs) },
    volume: heightFits(shape, stories) ? shape.volume : null,
    footprint,
    footprintStories: footprint !== null && stories ? footprint * SQUARE_FEET * stories : null,
    drawnVolume: footprint === null ? null : shape.volume,
    ...{ words: [], wordsByUse: [], office: null }
  };
  return { total: totalOf(b, spreads).total, runs, isShared: false };
}

/** What a job's words, or Planning's case that is its alone, state of its building whole. */
function stated(
  w: Work,
  from: JobSources,
  spreads: Spreads,
  othersOf: (planningCase: string) => string[]
): Amount | null {
  const amount = (value: number, source: 'words' | 'planning', ids: string[]): Amount =>
    amountFrom({ value, source, class: w.class, spreads, from: ids });
  const wholes = (side: 'before' | 'after'): Part[] => {
    const own = w.figures.map((f) => ({ ...f, side: f.role.side })).filter((f) => f.side === side);
    return [...byUseOf(onceEach(own, from.relation), []).values()];
  };
  const [stood] = [wholes('before'), w.adds ? [] : wholes('after')].filter((p) => p.length > 0);
  if (stood)
    return amount(
      sum(stood.map((p) => p.squareFeet)),
      'words',
      stood.flatMap((p) => p.from)
    );
  const name = w.keys.flatMap((key) => from.cases.get(key) ?? [])[0];
  if (name === undefined || w.adds || othersOf(name).length > 0) return null;
  const planningCase = from.history.things.get(name)!;
  const columns = Object.entries(columnsOf(planningCase, 'after')).filter(
    ([use, n]) => n > 0 && isFloor(n) && w.after.includes(use as Use)
  );
  const ids = idsOfColumns(
    planningCase,
    'after',
    columns.map(([use]) => use)
  );
  return columns.length === 0 ? null : amount(sum(columns.map(([, n]) => n)), 'planning', ids);
}

/** Whether every use of its building leaves; of one that stays, a part alone may change. */
const changesEvery = (w: Work): boolean =>
  w.changes &&
  usesLeft(w).length > 0 &&
  usesCome(w).length > 0 &&
  !w.before.some((use) => w.after.includes(use));

/**
 * The work that may move the building of each history job, by the job's other works that change it
 * too. The question is asked of the job, by its counted permit, so one answer moves it once: for
 * the work of that permit, or the first where that one does not change every use.
 */
function takersOf(jobs: WholeJob[], works: Work[]): Map<Work, Work> {
  const workOf = new Map(works.flatMap((w) => w.keys.map((key) => [key, w])));
  const takers = new Map<Work, Work>();
  for (const { permits, counted } of jobs) {
    const own = each([counted, ...permits].flatMap((id) => workOf.get(keyOf(id)) ?? []));
    const [taker, ...others] = own.filter(changesEvery);
    for (const w of others) takers.set(w, taker);
  }
  return takers;
}

export interface WholeMoves {
  /** The building of a job that changes every use it is of; null with `why` where there is none. */
  sizeOf(w: Work): { total: Amount | null; isShared: boolean; why: Why };
  /** Whether the job changes its whole building, by the question. */
  said(w: Work): Said;
  /** Whether so much floor is all of the building, where the question finds that a part changes. */
  isTooMuch(w: Work, squareFeet: number): boolean;
}
/**
 * Whether the whole changes is the question's to say, and where it cannot tell the low is 0. The
 * lot's size is not used where the roll shows a use that the job does not change, or where a second
 * job makes the same change there and this one alone is not found to be of the whole.
 */
export function wholeMoves(
  from: JobSources,
  spreads: Spreads,
  works: Work[],
  {
    jobs,
    buildingsOn,
    othersOf
  }: {
    jobs: WholeJob[];
    buildingsOn: (lot: string) => string[];
    /** The other work that a case of the job is of. */
    othersOf: (w: Work) => (planningCase: string) => string[];
  }
): WholeMoves {
  /** The jobs of each lot that make each change. */
  const changesOf = new Map<string, Set<Work>>();
  const changesOn = (w: Work): string[] =>
    w.lots.map((lot) => `${lot} ${usesLeft(w)}>${usesCome(w)}`);
  for (const w of works.filter((g) => g.changes))
    for (const on of changesOn(w)) changesOf.set(on, (changesOf.get(on) ?? new Set()).add(w));

  const takers = takersOf(jobs, works);

  return {
    sizeOf(w) {
      const said = answerOf(w, from);
      const nothing = (why: Why, isShared = false) => ({ total: null, isShared, why });
      if (said === 'no') return nothing('part-alone');
      if (!changesEvery(w)) return nothing('use-stays');
      if (takers.has(w)) return nothing('other-work-moves-it');
      const own = stated(w, from, spreads, othersOf(w));
      const { total, runs, isShared } = own
        ? { total: own, runs: [], isShared: false }
        : standing(w, from, spreads, buildingsOn);
      const rivals = changesOn(w)
        .flatMap((on) => [...(changesOf.get(on) ?? [])])
        .filter((o) => o !== w && takers.get(o) !== w)
        .filter((o) => !(said === 'yes' && answerOf(o, from) !== 'yes'));
      if (!total) return nothing(isShared ? 'lot-shared' : 'no-building-size', isShared);
      if (!own && holdsOther(runs, w.before)) return nothing('other-use-there', isShared);
      if (!own && rivals.length > 0) return nothing('same-change-twice', isShared);
      return { total: said === 'yes' ? total : { ...total, low: 0 }, isShared, why: 'used' };
    },
    said: (w) => answerOf(w, from),
    isTooMuch(w, squareFeet) {
      if (answerOf(w, from) !== 'no') return false;
      const { total } = standing(w, from, spreads, buildingsOn);
      return total !== null && isAgreed(total.squareFeet, squareFeet);
    }
  };
}
