/**
 * The form every engine's output takes, and the committed history read into it. Every other file
 * under replay/ uses these names.
 */

import type { FloorUse } from '../../reference/lib/uses';
import type { Amount, Spreads } from '../../reference/sizes/form';
import type { OfficeOpening } from '../law/office-limit';
import type { OfficeLaw } from '../law/office-rules';
import type { JobGroup } from '../market/space';
import { isEarlier, lastDayOf } from './days';

/** 'YYYY-MM-DD', or 'YYYY' when only the year is known. */
export type When = string;
export type IsoDay = string; // always a whole day
export type Month = string; // 'YYYY-MM'
export type ThingKind = 'planning-case' | 'building' | 'alteration' | 'demolition';
export type EventName =
  | 'filed'
  | 'entitled'
  | 'permit-filed'
  | 'issued'
  | 'authorised'
  | 'work-began'
  | 'certificate'
  | 'completed'
  | 'withdrawn'
  | 'ended';
export type FigureName =
  | 'homes'
  | 'affordable-homes'
  | 'stories'
  | 'homes-before'
  | 'homes-after'
  | 'homes-removed'
  // Homes an alteration adds or takes away, counted once however many permits restate the change.
  | 'net-homes';
/** `also`: other days a source claims for the same event. The record gives none for work-began. */
export interface DatedEvent {
  name: EventName;
  when: When;
  also: When[];
}
export interface Figure {
  name: FigureName;
  value: number;
  when: When | null;
}
export type EarlierUse =
  'vacant-or-parking' | 'housing' | 'commercial' | 'industrial' | 'government' | 'other';
/** What the site was before the building; null for what is not known. */
export interface Site {
  combined: boolean | null;
  earlierUse: EarlierUse | null;
  lotAreaSqft: number | null;
}

/** Gross square feet without parking, with the low and high it may be off by. */
export type FloorSize = Amount;
export type FloorByUse = Partial<Record<FloorUse, FloorSize>>;
/**
 * A building's floor after its work, a demolished one's before it, or a Planning case's plan. An
 * engine writes it by floorOf (floor.ts).
 */
export interface FloorIn {
  /** The uses it is known to hold, with a size or without; [] when nobody could tell. */
  uses: FloorUse[];
  total: FloorSize | null;
  byUse: FloorByUse;
  /** The latest day of the figures its size rests on; null for the roll, a shape or a hand reading. */
  known: When | null;
  /** The thing that holds this same floor: it has no size here, and is not counted as lacking one. */
  sameAs?: string;
}
export interface FloorMove {
  from: FloorUse | 'parking';
  to: FloorUse | 'parking';
  size: FloorSize | null;
}
/** Work on a standing building that adds floor or changes its use. */
export interface FloorJob {
  id: string;
  project: string | null;
  lots: string[];
  events: DatedEvent[]; // as a thing's
  adds: boolean;
  /**
   * It changes a use, garages and storage made into homes apart. A job of the record may do so and
   * name no move: nobody could tell from which use to which. It may also have a move and no
   * `chance.changes`: its sizes alone tell of the change, and it counts whole.
   */
  changes: boolean;
  /** The uses its building or part holds after the work; [] when nobody could tell. */
  uses: FloorUse[];
  added: FloorByUse;
  moved: FloorMove[];
  /** The record's chance that it does what it is counted for; an engine leaves it out. */
  chance?: { adds?: number; changes?: number; fromParking?: number };
}
/** A permit the record could not judge: it is in no list, and widens the range of `what`. */
export interface UnsureWork {
  what: 'adds' | 'changes' | 'fromParking';
  year: number;
  chance: number;
}
/** Office space approved under the yearly limit (law/office-rules.ts). */
export interface OfficeApproval {
  id: string;
  project: string | null;
  when: DatedEvent;
  netSqft: number;
  part: 'small' | 'large';
  /** The day it was finished; of several buildings, the first. */
  built: When | null;
  /**
   * Of several buildings, the day the last was finished, null while one is not: after a cut before
   * the first was, beside a `built` that is null too. Left out for all other approvals.
   */
  builtLast?: When | null;
  givenBack: When | null;
  /** Its site was given to homes instead. */
  becameHomes: boolean;
  /** The last day it was watched, when before the history's `until`. The record gives none. */
  seenUntil?: IsoDay;
}

export interface Thing {
  id: string;
  kind: ThingKind;
  lots: string[]; // today's lot ids; in a start state, the ids of its day
  events: DatedEvent[]; // at most one of each name, in time order
  figures: Figure[];
  site: Site | null;
  floor?: FloorIn;
  /** The last day this thing was watched, when before the history's `until`. */
  seenUntil?: IsoDay;
}
export interface Project {
  id: string;
  things: Thing[];
}
/** Something a history may be unable to say. A line that needs it is then reported as missing. */
export type CannotSay =
  | 'event:permit-filed'
  | 'event:issued'
  | 'event:work-began'
  | 'kind:alteration'
  | 'kind:demolition'
  | 'kind:planning-case'
  | 'projects' // several buildings as one
  | 'building-lives' // what becomes of a building
  | 'buildings-without-homes'
  | 'demolitions-without-homes' // those of buildings that had none
  | 'affordable-homes'
  | 'stories'
  | 'lots'
  | 'site:combined'
  | 'site:earlier-use'
  | 'site:lot-area'
  | 'floor-area'
  | 'floor-jobs' // what adds floor to a standing building or changes its use
  | 'office-approvals';
export interface ReplayedHistory {
  from: IsoDay;
  until: IsoDay;
  projects: Project[];
  /** Beside the projects, not among their things: no line about homes reads one. */
  jobs?: FloorJob[];
  /** The record's alone. */
  unsure?: UnsureWork[];
  officeApprovals?: OfficeApproval[];
  /** All it leaves out. What it leaves out and does not name here is read as none. */
  cannotSay: CannotSay[];
}
export interface CityTotals {
  homesAuthorised: number;
  homesCompleted: number;
  homesRemoved: number;
}
export interface Engine {
  id: string;
  /**
   * What it is given is all it may know of the city, the market and the law. The record, a sale
   * after the start, the market's series and a later law it may not read: not as it runs, where
   * during-run.ts refuses, and not before, as its module loads or as it is made, where
   * replay/boundary.spec.ts refuses the import.
   */
  run(
    start: EngineState,
    market: Market,
    months: number,
    seed: number,
    laws: Laws
  ): ReplayedHistory;
  /** Set by an engine that draws nothing at random, so every seed gives the same history. */
  sameEveryRun?: boolean;
  /** Printed beside the score. */
  notes?: { concessions: string[]; setToMatchPace: string[]; eventsGiven: string[] };
}
export type Family =
  'pace' | 'irregularity' | 'kinds' | 'size' | 'time' | 'endings' | 'sites' | 'affordable' | 'work';
export interface Line {
  id: string; // 'pace/homes-authorised'
  family: Family;
  title: string; // plain words, as printed
  yearly: boolean; // one cell a calendar year
  manyRecords: boolean; // false for pace and irregularity
  needs: CannotSay[];
}
/**
 * `low` and `high`: the record's range. `n`: the records behind the value. Of a line of floor,
 * `unsized`: those of them with no size, and `estimated`: those whose size is an estimate.
 */
export interface Reading {
  line: string;
  cell: string;
  value: number | null;
  low: number | null;
  high: number | null;
  n: number;
  unsized?: number;
  estimated?: number;
}
export interface MeasureContext {
  from: IsoDay;
  until: IsoDay;
  blocks: number;
  /** How far off each source of a size is; the record's lines of floor take their range from it. */
  spreads?: Spreads;
  /** Set for an engine's runs, of which only the values are read. */
  ranges?: false;
}
export interface FamilyModule {
  lines: Line[];
  read(history: ReplayedHistory, context: MeasureContext): Reading[];
}

export interface Known {
  value: number;
  period: string;
  mark: 'recorded' | 'filled' | 'extended';
}
/** Money in constant 2025 dollars. Price, rent and cost indexes are real, 2025 = 100. Null: not
 *  known yet. */
export interface Conditions {
  at: Month;
  askingRent: Known | null;
  tenantsRent: Known | null;
  homePriceCounty: Known | null;
  homePriceMetro: Known | null;
  tenYearRate: Known | null; // as published, percent
  inflation: Known | null; // consumer prices over a year before, percent
  constructionCost: Known | null;
  jobs: Known | null; // thousands
  householdIncome: Known | null;
  officeVacancy: Known | null; // the whole city at the year's end, percent
  officeRent: Known | null; // asked a square foot a year
  cityJobs: Record<JobGroup, Known | null>; // the city's, thousands
  homesVacant: Known | null; // percent of the city's homes; null before 2006; 2019's through 2021
  homesForRent: Known | null; // the same, of homes for rent
  rentalVacancyMetro: Known | null; // percent of the metro's rented homes
  /**
   * Homes sold in a year; null before 2008 and from 2026. The count comes from every later roll, so
   * late years grow as rolls are added: 2024 has one roll after it, may be short by up to a fifth.
   */
  homeSales: Known | null;
  homeSaleValue: Known | null; // the middle one; null as homeSales
  hotelOccupancy: Known | null; // percent; null outside 2008 to 2019, as the next two
  hotelRate: Known | null; // a night
  shopVacancy: Known | null; // percent
  counties: Record<
    string,
    { homesPermitted: Known | null; jobs: Known | null; homePrice: Known | null }
  >;
}
export interface Market {
  /** Called once a month, in order. `city` is what the run has built so far. */
  month(at: Month, city: CityTotals): Conditions;
}
/** The law month by month. Refuses a month the market has not been asked for yet. */
export interface Laws {
  officeLaw(at: Month): OfficeLaw;
}

export type From = 'recorded' | 'undone' | 'carried-back';
export interface Sourced<T> {
  value: T;
  from: From;
}
/** Square feet with its range alone: a source would tell an engine how it came to be known. */
export interface FloorSpan {
  squareFeet: number;
  low: number;
  high: number;
}
export type SpanByUse = Partial<Record<FloorUse, FloorSpan>>;
export interface StartFloor {
  uses: FloorUse[];
  byUse: SpanByUse;
}
/**
 * A job as it stood on the day: what its permits filed by then tell, with no event after it. Its
 * project is one under way, else null. Jobs given up since are among them, told by the same rule:
 * the record's own `FloorJob` of the same id may have other sizes, moves and flags, and has none of
 * those given up.
 */
export interface StartJob extends Omit<FloorJob, 'added' | 'moved' | 'chance'> {
  added: SpanByUse;
  moved: { from: FloorMove['from']; to: FloorMove['to']; size: FloorSpan | null }[];
}
/**
 * `floor`: 'recorded' when the permits' words had stated a size by the day; null when they had not.
 * A null says nothing of how large the job was, or of how it ended: later sources size some of
 * those finished, and that is not said here.
 */
export interface JobUnderWay {
  job: StartJob;
  floor: From | null;
}
/**
 * A value that is null is not known. That is no fact about the lot: many are null because the lot
 * was redrawn, or built on, soon after the day.
 */
export interface StartLot {
  lot: string; // the lot as it was on the day
  centre: [lng: number, lat: number] | null;
  outline: boolean; // false for a lot retired since
  onRoll: boolean; // false: most were redrawn before the first roll; the others are exempt land
  /**
   * The roll's. It calls a public or other untaxed building 'vacant-or-parking', with a
   * `floorAreaSqft` of 0: City Hall is one. So go by `floor` and `floorUse`, never by these two
   * alone. A vacant lot where both of those are null is not known to be empty.
   */
  use: Sourced<EarlierUse> | null;
  homes: Sourced<number> | null;
  stories: Sourced<number> | null;
  floorAreaSqft: Sourced<number> | null; // the roll's, 0 on public buildings: see `use`
  /**
   * Finer than `use`, by the roll's code, also on a lot with homes; 'unknown' for a mixed lot. Every
   * lot in use has one. Null only where the roll says nothing of a building: on a lot with no use,
   * and on a vacant one with no `floor`.
   */
  floorUse: Sourced<FloorUse> | null;
  /**
   * The roll's floor, or one 'carried-back': what a later demolition took down, the shape of what
   * stood there in 2023, on four large lots what a source states, or the usual floor of a lot of its
   * use, stories and ground. The row does not say which, and they have one range, since the first
   * tells that the building was taken down and the second that it stood until 2023, and the last is
   * there mostly because the lot was built on: no engine may look for that. The range holds four in
   * five of them all: nine in ten of the shapes, but only half of the usual floors.
   *
   * Every lot in use has a floor, and every vacant one with a year built. Null is for the lots of
   * which the roll says nothing of a building, with no use, or vacant with no year: not that nothing
   * stood there. Of these, 15 have a floor all the same, being large and known to have stood.
   */
  floor: Sourced<FloorSpan> | null;
  yearBuilt: Sourced<number> | null;
  lotAreaSqft: Sourced<number> | null;
  heightLimitFt: Sourced<number> | null; // always 'carried-back': today's map
  zoning: Sourced<string> | null; // the same
  /**
   * The latest sale before the start among the lot's parcels as the first roll shows them. A parcel
   * sold again since shows only its later sale (23,793 of the 101,370 with a sale on the roll of
   * 2007), so on a lot of several parcels the last sale may be later than this. Null: none known,
   * which is no sale on the roll, not on the roll, or sold again since.
   *
   * It tells of the time after the start, as the other values do: on a lot of one parcel a known
   * day says that it had not sold between the start and that roll.
   */
  lastSale: IsoDay | null;
}
export interface UnderWay {
  project: Project; // only events and figures dated on or before the day
  quiet: boolean; // no event in the five years before the day
  /**
   * `homes` may be 'carried-back' from a later permit, and that tells something of what came after:
   * of the 422 buildings with such a figure 218 were finished. `floor` is only what Planning or the
   * permit's words had stated by the day. Null says that they had not, whether or not the building
   * was finished and sized since; how many were is in the counts alone.
   */
  sizes: { building: string; homes: Sourced<number> | null; floor: Sourced<StartFloor> | null }[];
  /** The floor planned by a project with only a Planning case, by its figures of the day. */
  plan: Sourced<StartFloor> | null;
}
export interface StartCounts {
  buildingsUnderWay: number;
  notIssued: number;
  carriedBack: number;
  carriedBackHomes: number;
  fromPlanning: number;
  noSize: number;
  quiet: number;
  lotsNotOnRoll: number;
  /**
   * Buildings under way with a floor, those whose floor is known only from later, and those with
   * none; projects with a plan; jobs with a size, and those with one known only from later; lots
   * whose floor is that of a shape, and those with an estimate. What is held back, and which floor
   * is an estimate, is told here alone, of no one building or lot, and to no engine.
   */
  floor: {
    recorded: number;
    heldBack: number;
    none: number;
    plans: number;
    jobs: number;
    jobsHeldBack: number;
    lotsByShape: number;
    lotsEstimated: number;
  };
}
export interface CityState {
  day: IsoDay;
  rollYear: number;
  lots: StartLot[];
  underWay: UnderWay[];
  jobsUnderWay: JobUnderWay[];
  office: OfficeOpening;
  counts: StartCounts;
}

/** The counts of a state with nothing in it. */
export const noCounts = (): StartCounts => ({
  buildingsUnderWay: 0,
  notIssued: 0,
  carriedBack: 0,
  carriedBackHomes: 0,
  fromPlanning: 0,
  noSize: 0,
  quiet: 0,
  lotsNotOnRoll: 0,
  floor: {
    ...{ recorded: 0, heldBack: 0, none: 0 },
    ...{ plans: 0, jobs: 0, jobsHeldBack: 0, lotsByShape: 0, lotsEstimated: 0 }
  }
});
/** The office balance where none is known. */
export const noOffice = (day: IsoDay): OfficeOpening => ({
  day,
  smallSqft: 0,
  largeSqft: 0,
  lostSqft: 0,
  approved: []
});

/** A lot as an engine gets it: without what tells which lots are retired later. */
export type EngineLot = Omit<StartLot, 'outline' | 'onRoll'>;
/** Without the counts, which say how much is known only from later. */
export type EngineState = Omit<CityState, 'lots' | 'counts'> & { lots: EngineLot[] };

/** The block of a lot id; '' for the few ids that name none. */
export const blockOf = (lot: string): string => /^\d{4}[A-Z]?/.exec(lot)?.[0] ?? '';

export function eventOf({ events }: Pick<Thing, 'events'>, name: EventName): DatedEvent | null {
  return events.find((e) => e.name === name) ?? null;
}

export function figureOf(thing: Thing, name: FigureName): number | null {
  return thing.figures.find((f) => f.name === name)?.value ?? null;
}

/** A building's homes; null when no figure says. */
export function homesOf(thing: Thing): number | null {
  return figureOf(thing, 'homes');
}

export function hasHomes(thing: Thing): boolean {
  return (homesOf(thing) ?? 0) > 0;
}

/** First certificate, else the permit's completion; of a thing or a job. */
export function finishedOf(work: Pick<Thing, 'events'>): DatedEvent | null {
  return eventOf(work, 'certificate') ?? eventOf(work, 'completed');
}

/** 'withdrawn' or 'ended', the earlier. */
export function endingOf(thing: Pick<Thing, 'events'>): DatedEvent | null {
  let first: DatedEvent | null = null;
  for (const e of thing.events) {
    if (e.name !== 'withdrawn' && e.name !== 'ended') continue;
    if (!first || isEarlier(e.when, first.when)) first = e;
  }
  return first;
}

/**
 * Drops events after `until`; a thing or a job left with no event goes, and so does an empty
 * project. A year is past `until` unless the whole of it is within. A kept thing keeps its figures
 * and floor, a kept job its sizes, and a kept event its `also` days, even those dated after `until`.
 * An approval after `until` goes, and a kept one says nothing of what became of it later: that its
 * site went to homes has no day but that of being given back, and goes with it.
 */
export function cut(history: ReplayedHistory, until: IsoDay): ReplayedHistory {
  const within = (when: When): boolean => lastDayOf(when) <= until;
  const withEvents = <T extends { events: DatedEvent[] }>(held: T): T[] => {
    const events = held.events.filter((e) => within(e.when));
    return events.length > 0 ? [{ ...held, events }] : [];
  };
  const projects = history.projects.flatMap((project) => {
    const things = project.things.flatMap(withEvents);
    return things.length > 0 ? [{ ...project, things }] : [];
  });
  const { jobs, unsure, officeApprovals } = history;
  return {
    ...history,
    until: until < history.until ? until : history.until,
    projects,
    ...(jobs && { jobs: jobs.flatMap(withEvents) }),
    ...(unsure && { unsure: unsure.filter((u) => within(String(u.year))) }),
    ...(officeApprovals && {
      officeApprovals: officeApprovals
        .filter((a) => within(a.when.when))
        .map((a) => {
          const byThen = (when: When | null) => (when !== null && within(when) ? when : null);
          const givenBack = byThen(a.givenBack);
          const becameHomes = a.becameHomes && givenBack !== null;
          const last = a.builtLast === undefined ? {} : { builtLast: byThen(a.builtLast) };
          return { ...a, built: byThen(a.built), ...last, givenBack, becameHomes };
        })
    })
  };
}
