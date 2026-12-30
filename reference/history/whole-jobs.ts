import type { DerivedItem } from '../lib/claim';
import { parseAreaFigure, type AreaSide, type FloorUse } from '../lib/uses';
import { areaChanged, countedAmong, type SpaceJob } from './space-jobs';
import type { ThingSummary } from './summary';

/** What one permit of a job states of floor area, parking left out. */
export interface StatedAreas {
  permit: string;
  /** The square feet it changes, as the choice of the counted permit reads them; 0 for a whole size alone. */
  changed: number;
  /**
   * Its figures one by one. Two of one side may be the same area, from a list and from words, and
   * so may one `converted` and one `converted-from`, by its use after the work and before it: add
   * nothing up here, but read `changed`.
   */
  stated: { side: AreaSide; use: FloorUse; squareFeet: number; figure: string }[];
}

/** A job whole, however many projects it lies over. */
export interface WholeJob {
  /** The ids of its permits, sorted, the ended ones left out. */
  permits: string[];
  /** The ids of the projects that hold them, sorted. */
  projects: string[];
  /** The permit to count it by, chosen among all of them as within a project. */
  counted: string;
  /** `delivered` when any of its permits was, else `open`. */
  state: string;
  /** Those of its permits that a third ties to the counted one of their project. */
  bridged?: string[];
  /** Of each of its permits that states any floor area, by permit: the counted one may state none. */
  areas: StatedAreas[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function areasOf(s: ThingSummary): StatedAreas[] {
  const stated: StatedAreas['stated'] = [];
  for (const f of s.figures) {
    const area = parseAreaFigure(f.values.figure);
    if (!area || area.use === 'parking') continue;
    stated.push({ side: area.side, use: area.use, squareFeet: f.figures.value, figure: f.id });
  }
  return stated.length === 0 ? [] : [{ permit: s.thing.about.id, changed: areaChanged(s), stated }];
}

/**
 * Every job of floor area and use once, by first permit. A project gives its own part of a job and
 * names the rest under `elsewhere`; here the parts are one. Whoever adds jobs up over projects
 * reads them from this and never from `spaceJobs` itself. Whoever adds them up by kind takes the
 * kinds from all of a job's `permits`: another than the counted one often makes a kind of change that
 * the counted one does not. `items` are the items of every project
 * (others are passed over), `things` the summaries behind them.
 */
export function wholeJobs(
  items: Iterable<DerivedItem>,
  things: ReadonlyMap<string, ThingSummary>
): WholeJob[] {
  const parts: { project: string; job: SpaceJob }[] = [];
  const partOf = new Map<string, number>();
  for (const { event, about, values } of items) {
    if (event !== 'history-project' || values.spaceJobs === undefined) continue;
    for (const job of JSON.parse(values.spaceJobs) as SpaceJob[]) {
      for (const id of job.permits) partOf.set(id, parts.length);
      parts.push({ project: about.id, job });
    }
  }
  const beside = parts.map(() => new Set<number>());
  parts.forEach(({ project, job }, at) => {
    for (const id of job.elsewhere ?? []) {
      const other = partOf.get(id);
      if (other === undefined)
        throw new Error(`wholeJobs: permit ${id} is in no job, but ${project} names it`);
      beside[at].add(other);
      beside[other].add(at);
    }
  });

  const out: WholeJob[] = [];
  const done = new Set<number>();
  for (const at of parts.keys()) {
    if (done.has(at)) continue;
    const reached = new Set([at]);
    for (const i of reached) for (const other of beside[i]) reached.add(other);
    for (const i of reached) done.add(i);
    const own = [...reached].map((i) => parts[i]);
    const permits = own.flatMap(({ job }) => job.permits).sort(cmp);
    const bridged = own.flatMap(({ job }) => job.bridged ?? []).sort(cmp);
    const members = permits.map((id) => things.get(`permit:${id}`)!);
    out.push({
      permits,
      projects: [...new Set(own.map(({ project }) => project))].sort(cmp),
      counted: countedAmong(members).thing.about.id,
      state: own.some(({ job }) => job.state === 'delivered') ? 'delivered' : 'open',
      ...(bridged.length > 0 ? { bridged } : {}),
      areas: members.flatMap(areasOf)
    });
  }
  return out.sort((a, b) => cmp(a.permits[0], b.permits[0]));
}
