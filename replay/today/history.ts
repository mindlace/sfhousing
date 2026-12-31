/**
 * What a run of today's engine did, in the replay's form: read from the world as the run leaves it,
 * which keeps every stage's day, the last size and the end of each project.
 */

import type { ScenarioParcels } from '../../src/lib/data/scenario-codec';
import {
  END_EXIT,
  NO_DAY,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type World
} from '../../src/lib/sim/world/types';
import type { InFlightProject } from '../../src/lib/timelapse/projects';
import { STAGE_ORDER, type Stage } from '../../src/lib/timelapse/types';
import {
  eventOf,
  finishedOf,
  type CannotSay,
  type DatedEvent,
  type EngineLot,
  type EventName,
  type Figure,
  type FigureName,
  type IsoDay,
  type Project,
  type ReplayedHistory,
  type Site,
  type Thing
} from '../lib/form';
import { sqftOf, type City } from './city';
import { dayOf, isoOf } from './days';
import type { UnderWayRows } from './projects';

const CONSTRUCTION = STAGE_ORDER.indexOf('construction');

/** What the engine has no answer to. */
export const CANNOT_SAY: CannotSay[] = [
  'event:work-began',
  'kind:alteration',
  'buildings-without-homes',
  'site:combined',
  'floor-area',
  'floor-jobs',
  'office-approvals',
  // Its demolitions are of homes alone, though it also builds where a shop stood.
  'demolitions-without-homes',
  // Each project it begins is one building.
  'projects'
];

/** A stage and the event of the replay it is. */
type Step = [stage: Stage, name: EventName];
const OF_CASE: Step[] = [
  ['filed', 'filed'],
  ['entitled', 'entitled']
];
const OF_BUILDING: Step[] = [
  ['permitFiled', 'permit-filed'],
  ['permitIssued', 'issued'],
  // The engine has one day for both: work on site begins when a building is authorised.
  ['construction', 'authorised'],
  ['complete', 'completed']
];

/** One project of the world at the end of a run. */
interface Row {
  lots: number[];
  days: Partial<Record<Stage, number>>;
  exit: number | null;
  homes: number;
  stories: number | null;
  affordable: boolean;
  /** Homes standing on its site that it takes down. */
  existing: number;
}

const event = (name: EventName, day: number): DatedEvent => ({ name, when: isoOf(day), also: [] });

function rowOf(world: World, row: number, lots: number[]): Row {
  const p = world.projects;
  const days: Row['days'] = {};
  STAGE_ORDER.forEach((stage, s) => {
    const day = p.entered[row * STAGE_ORDER.length + s];
    if (day !== NO_DAY) days[stage] = day;
  });
  const last = p.revLast[row];
  const stories =
    last >= 0 && !Number.isNaN(p.revStories[last]) ? p.revStories[last] : p.stories[row];
  return {
    lots,
    days,
    exit: p.endKind[row] === END_EXIT ? p.endDay[row] : null,
    homes: last >= 0 ? p.revUnits[last] : p.units[row],
    stories: Number.isNaN(stories) ? null : stories,
    affordable: p.kind[row] === 1,
    existing: p.existing[row]
  };
}

/**
 * What a site was on the start day: housing when any of its lots had homes on it, else the use of
 * the lot with the most floor area, a vacant one last; null when no lot's use is known.
 */
export function siteOf(before: EngineLot[], lotAreaM2: number): Site {
  const rank = ({ use, floorAreaSqft }: EngineLot): number => {
    if (use!.value === 'housing') return Infinity;
    return use!.value === 'vacant-or-parking' ? -1 : (floorAreaSqft?.value ?? 0);
  };
  let main: EngineLot | null = null;
  for (const lot of before) if (lot.use && (!main || rank(lot) > rank(main))) main = lot;
  return {
    combined: null,
    earlierUse: main?.use?.value ?? null,
    lotAreaSqft: Math.round(sqftOf(lotAreaM2))
  };
}

export interface RunOf {
  world: World;
  parcels: ScenarioParcels;
  before: City['before'];
  rowsOn: City['rowsOn'];
  /** The rows the engine was given, in the order given, and what each goes on with. */
  projects: InFlightProject[];
  loaded: UnderWayRows['loaded'];
  /** The day before `from`. */
  asOf: number;
  from: IsoDay;
  until: IsoDay;
}

export function historyOfRun(run: RunOf): ReplayedHistory {
  const { world, parcels, before, asOf } = run;
  const last = dayOf(run.until);
  const p = world.projects;
  const ids = (lots: number[]) => lots.map((i) => parcels.id[i]);
  const cleared = new Set<number>();

  /** The events of `steps` a row took in the run, those already in `had` left out. */
  const taken = (row: Row, steps: Step[], had: Thing | null): DatedEvent[] =>
    steps.flatMap(([stage, name]) => {
      const day = row.days[stage];
      if (day === undefined || day <= asOf || day > last) return [];
      return had && eventOf(had, name) ? [] : [event(name, day)];
    });
  const exitOf = (row: Row): DatedEvent[] =>
    row.exit !== null && row.exit > asOf && row.exit <= last ? [event('ended', row.exit)] : [];

  const figuresOf = (row: Row, day: number, building: boolean): Figure[] => {
    const when = isoOf(Math.min(day, last));
    const figure = (name: FigureName, value: number): Figure => ({ name, value, when });
    return [
      figure('homes', row.homes),
      ...(building && row.stories !== null ? [figure('stories', row.stories)] : []),
      ...(row.affordable ? [figure('affordable-homes', row.homes)] : [])
    ];
  };
  /** The day of the last size: a building keeps the one it was authorised at. */
  const sizedOn = (row: Row): number =>
    row.days.construction ?? row.days.permitFiled ?? row.days.entitled ?? row.days.filed ?? asOf;
  const site = (lots: number[]): Site =>
    siteOf(
      lots.flatMap((i) => before[i]),
      lots.reduce((sum, i) => sum + parcels.lotAreaM2[i], 0)
    );

  /** The homes a building takes the place of go on the day it is authorised, once a lot. */
  const demolitionOf = (row: Row, id: string): Thing[] => {
    const day = row.days.construction;
    if (day === undefined || day <= asOf || day > last || row.existing <= 0) return [];
    if (row.lots.every((i) => cleared.has(i))) return [];
    for (const i of row.lots) cleared.add(i);
    const when = isoOf(day);
    return [
      {
        id: `${id}/demolition`,
        kind: 'demolition',
        lots: ids(row.lots),
        events: [event('completed', day)],
        figures: [{ name: 'homes-removed', value: row.existing, when }],
        site: null
      }
    ];
  };

  /** A Planning case and a building the engine began; neither, when it took no step in the run. */
  const begun = (row: Row, id: string): Thing[] => {
    const planned = taken(row, OF_CASE, null);
    const built = taken(row, OF_BUILDING, null);
    const things: Thing[] = [];
    const add = (kind: Thing['kind'], events: DatedEvent[]) =>
      things.push({
        id: `${id}/${kind}`,
        kind,
        lots: ids(row.lots),
        events,
        figures: figuresOf(row, sizedOn(row), kind === 'building'),
        site: kind === 'building' ? site(row.lots) : null
      });
    // What ends is the building once a permit is filed for one, and the Planning case before.
    if (planned.length > 0)
      add('planning-case', built.length > 0 ? planned : [...planned, ...exitOf(row)]);
    if (built.length > 0) add('building', [...built, ...exitOf(row)]);
    return [...things, ...demolitionOf(row, id)];
  };

  // The projects under way: what came with them, and what the run added.
  const held = new Map<Project, { things: Map<string, Thing>; added: Thing[] }>();
  const projects: Project[] = [];
  const goOn = (row: Row, source: InFlightProject): void => {
    const { project, building, planningCase } = run.loaded.get(source.id)!;
    let known = held.get(project);
    if (!known) {
      const today = (lots: string[]) =>
        [...new Set(lots.flatMap((lot) => ids(run.rowsOn.get(lot) ?? [])))].sort();
      const things = project.things.map(({ seenUntil: _seenUntil, ...thing }) => ({
        ...thing,
        lots: today(thing.lots)
      }));
      known = { things: new Map(things.map((t) => [t.id, t])), added: [] };
      held.set(project, known);
    }
    const { things, added } = known;
    const extend = (id: string, events: DatedEvent[], more: Partial<Thing> = {}) => {
      const thing = things.get(id)!;
      things.set(id, { ...thing, ...more, events: [...thing.events, ...events] });
    };
    const planned = planningCase && things.get(planningCase)!;
    if (planned) extend(planned.id, taken(row, OF_CASE, planned));
    if (building) {
      const thing = things.get(building)!;
      // Its size is the engine's: the start's own figure, or what the run changed it to.
      const sized = figuresOf(row, sizedOn(row), true);
      const names = new Set(sized.map((f) => f.name));
      extend(building, [...taken(row, OF_BUILDING, thing), ...exitOf(row)], {
        figures: [...thing.figures.filter((f) => !names.has(f.name)), ...sized],
        site: site(row.lots)
      });
    } else {
      const built = taken(row, OF_BUILDING, null);
      if (built.length === 0) extend(planningCase!, exitOf(row));
      else
        added.push({
          id: `${source.id}/building`,
          kind: 'building',
          lots: ids(row.lots),
          events: [...built, ...exitOf(row)],
          figures: figuresOf(row, sizedOn(row), true),
          site: site(row.lots)
        });
    }
    // The start's own demolition of the site, when it has one, is the one the engine finishes.
    const own = [...things.values()].find(
      (t) => t.kind === 'demolition' && t.lots.some((lot) => source.parcelIds.includes(lot))
    );
    for (const demolition of demolitionOf(row, source.id)) {
      if (!own) added.push(demolition);
      else if (!finishedOf(own))
        extend(own.id, demolition.events, {
          figures: own.figures.some((f) => f.name === 'homes-removed')
            ? own.figures
            : [...own.figures, ...demolition.figures]
        });
    }
  };

  // In the order their sites are cleared, so that a lot's homes go with the first.
  const rows = Array.from({ length: p.n }, (_, row) => row).sort((a, b) => {
    const began = (row: number) => p.entered[row * STAGE_ORDER.length + CONSTRUCTION];
    const [x, y] = [began(a), began(b)].map((d) => (d === NO_DAY ? Infinity : d));
    return x === y ? a - b : x - y;
  });
  for (const at of rows) {
    if (p.origin[at] === ORIGIN_PIPELINE) {
      const source = run.projects[p.src[at]];
      const lots = source.parcelIds.map((id) => parcels.index.get(id)!);
      goOn(rowOf(world, at, lots), source);
    } else if (p.origin[at] === ORIGIN_SIM) {
      const id = `today:${parcels.id[p.src[at]]}:${p.sub[at]}`;
      const things = begun(rowOf(world, at, [p.src[at]]), id);
      if (things.length > 0) projects.push({ id, things });
    }
  }
  for (const [project, { things, added }] of held)
    projects.push({ id: project.id, things: [...things.values(), ...added] });
  return { from: run.from, until: run.until, projects, cannotSay: [...CANNOT_SAY] };
}
