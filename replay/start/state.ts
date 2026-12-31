import { join } from 'node:path';
import type { OfficeOpening } from '../law/office-limit';
import { readData } from '../lib/files';
import type {
  CityState,
  IsoDay,
  JobUnderWay,
  Project,
  StartCounts,
  StartLot,
  UnderWay
} from '../lib/form';
import { cmp } from '../lib/order';
import { lotsOn, type RollRow } from '../lots/facts';
import type { DatedFloor } from '../record/floor';
import { jobsUnderWay, startFloor, type LotFloorSources, type StoodByHand } from './floor';
import { projectsUnderWay } from './sizes';
import { startLots, type Undoing } from './undo';

/** The city on a day, as every engine starts from it. */

export const START_FOLDER = 'replay/data/start';

export interface StartSources extends Undoing {
  floor: DatedFloor;
  /** A later roll than that of the lots, for the buildings that it dates since the day. */
  laterRoll: RollRow[];
  /** What stood on the day by hand (standing.ts); none is known of another day. */
  standing: StoodByHand[];
  /** The balance of the office limit, given the projects under way. */
  office: (underWay: Project[]) => OfficeOpening;
}

/** The lots of the day, and what their floor is read from. */
export function lotFloorSources(o: StartSources): LotFloorSources {
  const { day, record, laterRoll, standing } = o;
  const { lots, codes } = startLots(o);
  const rows = new Map(o.lots.map((l) => [l.lot, l]));
  const stands = new Set(lots.map((l) => l.lot));
  const lotsThen = (lot: string): string[] =>
    lotsOn(lot, day, rows, o.changes).filter((then) => stands.has(then));
  const { shapes, spreads } = o.floor;
  return { day, lots, record, shapes, codes, lotsThen, spreads, laterRoll, standing };
}

/** Reads no file: the lots, changes, roll, record and floor are what the caller gives. */
export function buildStart(o: StartSources): CityState {
  const { day, record, floor: dated } = o;
  const sources = lotFloorSources(o);
  const { lots, lotsThen } = sources;
  const floor = startFloor(sources);
  const { underWay, counts } = projectsUnderWay(day, record, lotsThen, dated);
  const projects = underWay.map((u) => u.project);
  const { jobs, heldBack } = jobsUnderWay(day, record, { dated, lotsThen, underWay: projects });
  return {
    day,
    rollYear: o.rollYear,
    lots: lots.map((lot, i) => ({ ...lot, ...floor.lots[i] })),
    underWay,
    jobsUnderWay: jobs,
    office: o.office(projects),
    counts: {
      ...counts,
      lotsNotOnRoll: lots.filter((l) => !l.onRoll).length,
      floor: {
        ...counts.floor,
        jobs: jobs.filter((j) => j.floor !== null).length,
        jobsHeldBack: heldBack,
        lotsByShape: floor.byShape,
        lotsEstimated: floor.estimated
      }
    }
  };
}

/** What the file of the state holds beside the lots and the work under way. */
interface Head {
  day: IsoDay;
  rollYear: number;
  office: OfficeOpening;
  counts: StartCounts;
}

/** The committed state of 1 January `year`, its lots and projects in the order of their ids. */
export function readStart(repoRoot: string, year: 2005): CityState {
  const dir = join(repoRoot, START_FOLDER);
  const [head] = readData<Head>(dir, 'state');
  if (head.day !== `${year}-01-01`) throw new Error(`${START_FOLDER}: holds ${head.day}`);
  return {
    ...head,
    lots: readData<StartLot>(dir, 'lots').sort((a, b) => cmp(a.lot, b.lot)),
    underWay: readData<UnderWay>(dir, 'under-way').sort((a, b) => cmp(a.project.id, b.project.id)),
    jobsUnderWay: readData<JobUnderWay>(dir, 'jobs-under-way').sort((a, b) =>
      cmp(a.job.id, b.job.id)
    )
  };
}
