// `npx tsx scripts/decks-diff.ts <before> <after> [--json]`: what differs between the bridge decks
// and the ground of two datasets, each a folder with decks.bin and ground.bin. Decks are matched by
// place, as their ids' '#' numbers move. A report, never a gate: exit 0, or 2 when it cannot run.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DECKS } from '../pipeline/decks-config';
import type { LngLat } from '../pipeline/lib/decks/artifact';
import {
  alongOf,
  eastNorthM,
  EdgeIndex,
  metresApart,
  pointAt
} from '../pipeline/lib/decks/polyline';
import { gridBounds } from '../pipeline/lib/ground/terrain';
import { DECKS_BIN, readDecksBin } from '../pipeline/steps/deck-files';
import { GROUND_BIN, readGroundBin } from '../pipeline/steps/ground-files';
import type { Deck, DeckEnd, DeckPaint } from '../src/lib/data/decks-codec';
import type { GroundGrid } from '../src/lib/data/ground-codec';

export interface DecksDiff {
  /** Ends with none of the same sort and paint within 2 m on the other side. One that moved along
   *  its road is one row, at its place before. */
  ends: { at: LngLat; paint: DeckPaint; before: DeckEnd | null; after: DeckEnd | null }[];
  /** Stretches whose top moved over 0.05 m or a side over 0.3 m, by the most each moved: up and
   *  outwards are positive. */
  moved: { from: LngLat; to: LngLat; paint: DeckPaint; topM: number; sideM: number }[];
  /** Metres of deck that only one of the two has. */
  goneM: number;
  addedM: number;
}

/** A deck or an end this near is the same one. */
const SAME_M = 2;
/** SAME_M in degrees, with room to spare: a degree of longitude is about 88 km here. */
const SAME_DEGREES = 3e-5;
/** An end follows its road for as far as an approach is known. */
const END_MOVES_M = DECKS.approachM + SAME_M;
const TOP_M = 0.05;
const SIDE_M = 0.3;
/** Heights and widths are stored as 32 bit floats: 5.3 less 5 is a hair over 0.3. */
const HAIR_M = 1e-4;
/** Decks are compared this often along them. */
const SAMPLE_M = 1;
/** Two decks with less than this cosine between them cross. */
const PARALLEL = 0.85;
/** A place this far past a deck's end is not on it. */
const PAST_END_M = 0.1;

type Sides = Pick<Deck, 'topM' | 'leftM' | 'rightM'>;
/** A deck at one place: its direction (metres east and north), height and sides. */
interface Section {
  along: [east: number, north: number];
  topM: number;
  leftM: number;
  rightM: number;
}

const lineOf = (deck: Deck): LngLat[] =>
  Array.from(deck.lng, (lng, i): LngLat => [lng, deck.lat[i]]);

function sectionAt(deck: Deck, i: number, share: number): Section {
  const between = (key: keyof Sides) =>
    deck[key][i - 1] + share * (deck[key][i] - deck[key][i - 1]);
  const along = eastNorthM([deck.lng[i - 1], deck.lat[i - 1]], [deck.lng[i], deck.lat[i]]);
  return { along, topM: between('topM'), leftM: between('leftM'), rightM: between('rightM') };
}

/** The other's section at a deck's place, seen in the deck's own direction. */
class OtherDecks {
  private readonly edges = new EdgeIndex<{ deck: Deck; i: number }>();

  constructor(decks: readonly Deck[]) {
    for (const deck of decks) {
      const line = lineOf(deck);
      for (let i = 1; i < line.length; i++) this.edges.add([line[i - 1], line[i]], { deck, i });
    }
  }

  /** Of the decks of one paint that run along here, the one most like `own`; null with none. */
  at(place: LngLat, paint: DeckPaint, own: Section): Section | null {
    let best: Section | null = null;
    let least = Infinity;
    for (const { from, to, of } of this.edges.near(place, place, SAME_DEGREES)) {
      const { deck, i } = of;
      if (deck.paint !== paint) continue;
      const [ax, ay] = eastNorthM(place, from);
      const [bx, by] = eastNorthM(place, to);
      const [dx, dy] = [bx - ax, by - ay];
      const lengthM = Math.hypot(dx, dy);
      if (lengthM === 0) continue;
      const straight = -(ax * dx + ay * dy) / lengthM ** 2;
      const share = Math.min(1, Math.max(0, straight));
      const pastM = Math.abs(straight - share) * lengthM;
      const isEnd = straight < 0 ? i === 1 : i === deck.lng.length - 1;
      const awayM = Math.hypot(ax + share * dx, ay + share * dy);
      if (awayM > SAME_M || (isEnd && pastM > PAST_END_M)) continue;
      const cosine = (dx * own.along[0] + dy * own.along[1]) / (lengthM * Math.hypot(...own.along));
      if (Math.abs(cosine) < PARALLEL) continue;
      const found = sectionAt(deck, i, share);
      if (cosine < 0) [found.leftM, found.rightM] = [found.rightM, found.leftM];
      const widerM = Math.max(
        Math.abs(found.leftM - own.leftM),
        Math.abs(found.rightM - own.rightM)
      );
      // the widths tell two apart that meet at one height
      const unlike = Math.hypot(awayM, found.topM - own.topM) + widerM / 10;
      if (unlike < least) [best, least] = [found, unlike];
    }
    return best;
  }
}

/** Never -0. */
const rounded = (v: number, places: number): number =>
  Math.round(v * 10 ** places) / 10 ** places + 0;
const further = (a: number, b: number): number => (Math.abs(b) > Math.abs(a) ? b : a);

/** Where the decks of one side moved in the other, and the metres that the other lacks. */
function compared(
  decks: readonly Deck[],
  others: readonly Deck[]
): { moved: DecksDiff['moved']; missingM: number } {
  const index = new OtherDecks(others);
  const moved: DecksDiff['moved'] = [];
  let missingM = 0;
  for (const deck of decks) {
    const line = lineOf(deck);
    const alongM = alongOf(line);
    const steps = Math.max(1, Math.ceil(alongM.at(-1)! / SAMPLE_M));
    const stepM = alongM.at(-1)! / steps;
    let stretch: DecksDiff['moved'][number] | null = null;
    let i = 1;
    for (let step = 0; step < steps; step++) {
      const m = (step + 0.5) * stepM;
      while (i < line.length - 1 && alongM[i] < m) i++;
      const own = sectionAt(deck, i, (m - alongM[i - 1]) / (alongM[i] - alongM[i - 1]));
      const other = index.at(pointAt(line, alongM, m), deck.paint, own);
      if (!other) missingM += stepM;
      const topM = other ? other.topM - own.topM : 0;
      const sideM = other ? further(other.leftM - own.leftM, other.rightM - own.rightM) : 0;
      if (Math.abs(topM) <= TOP_M + HAIR_M && Math.abs(sideM) <= SIDE_M + HAIR_M) {
        stretch = null;
        continue;
      }
      if (!stretch) {
        const from = pointAt(line, alongM, step * stepM);
        stretch = { from, to: from, paint: deck.paint, topM: 0, sideM: 0 };
        moved.push(stretch);
      }
      stretch.to = pointAt(line, alongM, (step + 1) * stepM);
      stretch.topM = further(stretch.topM, topM);
      stretch.sideM = further(stretch.sideM, sideM);
    }
  }
  return {
    moved: moved.map((s) => ({ ...s, topM: rounded(s.topM, 2), sideM: rounded(s.sideM, 2) })),
    missingM: rounded(missingM, 1)
  };
}

interface EndAt {
  at: LngLat;
  paint: DeckPaint;
  sort: DeckEnd;
}

const endsOf = (decks: readonly Deck[]): EndAt[] =>
  decks.flatMap(({ lng, lat, paint, ends }) => [
    { at: [lng[0], lat[0]] as LngLat, paint, sort: ends[0] },
    { at: [lng.at(-1)!, lat.at(-1)!] as LngLat, paint, sort: ends[1] }
  ]);

/** The ends that are not the same on both sides: each is matched with one other at most. */
function endsDiff(before: readonly Deck[], after: readonly Deck[]): DecksDiff['ends'] {
  const [ours, theirs] = [endsOf(before), endsOf(after)];
  const partnerOf = new Map<EndAt, EndAt>();
  const taken = new Set<EndAt>();
  /** Pairs what is left of both, the nearest first. */
  const pairUp = (withinM: number, holds: (a: EndAt, b: EndAt) => boolean) => {
    const free = theirs.filter((b) => !taken.has(b));
    ours
      .filter((a) => !partnerOf.has(a))
      .flatMap((a) =>
        free
          .filter((b) => a.paint === b.paint && holds(a, b))
          .map((b) => ({ a, b, apartM: metresApart(a.at, b.at) }))
          .filter(({ apartM }) => apartM <= withinM)
      )
      .sort((x, y) => x.apartM - y.apartM)
      .forEach(({ a, b }) => {
        if (partnerOf.has(a) || taken.has(b)) return;
        partnerOf.set(a, b);
        taken.add(b);
      });
  };
  pairUp(SAME_M, (a, b) => a.sort === b.sort);
  const same = new Set(partnerOf.keys());
  pairUp(END_MOVES_M, () => true);
  return [
    ...ours
      .filter((a) => !same.has(a))
      .map((a) => ({
        ...{ at: a.at, paint: a.paint },
        ...{ before: a.sort, after: partnerOf.get(a)?.sort ?? null }
      })),
    ...theirs
      .filter((b) => !taken.has(b))
      .map(({ at, paint, sort }) => ({ at, paint, before: null, after: sort }))
  ];
}

export function decksDiff(before: readonly Deck[], after: readonly Deck[]): DecksDiff {
  const { moved, missingM } = compared(before, after);
  const addedM = compared(after, before).missingM;
  return { ends: endsDiff(before, after), moved, goneM: missingM, addedM };
}

/** Samples over 0.1 m apart; they are kept in decimetres. */
const GROUND_DM = 1;
const GROUP_SAMPLES = 4;

export interface GroundDiff {
  samples: number;
  /** Those that touch, the largest first: at the sample that moved the most, and by how much. */
  groups: { at: LngLat; samples: number; mostM: number }[];
}

export function groundDiff(before: GroundGrid, after: GroundGrid): GroundDiff {
  const { x0, y0, width, height } = before;
  if (x0 !== after.x0 || y0 !== after.y0 || width !== after.width || height !== after.height)
    throw new Error('the two ground grids are of other places');
  const byDm = (i: number) => after.dm[i] - before.dm[i];
  const differ = new Set<number>();
  for (let i = 0; i < before.dm.length; i++) if (Math.abs(byDm(i)) > GROUND_DM) differ.add(i);
  const samples = differ.size;
  const groups: GroundDiff['groups'] = [];
  for (const first of differ) {
    const group = [first];
    differ.delete(first);
    for (const i of group) {
      const [x, y] = [i % width, Math.floor(i / width)];
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++)
        for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column++) {
          const near = row * width + column;
          if (differ.delete(near)) group.push(near);
        }
    }
    if (group.length < GROUP_SAMPLES) continue;
    const most = group.reduce((a, b) => (Math.abs(byDm(b)) > Math.abs(byDm(a)) ? b : a));
    const [x, y] = [x0 + (most % width), y0 + Math.floor(most / width)];
    const [west, south, east, north] = gridBounds({ x0: x, y0: y, width: 1, height: 1 });
    const at: LngLat = [(west + east) / 2, (south + north) / 2];
    groups.push({ at, samples: group.length, mostM: byDm(most) / 10 });
  }
  return { samples, groups: groups.sort((a, b) => b.samples - a.samples) };
}

const placeText = ([lng, lat]: LngLat): string => `${lng.toFixed(5)}, ${lat.toFixed(5)}`;
const signed = (m: number, places: number): string => `${m > 0 ? '+' : ''}${m.toFixed(places)} m`;

export function formatDiff(decks: DecksDiff, ground: GroundDiff): string {
  const metres = ({ from, to }: DecksDiff['moved'][number]) => Math.round(metresApart(from, to));
  return [
    `${decks.ends.length} ends differ`,
    ...decks.ends.map(
      (e) => `  ${placeText(e.at)}  ${e.paint}  ${e.before ?? 'none'} -> ${e.after ?? 'none'}`
    ),
    `${decks.moved.length} stretches moved`,
    ...decks.moved.map(
      (s) =>
        `  ${placeText(s.from)} to ${placeText(s.to)}  ${s.paint}  ${metres(s)} m long  ` +
        `top ${signed(s.topM, 2)}, side ${signed(s.sideM, 2)}`
    ),
    `${Math.round(decks.goneM)} m gone, ${Math.round(decks.addedM)} m added`,
    `${ground.samples} ground samples differ by over 0.1 m, ` +
      `${ground.groups.length} groups of ${GROUP_SAMPLES} or more`,
    ...ground.groups.map(
      (g) => `  ${placeText(g.at)}  ${g.samples} samples, up to ${signed(g.mostM, 1)}`
    )
  ].join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const folders = argv.filter((a) => !a.startsWith('--'));
  if (folders.length !== 2 || argv.some((a) => a.startsWith('--') && a !== '--json')) {
    console.error('usage: decks-diff.ts <before> <after> [--json]');
    return 2;
  }
  const missing = folders
    .flatMap((folder) => [join(folder, DECKS_BIN), join(folder, GROUND_BIN)])
    .filter((file) => !existsSync(file));
  if (missing.length > 0) {
    console.error(`decks-diff: no ${missing.join(', no ')}`);
    return 2;
  }
  try {
    const [before, after] = folders;
    const decks = decksDiff(
      await readDecksBin(join(before, DECKS_BIN)),
      await readDecksBin(join(after, DECKS_BIN))
    );
    const ground = groundDiff(
      await readGroundBin(join(before, GROUND_BIN)),
      await readGroundBin(join(after, GROUND_BIN))
    );
    console.log(
      argv.includes('--json') ? JSON.stringify({ ...decks, ground }) : formatDiff(decks, ground)
    );
    return 0;
  } catch (error) {
    console.error(`decks-diff: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then((code) => process.exit(code));
