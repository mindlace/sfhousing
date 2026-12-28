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
  type Thing
} from '../lib/form';
import { cmp } from '../lib/order';
import type { City } from './city';
import { dayOf } from './days';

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

/** The Planning case a row is filed under: one still open first, then the most homes. */
function mainCase(things: Thing[]): Thing | null {
  const open = (t: Thing) => (finishedOf(t) || endingOf(t) ? 0 : 1);
  const cases = things.filter((t) => t.kind === 'planning-case');
  cases.sort(
    (a, b) => open(b) - open(a) || (homesOf(b) ?? 0) - (homesOf(a) ?? 0) || cmp(a.id, b.id)
  );
  return cases[0] ?? null;
}

/** The days of a thing's steps, and the last of them it has taken in the engine's order. */
function daysOf(thing: Thing, steps: [EventName, Stage][], history: InFlightProject['history']) {
  let stage: Stage | null = null;
  for (const [name, as] of steps) {
    const event = eventOf(thing, name);
    if (!event) continue;
    history[as] = dayOf(lastDayOf(event.when));
    stage = as;
  }
  return stage;
}

const homesOn = (parcels: ScenarioParcels, rows: number[]): number =>
  rows.reduce((sum, i) => sum + parcels.existingUnits[i], 0);

export function projectsOf(
  start: EngineState,
  { parcels, rowsOn }: Pick<City, 'parcels' | 'rowsOn'>
): UnderWayRows {
  const projects: InFlightProject[] = [];
  const leftOut: Record<string, LeftOut> = {};
  const loaded = new Map<string, Loaded>();
  let besideHomes = 0;

  const add = (project: Project, building: Thing | null, homes: number | null): void => {
    const planning = mainCase(project.things);
    const own = building ?? planning!;
    const history: InFlightProject['history'] = {};
    const planned = planning && daysOf(planning, PLANNING, history);
    const stage = (building && daysOf(building, BUILDING, history)) ?? planned;
    const rows = [...new Set(own.lots.flatMap((lot) => rowsOn.get(lot) ?? []))].sort(
      (a, b) => a - b
    );
    const reason =
      homes === null
        ? 'no size'
        : homes <= 0
          ? 'no homes'
          : rows.length === 0
            ? 'no lot the engine knows'
            : stage === null
              ? 'no dated step'
              : null;
    if (reason !== null) {
      const held = (leftOut[reason] ??= { rows: 0, buildings: 0, homes: 0 });
      held.rows += 1;
      held.buildings += building ? 1 : 0;
      held.homes += homes ?? 0;
      return;
    }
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

  for (const { project, sizes } of start.underWay) {
    const things = new Map(project.things.map((t) => [t.id, t]));
    for (const { building, homes } of sizes)
      add(project, things.get(building)!, homes?.value ?? null);
    if (sizes.length === 0) add(project, null, homesOf(mainCase(project.things)!));
  }
  return { projects, leftOut, loaded, besideHomes };
}
