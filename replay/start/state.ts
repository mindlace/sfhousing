import { join } from 'node:path';
import { readData } from '../lib/files';
import type { CityState, StartLot, UnderWay } from '../lib/form';
import { lotsOn } from '../lots/facts';
import { projectsUnderWay } from './sizes';
import { startLots, type Undoing } from './undo';

/** The city on a day, as every engine starts from it. */

export const START_FOLDER = 'replay/data/start';

/** Reads no file: the lots, changes, roll and record are what the caller gives. */
export function buildStart(o: Undoing): CityState {
  const lots = startLots(o);
  const rows = new Map(o.lots.map((l) => [l.lot, l]));
  const standing = new Set(lots.map((l) => l.lot));
  const { underWay, counts } = projectsUnderWay(o.day, o.record, (lot) =>
    lotsOn(lot, o.day, rows, o.changes).filter((then) => standing.has(then))
  );
  return {
    day: o.day,
    rollYear: o.rollYear,
    lots,
    underWay,
    counts: { ...counts, lotsNotOnRoll: lots.filter((l) => !l.onRoll).length }
  };
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The committed state of 1 January `year`, its lots and projects in the order of their ids. */
export function readStart(repoRoot: string, year: 2005): CityState {
  const dir = join(repoRoot, START_FOLDER);
  const [head] = readData<Pick<CityState, 'day' | 'rollYear' | 'counts'>>(dir, 'state');
  if (head.day !== `${year}-01-01`) throw new Error(`${START_FOLDER}: holds ${head.day}`);
  return {
    ...head,
    lots: readData<StartLot>(dir, 'lots').sort((a, b) => cmp(a.lot, b.lot)),
    underWay: readData<UnderWay>(dir, 'under-way').sort((a, b) => cmp(a.project.id, b.project.id))
  };
}
