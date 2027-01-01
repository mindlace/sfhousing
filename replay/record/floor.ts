/**
 * The floor of the record: the committed sizes (reference/sizes/) joined to the history, which has
 * the days, the homes and what is sure of each permit.
 */

import { join } from 'node:path';
import type { SpaceQuestion } from '../../reference/history/space';
import { SPACE_VALUE } from '../../reference/history/space-values';
import {
  projectsDir,
  readProjectsManifest,
  readThingsManifest,
  thingsDir
} from '../../reference/history/store';
import { allClaims, readEvidenceManifest } from '../../reference/lib/evidence';
import { keyOf } from '../../reference/lib/key';
import { dataDir, readBuckets, readJson } from '../../reference/lib/store';
import { FLOOR_USES, parseAreaFigure, type FloorUse } from '../../reference/lib/uses';
import type { JobSize, LotShape, Spreads, ThingSize } from '../../reference/sizes/form';
import { amountFrom } from '../../reference/sizes/range';
import { readSizes, type CommittedSizes } from '../../reference/sizes/read';
import { isEarlier, lastDayOf, WINDOW, yearOf } from '../lib/days';
import { refuseDuringRun } from '../lib/during-run';
import type {
  DatedEvent,
  EventName,
  FloorByUse,
  FloorIn,
  FloorJob,
  FloorMove,
  UnsureWork,
  When
} from '../lib/form';
import { cmp } from '../lib/order';
import { garageEstimate, homesEstimate } from './estimates';
import { keyOfItem, takeEvent, whenOf } from './read';

export interface RecordFloor {
  /** By the thing's id: buildings, demolitions and the plans of Planning cases. */
  byThing: Map<string, FloorIn>;
  jobs: FloorJob[];
  unsure: UnsureWork[];
  spreads: Spreads;
  key: string;
}

/** A dated figure of the floor of one use: after a Planning case's work, or of a permit's. */
export interface PlanFigure {
  id: string;
  use: FloorUse;
  value: number;
  when: When | null;
}
/** What one permit of some work tells by itself. */
export interface PermitTold {
  id: string;
  /** The day it was filed, or the first the history has of it. */
  filed: When | null;
  lots: string[];
  /** The uses after the work, and before it. */
  uses: FloorUse[];
  before: FloorUse[];
  /** What it is judged to do. */
  does: UnsureWork['what'][];
  /** What its words state of the floor added, and of that made into another use, parking apart. */
  added: PlanFigure[];
  converted: PlanFigure[];
}
/**
 * A job as its permits tell it one by one, or a permit judged to do such work that was given up:
 * the record counts no job for those, whatever they would have built.
 */
export interface WorkTold {
  id: string;
  project: string | null;
  events: DatedEvent[];
  permits: PermitTold[];
}
/** The floor of the record with the day of each figure, to tell what was known by a day. */
export interface DatedFloor {
  /** Every figure of each Planning case, not the latest alone. */
  plans: Map<string, PlanFigure[]>;
  works: WorkTold[];
  /** What stood on each lot in 2023. */
  shapes: Map<string, LotShape>;
  spreads: Spreads;
}

/** The key of what the floor is read from: the sizes, the history's things and the evidence. */
export function floorKey(repoRoot: string): string {
  const data = dataDir(repoRoot);
  return keyOf({
    sizes: readJson<{ key: string }>(join(data, 'sizes', 'manifest.json'))?.key ?? null,
    things: readThingsManifest(data).key,
    evidence: readEvidenceManifest(data).key
  });
}

/** What a permit is judged to do, as `chance` and `unsure` name it, and the history's question. */
const JUDGED: { what: UnsureWork['what']; question: SpaceQuestion }[] = [
  { what: 'adds', question: 'adds_floor_area' },
  { what: 'changes', question: 'changes_use' },
  { what: 'fromParking', question: 'homes_from_garage' }
];

/** A thing of the history that has a size, is in a job, or is judged. */
interface Held {
  kind: string;
  state: string;
  lots: string[];
  values: Record<string, string>;
  /** The first of each name. */
  events: Map<EventName, DatedEvent>;
  /** The latest of each: homes of a building, and those that an alteration adds. */
  homes: Dated | null;
  netHomes: Dated | null;
  added: PlanFigure[];
  converted: PlanFigure[];
}
interface Dated {
  value: number;
  when: When | null;
}

interface HistoryRead {
  things: Map<string, Held>;
  plans: DatedFloor['plans'];
  /** The day of each figure that a size of a thing rests on; null when it has none. */
  figureDays: Map<string, When | null>;
}
/** A permit left out as unsure that was finished, with its chances by question. */
interface LeftOut {
  finished: When;
  chances: Record<string, number>;
}

/** The source of every permit that `unsure` holds, and of the day each was finished. */
const PERMITS = 'datasf-permits-use';

const isLater = (a: { when: When | null }, b: { when: When | null } | null | undefined): boolean =>
  !b || (a.when ?? '') > (b.when ?? '');

/** One pass over each folder of the history's things. */
function readHistory(data: string, sizes: CommittedSizes): HistoryRead {
  const { files } = readThingsManifest(data);
  const items = (folder: 'things' | 'events' | 'figures') =>
    readBuckets(join(thingsDir(data), folder), files[folder]);

  const things = new Map<string, Held>();
  const plans: HistoryRead['plans'] = new Map();
  for (const item of items('things')) {
    const { kind, state, lots } = item.values;
    if (kind === 'planning-case') {
      plans.set(keyOfItem(item), []);
      continue;
    }
    things.set(keyOfItem(item), {
      ...{ kind, state, values: item.values, events: new Map(), homes: null, netHomes: null },
      ...{ added: [], converted: [] },
      lots: lots.split(/[\s,]+/).filter((lot) => lot !== '')
    });
  }

  for (const item of items('events')) {
    const thing = things.get(keyOfItem(item));
    if (thing) takeEvent(thing.events, item);
  }

  const restsOn = new Set([...sizes.things.values()].flatMap(amountsOf).flatMap((a) => a.from));
  const figureDays = new Map<string, When | null>();
  for (const item of items('figures')) {
    const figure = { value: item.figures.value, when: item.when ? whenOf(item.when) : null };
    if (restsOn.has(item.id)) figureDays.set(item.id, figure.when);
    const area = parseAreaFigure(item.values.figure);
    const ofUse = area && area.use !== 'parking' && { id: item.id, use: area.use, ...figure };
    if (ofUse && area.side === 'after') plans.get(keyOfItem(item))?.push(ofUse);
    const thing = things.get(keyOfItem(item));
    if (!thing) continue;
    if (ofUse && (area.side === 'added' || area.side === 'converted')) thing[area.side].push(ofUse);
    if (item.values.figure === 'homesPermitted' && isLater(figure, thing.homes))
      thing.homes = figure;
    if (item.values.figure === 'netHomesHousingProduction' && isLater(figure, thing.netHomes))
      thing.netHomes = figure;
  }
  return { things, plans, figureDays };
}

/**
 * The permits left out as unsure that were finished. The history gives them no events: their days
 * are in the evidence alone.
 */
function readLeftOut(data: string): LeftOut[] {
  const rows = readBuckets(join(thingsDir(data), 'unsure'), readThingsManifest(data).files.unsure);
  const unsure = new Map([...rows].map((item) => [keyOfItem(item), item.figures]));
  const finished = new Map<string, When>();
  for (const claim of allClaims(data, { sources: [PERMITS] })) {
    const id = keyOfItem(claim);
    if (claim.event !== 'completed' || !claim.when || claim.implausible || !unsure.has(id))
      continue;
    const when = whenOf(claim.when);
    const before = finished.get(id);
    if (before === undefined || isEarlier(when, before)) finished.set(id, when);
  }
  return [...finished].map(([id, when]) => ({ finished: when, chances: unsure.get(id)! }));
}

const amountsOf = ({ total, byUse }: ThingSize) => [
  ...(total ? [total] : []),
  ...Object.values(byUse)
];

/** The latest of the days; null when there is none, or one is not known. */
function latestOf(days: (When | null | undefined)[]): When | null {
  let latest: When | null = null;
  for (const day of days) {
    if (!day) return null;
    if (latest === null || lastDayOf(day) > lastDayOf(latest)) latest = day;
  }
  return latest;
}

const usesIn = (listed: string | undefined): string[] => (listed ?? '').split(',').filter(Boolean);
/** The uses listed and those with a size, in the order of the list of uses. */
const usesOf = (listed: string[], byUse: FloorByUse): FloorUse[] =>
  FLOOR_USES.filter((use) => listed.includes(use) || byUse[use] !== undefined);

/** The floor of each building after its work, and of each demolished one before it. */
function floorOfThings(
  sizes: CommittedSizes,
  { things, figureDays }: HistoryRead
): [string, FloorIn][] {
  const rows = [...sizes.things.values()].map((row) => ({ row, thing: things.get(row.thing)! }));
  const isAuthorised = ({ events }: Held): boolean => {
    const year = yearOf(events.get('authorised')?.when ?? '0');
    return year >= yearOf(WINDOW.from) && year <= yearOf(WINDOW.until);
  };
  // Those of the years replayed. Single homes of the years before are a fifth smaller, and one of
  // them with no size gets the middle of these all the same, which reads high.
  const estimate = homesEstimate(
    rows.flatMap(({ row, thing }) => {
      const homes = thing.homes?.value ?? 0;
      const housing = row.byUse.housing?.squareFeet;
      return thing.kind === 'building' && homes > 0 && housing && isAuthorised(thing)
        ? [{ homes, housing }]
        : [];
    })
  );
  return rows.map(({ row, thing }) => {
    const { usesBefore, usesAfter } = thing.values;
    const listed = usesIn(row.side === 'after' ? usesAfter : usesBefore);
    const homes = thing.kind === 'building' ? (thing.homes?.value ?? 0) : 0;
    if (row.total === null && row.sameAs === undefined && homes > 0) {
      const byUse = { housing: estimate(homes) };
      const isHomesAlone = listed.length === 1 && listed[0] === 'housing';
      const total = isHomesAlone ? byUse.housing : null;
      return [row.thing, { uses: usesOf(listed, byUse), total, byUse, known: null }];
    }
    const { total, byUse, sameAs } = row;
    const known = latestOf(
      amountsOf(row).flatMap(({ from }) => from.map((id) => figureDays.get(id)))
    );
    // No floor is of no use, whatever is listed: a garage's code is the warehouse's too.
    const usesOfNone: FloorUse[] = homes > 0 ? ['housing'] : [];
    const uses = total?.squareFeet === 0 ? usesOfNone : usesOf(listed, byUse);
    return [row.thing, { uses, total, byUse, known, ...(sameAs !== undefined && { sameAs }) }];
  });
}

/**
 * The floor that a plan's figures state, the latest of each use; a use stated as 0 is not in it.
 * Null when there is no figure.
 */
export function floorOfPlan(stated: PlanFigure[], spreads: Spreads): FloorIn | null {
  if (stated.length === 0) return null;
  const latest = new Map<FloorUse, PlanFigure>();
  for (const figure of stated)
    if (isLater(figure, latest.get(figure.use))) latest.set(figure.use, figure);
  const figures = [...latest.values()];
  const held = figures.filter((figure) => figure.value > 0);
  const isHomesAlone = held.length === 1 && held[0].use === 'housing';
  const sizeOf = (value: number, from: string[]) =>
    amountFrom({
      ...{ value, from, spreads, source: 'planning' },
      class: isHomesAlone ? 'homes-only' : 'other'
    });
  const byUse: FloorByUse = Object.fromEntries(
    held.map(({ use, value, id }) => [use, sizeOf(value, [id])])
  );
  const total = sizeOf(
    figures.reduce((sum, figure) => sum + figure.value, 0),
    figures.map((figure) => figure.id)
  );
  const known = latestOf(figures.map((figure) => figure.when));
  return { uses: usesOf([], byUse), total, byUse, known };
}

const saysYes = ({ values }: Held, question: SpaceQuestion): boolean =>
  values[SPACE_VALUE[question]] === 'yes';
const chanceOf = ({ values }: Held, question: SpaceQuestion): number =>
  Number(values[`${SPACE_VALUE[question]}Chance`]);

const finishOf = ({ events }: Held): DatedEvent | null =>
  events.get('certificate') ?? events.get('completed') ?? null;
const endingOf = ({ events }: Held): DatedEvent[] =>
  first([events.get('withdrawn'), events.get('ended')]);

const byDay = (events: (DatedEvent | null | undefined)[]): DatedEvent[] =>
  events
    .filter((e) => e !== null && e !== undefined)
    .sort((a, b) => (isEarlier(a.when, b.when) ? -1 : isEarlier(b.when, a.when) ? 1 : 0));
const first = (events: (DatedEvent | null | undefined)[]): DatedEvent[] =>
  byDay(events).slice(0, 1);
const last = (events: (DatedEvent | null | undefined)[]): DatedEvent[] => byDay(events).slice(-1);

/**
 * The days of a job from all its permits. It is finished with the last of them that is, and has
 * ended only when each of them has, by its state: a permit may lapse and be finished all the same.
 */
function eventsOf({ state }: { state: string }, permits: Held[]): DatedEvent[] {
  const firstOf = (name: EventName) => first(permits.map(({ events }) => events.get(name)));
  return [
    ...firstOf('permit-filed'),
    ...firstOf('issued'),
    ...firstOf('authorised'),
    ...(state === 'delivered' ? last(permits.map(finishOf)) : []),
    ...(permits.every((p) => p.state === 'ended') ? last(permits.flatMap(endingOf)) : [])
  ].sort((a, b) => cmp(a.when, b.when));
}

/** The project of a job, of those its permits are in. */
const projectOf = ({ projects }: JobSize): string | null => [...projects].sort(cmp)[0] ?? null;
const isCounted = (row: JobSize): boolean => row.notCounted === undefined;

const isGarage = ({ from, to }: { from: string; to: string }): boolean =>
  from === 'parking' && to === 'housing';

/** Every job once that adds floor or changes its use, but those whose floor is counted elsewhere. */
function jobsOf(sizes: CommittedSizes, { things }: HistoryRead): FloorJob[] {
  const counted = sizes.jobs
    .filter(isCounted)
    .map((row) => ({ row, permits: row.permits.map((id) => things.get(`permit:${id}`)!) }));
  /** The most of any permit: several may tell of the same homes. */
  const homesMade = (permits: Held[]): number =>
    Math.max(0, ...permits.map((p) => p.netHomes?.value ?? 0));
  const estimate = garageEstimate(
    counted
      .filter(({ row }) => row.state === 'delivered')
      .flatMap(({ row, permits }) =>
        row.moved.flatMap((move) =>
          isGarage(move) && move.amount
            ? [{ homes: homesMade(permits), squareFeet: move.amount.squareFeet }]
            : []
        )
      )
  );
  return counted.map(({ row, permits }) => {
    const moved = row.moved
      .filter(({ from, to }) => from !== to)
      .map((move): FloorMove => {
        const size = move.amount ?? (isGarage(move) ? estimate(homesMade(permits)) : null);
        return { from: move.from, to: move.to, size };
      });
    const chance: NonNullable<FloorJob['chance']> = {};
    for (const { what, question } of JUDGED) {
      const sure = permits.filter((p) => saysYes(p, question));
      if (sure.length > 0) chance[what] = Math.max(...sure.map((p) => chanceOf(p, question)));
    }
    const isToldAsMoved = row.flags.includes('told-as-moved');
    if (isToldAsMoved) delete chance.adds;
    return {
      id: `permit:${row.id}`,
      project: projectOf(row),
      lots: [...new Set(permits.flatMap((p) => p.lots))].sort(cmp),
      events: eventsOf(row, permits),
      adds: !isToldAsMoved && (chance.adds !== undefined || Object.keys(row.added).length > 0),
      // Its permits may say so of floor that no move tells, and the sizes may move what they do not.
      changes: chance.changes !== undefined || moved.some((move) => !isGarage(move)),
      uses: usesOf(
        permits.flatMap((p) => usesIn(p.values.usesAfter)),
        {}
      ),
      added: row.added,
      moved,
      ...(Object.keys(chance).length > 0 && { chance })
    };
  });
}

/** Whether a line counts the job for each of the questions. */
const isCountedFor: Record<UnsureWork['what'], (job: FloorJob) => boolean> = {
  adds: (job) => job.adds,
  changes: (job) => job.changes,
  fromParking: (job) => job.moved.some(isGarage)
};

/**
 * What nobody could judge and was finished, in the year it was: once a job and a question, with the
 * highest chance, and once for a permit in no job. A job is left out where it is counted for that
 * question, where one of its permits says yes, and where its floor is counted elsewhere.
 */
function unsureOf(
  sizes: CommittedSizes,
  jobs: FloorJob[],
  { things }: HistoryRead,
  leftOut: LeftOut[]
): UnsureWork[] {
  const jobById = new Map(jobs.map((job) => [job.id, job]));
  const permitsOf = (row: JobSize): Held[] => row.permits.map((id) => things.get(`permit:${id}`)!);
  const inJobs = new Set(sizes.jobs.flatMap(permitsOf));
  const works: { job?: FloorJob; permits: Held[] }[] = [
    ...sizes.jobs.flatMap((row) => {
      const job = jobById.get(`permit:${row.id}`);
      return job ? [{ job, permits: permitsOf(row) }] : [];
    }),
    ...[...things.values()].filter((t) => !inJobs.has(t)).map((t) => ({ permits: [t] }))
  ];
  return JUDGED.flatMap(({ what, question }) => {
    const held = works.flatMap(({ job, permits }): UnsureWork[] => {
      const unsure = permits.filter(
        (p) => p.values[SPACE_VALUE[question]] === 'unsure' && finishOf(p) !== null
      );
      const isListed =
        (job && isCountedFor[what](job)) || permits.some((p) => saysYes(p, question));
      if (unsure.length === 0 || isListed) return [];
      const [{ when }] = last(permits.map(finishOf));
      const chance = Math.max(...unsure.map((p) => chanceOf(p, question)));
      return [{ what, year: yearOf(when), chance }];
    });
    const others = leftOut.flatMap(({ finished, chances }): UnsureWork[] =>
      chances[question] === undefined
        ? []
        : [{ what, year: yearOf(finished), chance: chances[question] }]
    );
    return [...held, ...others];
  });
}

export function recordFloor(repoRoot: string): RecordFloor {
  refuseDuringRun("the record's floor");
  const data = dataDir(repoRoot);
  const sizes = readSizes(data);
  const history = readHistory(data, sizes);
  const jobs = jobsOf(sizes, history);
  const plans = [...history.plans].flatMap(([id, figures]): [string, FloorIn][] => {
    const floor = floorOfPlan(figures, sizes.spreads);
    return floor ? [[id, floor]] : [];
  });
  return {
    byThing: new Map([...floorOfThings(sizes, history), ...plans]),
    jobs,
    unsure: unsureOf(sizes, jobs, history, readLeftOut(data)),
    spreads: sizes.spreads,
    key: floorKey(repoRoot)
  };
}

/** The days behind the record's floor, for the start: what is known of it depends on them. */
export function datedFloor(repoRoot: string): DatedFloor {
  refuseDuringRun("the days of the record's floor");
  const data = dataDir(repoRoot);
  const sizes = readSizes(data);
  const { things, plans } = readHistory(data, sizes);
  const usesListed = (listed: string | undefined) => usesOf(usesIn(listed), {});
  const toldBy = (id: string): PermitTold => {
    const permit = things.get(id)!;
    const filed = permit.events.get('permit-filed') ?? first([...permit.events.values()])[0];
    const { lots, values, added, converted } = permit;
    return {
      ...{ id, lots, added, converted },
      filed: filed?.when ?? null,
      uses: usesListed(values.usesAfter),
      before: usesListed(values.usesBefore),
      does: JUDGED.filter(({ question }) => saysYes(permit, question)).map(({ what }) => what)
    };
  };
  const workOf = (row: { state: string }, ids: string[], project: string | null): WorkTold => ({
    ...{ id: ids[0], project },
    events: eventsOf(
      row,
      ids.map((id) => things.get(id)!)
    ),
    permits: ids.map(toldBy)
  });

  const inJobs = new Set(sizes.jobs.flatMap((row) => row.permits.map((id) => `permit:${id}`)));
  const givenUp = new Map<string, string | null>();
  for (const [id, thing] of things) {
    const isSuchWork = JUDGED.some(({ question }) => saysYes(thing, question));
    if (thing.state === 'ended' && !inJobs.has(id) && isSuchWork) givenUp.set(id, null);
  }
  const members = readProjectsManifest(data).files.members;
  for (const item of readBuckets(join(projectsDir(data), 'members'), members)) {
    if (givenUp.has(keyOfItem(item))) givenUp.set(keyOfItem(item), item.link!.id);
  }
  return {
    plans,
    works: [
      ...sizes.jobs.filter(isCounted).map((row) => ({
        ...workOf(
          row,
          row.permits.map((id) => `permit:${id}`),
          projectOf(row)
        ),
        id: `permit:${row.id}`
      })),
      ...[...givenUp].map(([id, project]) => workOf({ state: 'ended' }, [id], project))
    ],
    shapes: sizes.lots,
    spreads: sizes.spreads
  };
}
