import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readThingsManifest, readProjectsManifest } from '../../reference/history/store';
import { hashFiles } from '../../reference/lib/key';
import { dataDir } from '../../reference/lib/store';
import type { Io } from '../cli';
import { WINDOW } from '../lib/days';
import { dataProblems, writeData, type DataManifest } from '../lib/files';
import { eventOf, homesOf, type Thing } from '../lib/form';
import { cmp } from '../lib/order';
import { lockedEntry } from '../lib/sources';
import {
  blockCount,
  FIRST_ROLL,
  siteBefore,
  siteLots,
  withFormerLots,
  type LastSale,
  type LotRow,
  type SiteBefore
} from '../lots/facts';
import { readOutlineAreas, readParcels } from '../lots/parcels';
import { lastSales, rollPages, rollRows, tallyRoll } from '../lots/roll';
import { readRecord } from '../record/read';

const FOLDER = 'replay/data/lots';
const CODE = 'replay/lots';
/** `before` is made from these too. */
const OTHER_CODE = [
  'replay/record/read.ts',
  'replay/commands/lots.ts',
  'replay/lib/form.ts',
  'replay/lib/days.ts',
  'replay/lib/order.ts',
  'reference/lib/csv.ts'
];
const SOURCES = [
  'replay-assessor-roll',
  'datasf-parcel-attrs',
  'datasf-height-bulk',
  'datasf-parcels'
];
/** The rolls committed whole: the start of the replay and its 2015 restart. */
const WHOLE = [2007, 2015];

/** What the files under replay/data/lots/ are made from. */
export function lotsInputs(repoRoot: string) {
  const data = dataDir(repoRoot);
  const code = readdirSync(join(repoRoot, CODE))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => `${CODE}/${name}`);
  return {
    history: {
      things: readThingsManifest(data).key,
      projects: readProjectsManifest(data).key
    },
    sources: SOURCES.map((id) => ({
      id,
      files: lockedEntry(repoRoot, id).files.map((f) => f.sha256)
    })),
    code: hashFiles(repoRoot, [...code, ...OTHER_CODE])
  };
}

/** [] when the committed lots were made from what is committed now. It needs no raw file. */
export function lotsProblems(repoRoot: string): string[] {
  const dir = join(repoRoot, FOLDER);
  const again = 'run npx tsx replay/cli.ts lots';
  const manifest = join(dir, 'manifest.json');
  if (!existsSync(manifest)) return [`${FOLDER}: nothing written; ${again}`];
  const inputs = lotsInputs(repoRoot);
  const made = (JSON.parse(readFileSync(manifest, 'utf8')) as DataManifest).inputs as typeof inputs;
  const { things, projects } = inputs.history;
  if (made.history.things !== things || made.history.projects !== projects) {
    return [`${FOLDER}: made from another history; ${again}`];
  }
  return dataProblems(dir, inputs).map((problem) =>
    problem.endsWith('its inputs changed')
      ? `${FOLDER}: made from other sources or code; ${again}`
      : problem
  );
}

const authorisedInWindow = (thing: Thing): boolean => {
  const day = eventOf(thing, 'authorised')?.when.slice(0, 4);
  return !!day && day >= WINDOW.from.slice(0, 4) && day <= WINDOW.until.slice(0, 4);
};

/** Writes replay/data/lots/ from the raw cache and the committed history. */
export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('lots takes nothing');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const inputs = lotsInputs(repoRoot);
  const { lots, changes, landLotOf } = readParcels(repoRoot);
  const byId = new Map<string, LotRow>(lots.map((l) => [l.lot, l]));
  const buildings = readRecord(repoRoot)
    .projects.flatMap((p) => p.things)
    .filter((t) => t.kind === 'building');

  // Of the years not committed whole, only the rows of the lots a site may be read from are kept:
  // a building's own, its site's, and their former lots.
  const needed = new Set<string>();
  for (const thing of buildings) {
    for (const lot of thing.lots) needed.add(lot);
    for (const lot of siteLots(thing, byId, changes).lots) {
      for (const former of withFormerLots(lot, changes)) needed.add(former);
    }
  }
  const roll = tallyRoll(
    rollPages(repoRoot),
    landLotOf,
    (year, lot) => WHOLE.includes(year) || needed.has(lot)
  );

  const { areas, shared } = readOutlineAreas(repoRoot, (lot) => byId.get(lot)?.standing ?? false);
  const sources = { lots: byId, changes, rolls: roll.rolls, outlines: areas, shared };
  const before: SiteBefore[] = buildings.map((thing) => siteBefore(thing, sources));
  const [early, later] = WHOLE.map((year) => rollRows(roll.rolls.get(year) ?? new Map()));
  // What an engine may know of sales at the start: those before its day, as the first roll has them.
  const sold: LastSale[] = [...lastSales(rollPages(repoRoot), landLotOf, FIRST_ROLL, WINDOW.from)]
    .sort(([a], [b]) => cmp(a, b))
    .map(([lot, day]) => ({ lot, day }));
  writeData(
    join(repoRoot, FOLDER),
    { lots, changes, 'roll-2007': early, 'roll-2015': later, before, 'last-sales': sold },
    inputs
  );

  const sites = new Map(before.map((b) => [b.thing, b]));
  const onCombined = buildings.filter(
    (t) => (homesOf(t) ?? 0) > 0 && authorisedInWindow(t) && sites.get(t.id)!.site.combined
  );
  io.out(`lots ${lots.length}, blocks with a standing lot ${blockCount(lots)}`);
  io.out(`changes ${changes.length}, combined ${changes.filter((c) => c.combined).length}`);
  io.out(`roll rows ${roll.rows}, of parcels not in the parcel file ${roll.unmatched}`);
  io.out(`roll-2007 ${early.length}, roll-2015 ${later.length}`);
  io.out(`lots with a last sale before ${WINDOW.from} ${sold.length}`);
  io.out(
    `before ${before.length}: no roll year ${before.filter((b) => b.rollYear === null).length}, ` +
      `use unknown ${before.filter((b) => b.site.earlierUse === null).length}, ` +
      `area unknown ${before.filter((b) => b.site.lotAreaSqft === null).length}`
  );
  io.out(
    `buildings with homes authorised ${WINDOW.from.slice(0, 4)} to ` +
      `${WINDOW.until.slice(0, 4)} on combined lots ${onCombined.length}`
  );
  return 0;
}
