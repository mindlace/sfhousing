/**
 * The form every engine's output takes, and the committed history read into it. Every other file
 * under replay/ uses these names.
 */

import type { FloorUse } from '../../reference/lib/uses';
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
  | 'net-homes'
  | `floor-area:${FloorUse}`;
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
export interface Thing {
  id: string;
  kind: ThingKind;
  lots: string[]; // today's lot ids; in a start state, the ids of its day
  events: DatedEvent[]; // at most one of each name, in time order
  figures: Figure[];
  site: Site | null;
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
  | 'floor-area';
export interface ReplayedHistory {
  from: IsoDay;
  until: IsoDay;
  projects: Project[];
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
  'pace' | 'irregularity' | 'kinds' | 'size' | 'time' | 'endings' | 'sites' | 'affordable';
export interface Line {
  id: string; // 'pace/homes-authorised'
  family: Family;
  title: string; // plain words, as printed
  yearly: boolean; // one cell a calendar year
  manyRecords: boolean; // false for pace and irregularity
  needs: CannotSay[];
}
/** `low` and `high`: the record's range. `n`: the records behind the value. */
export interface Reading {
  line: string;
  cell: string;
  value: number | null;
  low: number | null;
  high: number | null;
  n: number;
}
export interface MeasureContext {
  from: IsoDay;
  until: IsoDay;
  blocks: number;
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
  officeLimit(at: Month): OfficeLaw;
}

export type From = 'recorded' | 'undone' | 'carried-back';
export interface Sourced<T> {
  value: T;
  from: From;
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
  use: Sourced<EarlierUse> | null;
  homes: Sourced<number> | null;
  stories: Sourced<number> | null;
  floorAreaSqft: Sourced<number> | null;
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
  sizes: { building: string; homes: Sourced<number> | null }[];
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
}
export interface CityState {
  day: IsoDay;
  rollYear: number;
  lots: StartLot[];
  underWay: UnderWay[];
  counts: StartCounts;
}

/** A lot as an engine gets it: without what tells which lots are retired later. */
export type EngineLot = Omit<StartLot, 'outline' | 'onRoll'>;
export type EngineState = Omit<CityState, 'lots'> & { lots: EngineLot[] };

/** The block of a lot id; '' for the few ids that name none. */
export const blockOf = (lot: string): string => /^\d{4}[A-Z]?/.exec(lot)?.[0] ?? '';

export function eventOf(thing: Thing, name: EventName): DatedEvent | null {
  return thing.events.find((e) => e.name === name) ?? null;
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

/** First certificate, else the permit's completion. */
export function finishedOf(thing: Thing): DatedEvent | null {
  return eventOf(thing, 'certificate') ?? eventOf(thing, 'completed');
}

/** 'withdrawn' or 'ended', the earlier. */
export function endingOf(thing: Thing): DatedEvent | null {
  let first: DatedEvent | null = null;
  for (const e of thing.events) {
    if (e.name !== 'withdrawn' && e.name !== 'ended') continue;
    if (!first || isEarlier(e.when, first.when)) first = e;
  }
  return first;
}

/**
 * Drops events after `until`; a thing left with no event goes, and so does an empty project. A year
 * is past `until` unless the whole of it is within. A kept thing keeps its figures, and a kept
 * event its `also` days, even those dated after `until`.
 */
export function cut(history: ReplayedHistory, until: IsoDay): ReplayedHistory {
  const projects = history.projects.flatMap((project) => {
    const things = project.things.flatMap((thing) => {
      const events = thing.events.filter((e) => lastDayOf(e.when) <= until);
      return events.length > 0 ? [{ ...thing, events }] : [];
    });
    return things.length > 0 ? [{ ...project, things }] : [];
  });
  return { ...history, until: until < history.until ? until : history.until, projects };
}
