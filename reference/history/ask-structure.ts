import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import { readBucket } from '../lib/store';
import type { Ask } from '../group/jev';
import { readAnswers } from '../group/judgments';
import { askWanted, parseAskArgs } from './ask';
import { loadThings } from './load';
import {
  chosenStructureBar,
  NEW_STRUCTURE_QUESTION,
  newStructureItems,
  newStructureWanted,
  readHandReadStructure,
  readNewStructure,
  structureBars,
  writeNewStructure,
  type NewStructureWanted
} from './new-structure';
import { thingsDir } from './output';
import { readHistoryRules, type NewStructureTable } from './rules';
import { sampleKeys } from './show';
import { readThingsManifest } from './store';

const ASK = 'history structure ask';
const NO_KEY = `no key: run jev with-key -- npx tsx reference/cli.ts ${ASK}`;
const ASK_USAGE = `usage: npx tsx reference/cli.ts ${ASK} [--dry-run] [--concurrency <n>]`;
const KNOWN_USAGE =
  'usage: npx tsx reference/cli.ts history structure known [--sample [--seed <n>]]';

/** The seed `history structure known --sample` draws with when none is given. */
export const STRUCTURE_SEED = 20261215;
/** The bands of chance the sample draws from, as [low, high), the last closed. */
export const STRUCTURE_BANDS: { name: string; low: number; high: number }[] = [
  { name: '[0,0.2)', low: 0, high: 0.2 },
  { name: '[0.2,0.5)', low: 0.2, high: 0.5 },
  { name: '[0.5,0.8)', low: 0.5, high: 0.8 },
  { name: '[0.8,1]', low: 0.8, high: 1.000001 }
];
export const STRUCTURE_PER_BAND = 10;
/** The hand-read cases, not unsure, a bar is set against. */
export const HAND_READ_WANTED = 30;

/** The committed history's thing and figure items: what the set is asked of. */
function committedItems(dataDir: string): {
  thingItems: DerivedItem[];
  figureItems: DerivedItem[];
} {
  const m = readThingsManifest(dataDir);
  const read = (folder: 'things' | 'figures'): DerivedItem[] =>
    m.files[folder].flatMap(
      (entry) => readBucket(join(thingsDir(dataDir), folder), entry) as DerivedItem[]
    );
  return { thingItems: read('things'), figureItems: read('figures') };
}

/** The table and every request, asked of the committed history and the evidence. */
function load(
  repoRoot: string,
  dataDir: string
): { table: NewStructureTable; wanted: NewStructureWanted[] } {
  const table = readHistoryRules(repoRoot).newStructure;
  const { thingItems, figureItems } = committedItems(dataDir);
  const { index, things } = loadThings(dataDir);
  return { table, wanted: newStructureWanted({ index, things, thingItems, figureItems, table }) };
}

const lotsIn = (wanted: NewStructureWanted[]): number =>
  new Set(wanted.flatMap((w) => w.lots)).size;

/**
 * `history structure ask`: asks, of every alteration in the new-structure set of the committed
 * history, whether it puts up a new structure, for each request with no stored answer
 * (`reference/data/new-structure/`), as `history ask` does. 0 ran, 1 the service failed or a
 * request was refused, 2 could not run.
 */
export async function structureAskCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  env: Record<string, string | undefined>;
  today: string;
  ask?: Ask;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  try {
    const args = parseAskArgs(o.args, ASK, ASK_USAGE);
    const { table, wanted } = load(o.repoRoot, o.dataDir);
    const have = new Map<string, DerivedItem[]>();
    for (const [hash, item] of readNewStructure(o.dataDir)) have.set(hash, [item]);
    return await askWanted({
      args,
      wanted,
      have,
      read: (w, reply, long) =>
        newStructureItems(
          w,
          readAnswers(reply, w.request)[NEW_STRUCTURE_QUESTION],
          table,
          o.today,
          long
        ),
      write: (items) => writeNewStructure(o.dataDir, items),
      tail: ` lots ${lotsIn(wanted)}`,
      noKey: NO_KEY,
      env: o.env,
      ask: o.ask,
      out: o.out,
      err: o.err
    });
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

/**
 * `history structure known`: the hand-read alterations against the answers at each bar, those
 * with no answer, and the chosen bar (none while no hand-read conversion is answered). Exit 1 when
 * a hand-read case has no answer or fewer than `HAND_READ_WANTED` are not unsure.
 * `--sample [--seed <n>]` prints up to ten answered alterations from each band of chance, drawn
 * by `sampleKeys`.
 */
export function structureKnownCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    let sample = false;
    let seed = STRUCTURE_SEED;
    let seeded = false;
    for (let i = 0; i < o.args.length; i++) {
      const a = o.args[i];
      if (a === '--sample') sample = true;
      else if (a === '--seed') {
        const v = o.args[++i];
        if (v === undefined || !/^\d+$/.test(v))
          throw new CannotRun(`--seed takes a whole number\n${KNOWN_USAGE}`);
        seed = Number(v);
        seeded = true;
      } else throw new CannotRun(`history structure known does not take ${a}\n${KNOWN_USAGE}`);
    }
    if (seeded && !sample) throw new CannotRun(`--seed goes with --sample\n${KNOWN_USAGE}`);
    const { wanted } = load(o.repoRoot, o.dataDir);
    const stored = readNewStructure(o.dataDir);
    const chance = new Map<string, number>();
    for (const w of wanted) {
      const a = stored.get(w.hash);
      if (a) chance.set(w.thing, a.figures.newStructure);
    }
    if (sample) {
      const byThing = new Map(wanted.map((w) => [w.thing, w]));
      for (const band of STRUCTURE_BANDS) {
        const keys = [...chance].filter(([, c]) => c >= band.low && c < band.high).map(([k]) => k);
        for (const k of sampleKeys(keys, STRUCTURE_PER_BAND, String(seed)).sort()) {
          const w = byThing.get(k)!;
          o.out(
            `${band.name} ${k} chance ${chance.get(k)!.toFixed(3)}` +
              ` gain ${w.gain} lots ${w.lots.join(',')}`
          );
        }
      }
      return 0;
    }
    const hand = readHandReadStructure(o.repoRoot);
    const count = (r: string): number => hand.filter((c) => c.newStructure === r).length;
    o.out(
      `hand-read ${hand.length} yes ${count('yes')} no ${count('no')} unsure ${count('unsure')}`
    );
    const read = hand.length - count('unsure');
    o.out(`hand-read not unsure ${read} of ${HAND_READ_WANTED} wanted`);
    o.out(`alterations answered ${chance.size} of ${wanted.length}`);
    const rows = structureBars(chance, hand);
    for (const r of rows)
      o.out(
        `bar ${r.bar} drawn new ${r.drawnNew} hand no drawn new ${r.handNoDrawnNew}` +
          ` hand yes not drawn ${r.handYesNotDrawn}`
      );
    const unmatched = hand.filter((c) => !chance.has(c.thing));
    o.out(`unmatched ${unmatched.length}`);
    for (const c of unmatched) o.out(`unmatched ${c.thing} (${c.newStructure})`);
    // With no hand-read conversion answered there is no bar (chosenStructureBar gives null).
    o.out(`chosen bar ${chosenStructureBar(rows) ?? 'none'}`);
    return unmatched.length > 0 || read < HAND_READ_WANTED ? 1 : 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
