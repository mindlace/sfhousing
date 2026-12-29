/**
 * The projects under way on the start day as today's engine loads them: one row a building, or one
 * for a Planning case whose project has no building yet.
 */

import type { ScenarioParcels } from '../../src/lib/data/scenario-codec';
import type { InFlightProject } from '../../src/lib/timelapse/projects';
import type { Pathway, Stage } from '../../src/lib/timelapse/types';
import { lastDayOf, yearOf } from '../lib/days';
import {
  endingOf,
  eventOf,
  figureOf,
  finishedOf,
  homesOf,
  type EngineState,
  type EventName,
  type Project,
  type Thing,
  type UnderWay
} from '../lib/form';
import { cmp } from '../lib/order';
import type { City } from './city';
import { dayOf } from './days';

/** As the engine takes a project through them. */
const ORDER: Stage[] = ['filed', 'entitled', 'permitFiled', 'permitIssued', 'construction'];

/** The start's project a row is of, and which of its things the row goes on with. */
export interface Loaded {
  project: Project;
  building: string | null;
  planningCase: string | null;
}

export interface LeftOut {
  /** Buildings, or Planning cases whose project has no building. */
  rows: number;
  /** Of these, the buildings. */
  buildings: number;
  homes: number;
}

export interface UnderWayRows {
  projects: InFlightProject[];
  leftOut: Record<string, LeftOut>;
  /** By the id of each row. */
  loaded: Map<string, Loaded>;
  /** Rows with fewer homes than stand on their lots, which take none of those down. */
  besideHomes: number;
  /** Planning cases with no building that went in with no event in the five years before. */
  quiet: { cases: number; homes: number };
  /** Those that went in on a lot whose homes the start does not know, which were taken as none. */
  unknownHomes: { cases: number; homes: number };
}

const PLANNING: [EventName, Stage][] = [
  ['filed', 'filed'],
  ['entitled', 'entitled']
];
const BUILDING: [EventName, Stage][] = [
  ['permit-filed', 'permitFiled'],
  ['issued', 'permitIssued'],
  ['authorised', 'construction']
];

const casesOf = (things: Thing[]): Thing[] => things.filter((t) => t.kind === 'planning-case');

/** The Planning case a row is filed under: one still open first, then the most homes. */
function mainCase(things: Thing[]): Thing | null {
  const open = (t: Thing) => (finishedOf(t) || endingOf(t) ? 0 : 1);
  const cases = casesOf(things);
  cases.sort(
    (a, b) => open(b) - open(a) || (homesOf(b) ?? 0) - (homesOf(a) ?? 0) || cmp(a.id, b.id)
  );
  return cases[0] ?? null;
}

/**
 * The days of a project's stages, as the dataset's build reads them (pipeline/project-records/
 * stages.ts): one with Planning cases is filed on the first day of any of them or of its permit
 * and approved on the first approval of any, a permit filed while Planning has not approved leaves
 * it at `filed`, and a stage dated before the one it follows begins with that one.
 */
function daysOf(cases: Thing[], building: Thing | null): InFlightProject['history'] {
  const raw: InFlightProject['history'] = {};
  const read = (things: Thing[], steps: [EventName, Stage][]) => {
    for (const [name, stage] of steps) {
      const days = things.flatMap((t) => eventOf(t, name) ?? []);
      if (days.length > 0) raw[stage] = Math.min(...days.map((e) => dayOf(lastDayOf(e.when))));
    }
  };
  read(cases, PLANNING);
  read(building ? [building] : [], BUILDING);
  const approved = [raw.entitled, raw.permitIssued, raw.construction].some((d) => d !== undefined);
  if (cases.length > 0 && raw.permitFiled !== undefined) {
    raw.filed = Math.min(raw.filed ?? Infinity, raw.permitFiled);
    if (!approved) delete raw.permitFiled;
  }
  const history: InFlightProject['history'] = {};
  let floor = -Infinity;
  for (const stage of ORDER) {
    const day = raw[stage];
    if (day !== undefined) history[stage] = floor = Math.max(day, floor);
  }
  return history;
}

const homesOn = (parcels: ScenarioParcels, rows: number[]): number =>
  rows.reduce((sum, i) => sum + parcels.existingUnits[i], 0);

/** `cases` is false to load no Planning case whose project has no building. */
export function projectsOf(
  start: EngineState,
  { parcels, rowsOn }: Pick<City, 'parcels' | 'rowsOn'>,
  cases = true
): UnderWayRows {
  /** Null for a lot whose homes the start does not know. */
  const homesAt = new Map(start.lots.map((l) => [l.lot, l.homes?.value ?? null]));
  const projects: InFlightProject[] = [];
  const leftOut: Record<string, LeftOut> = {};
  const loaded = new Map<string, Loaded>();
  let besideHomes = 0;
  const quiet = { cases: 0, homes: 0 };
  const unknownHomes = { cases: 0, homes: 0 };

  /**
   * Why a Planning case with no building is not one the dataset's build would give the engine, as
   * far as the start can tell: the build takes new buildings that add a home.
   */
  const caseLeftOut = (planning: Thing, project: Project, homes: number): string | null => {
    const standing = planning.lots.reduce((sum, lot) => sum + (homesAt.get(lot) ?? 0), 0);
    if (homes <= standing) return 'no home added to those on its lots';
    return project.things.some((t) => t.kind === 'alteration')
      ? 'an alteration in its project'
      : null;
  };

  const add = (
    { project, quiet: isQuiet }: UnderWay,
    building: Thing | null,
    homes: number | null
  ): void => {
    const planning = mainCase(project.things);
    const own = building ?? planning!;
    const history = daysOf(casesOf(project.things), building);
    const stage = ORDER.findLast((s) => history[s] !== undefined) ?? null;
    const rows = [...new Set(own.lots.flatMap((lot) => rowsOn.get(lot) ?? []))].sort(
      (a, b) => a - b
    );
    const reason =
      homes === null
        ? 'no size'
        : homes <= 0
          ? 'no homes'
          : rows.length === 0
            ? own.lots.some((lot) => homesAt.has(lot))
              ? 'no lot of today'
              : 'no lot in the start'
            : stage === null
              ? 'no dated step'
              : building
                ? null
                : caseLeftOut(own, project, homes);
    if (reason !== null) {
      const held = (leftOut[reason] ??= { rows: 0, buildings: 0, homes: 0 });
      held.rows += 1;
      held.buildings += building ? 1 : 0;
      held.homes += homes ?? 0;
      return;
    }
    const tally = (of: { cases: number; homes: number }) => {
      of.cases += 1;
      of.homes += homes!;
    };
    if (!building && isQuiet) tally(quiet);
    if (!building && own.lots.some((lot) => (homesAt.get(lot) ?? null) === null))
      tally(unknownHomes);
    const pathway: Pathway = planning ? 'discretionary' : 'permitOnly';
    // A roll that already shows the new building has its homes on the lot, not older ones.
    const filed = yearOf(own.events[0].when);
    const standing = homesOn(
      parcels,
      rows.filter((i) => parcels.yearBuilt[i] < filed)
    );
    // One that would leave its lots with fewer homes is taken to stand beside those there: the
    // dataset has no project that takes down more homes than it builds.
    const beside = standing > 0 && homes! < standing;
    if (beside) besideHomes += 1;
    const affordable =
      figureOf(own, 'affordable-homes') ?? (planning && figureOf(planning, 'affordable-homes'));
    projects.push({
      id: own.id,
      label: null,
      parcelIds: rows.map((i) => parcels.id[i]),
      pathway,
      stage: stage!,
      history,
      units: homes!,
      existingUnits: beside ? 0 : standing,
      affordableHomes: affordable,
      stories: figureOf(own, 'stories'),
      storiesTier: null,
      multiPhase: false,
      phases: null,
      sources: [],
      quality: []
    });
    loaded.set(own.id, {
      project,
      building: building?.id ?? null,
      planningCase: planning?.id ?? null
    });
  };

  for (const underWay of start.underWay) {
    const { project, sizes } = underWay;
    const things = new Map(project.things.map((t) => [t.id, t]));
    for (const { building, homes } of sizes)
      add(underWay, things.get(building)!, homes?.value ?? null);
    if (sizes.length === 0 && cases) add(underWay, null, homesOf(mainCase(project.things)!));
  }
  return { projects, leftOut, loaded, besideHomes, quiet, unknownHomes };
}
