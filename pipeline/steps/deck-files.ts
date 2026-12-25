// decks.bin of `build`: the locked bridge decks with their ends landed on the locked ground, and
// what V46 (check.ts) and the build report say of them.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { PMTiles } from 'pmtiles';
import { inflateRawBody } from '../../src/lib/data/column-file';
import {
  DECK_ENDS,
  DECK_PAINTS,
  DECK_RULES,
  decodeDecks,
  encodeDecks,
  type Deck
} from '../../src/lib/data/decks-codec';
import type { GroundGrid } from '../../src/lib/data/ground-codec';
import {
  DECKS_ID,
  parseDeckLines,
  type LngLat,
  type MeasuredTops,
  type UnseenSlab
} from '../lib/decks/artifact';
import { basemapBridges } from '../lib/decks/basemap-bridges';
import { landDecks } from '../lib/decks/land';
import { alongOf, type Box } from '../lib/decks/polyline';
import { bridgeRuns } from '../lib/decks/runs';
import { GROUND_ID } from '../lib/ground/artifact';
import { gridBounds, gridTiles } from '../lib/ground/terrain';
import { NodeFileSource } from '../lib/pmtiles-file';
import type { RoadSegment } from '../sources/overture-roads';
import {
  bridgeCounts,
  EXCUSED_BRIDGES,
  lowCrossings,
  measuredCounts,
  movedCounts,
  notSeenStretches,
  unseenCounts,
  workedOutLongest
} from './deck-checks';
import { readGroundBin } from './ground-files';

export const DECKS_BIN = 'decks.bin';
/** The golden dump of decks.bin. */
export const DECKS_DUMP = 'decks.json';

export const readDecksBin = async (file: string): Promise<Deck[]> =>
  decodeDecks(await inflateRawBody(new Uint8Array(readFileSync(file))));

/** The basemap's zoom with every bridge. */
const BRIDGE_Z = 15;

/** What V46 cannot judge, by place, for the build report. */
export interface DeckLists {
  workedOutLongest: ReturnType<typeof workedOutLongest>;
  notSeen: ReturnType<typeof notSeenStretches>;
  lowCrossings: ReturnType<typeof lowCrossings>;
}

/** Decks and metres by rule, paint and end; a deck's length counts half to each of its ends. */
function sizeCounts(decks: readonly Deck[]): Record<string, number> {
  const metres = new Map(
    decks.map((d) => [d, alongOf(Array.from(d.lng, (lng, i): LngLat => [lng, d.lat[i]])).at(-1)!])
  );
  const total = (some: readonly Deck[]) => some.reduce((sum, d) => sum + metres.get(d)!, 0);
  const counts: Record<string, number> = {
    'decks.count': decks.length,
    'decks.stations': decks.reduce((sum, d) => sum + d.lng.length, 0),
    'decks.metres': Math.round(total(decks))
  };
  for (const end of DECK_ENDS) {
    const ends = [0, 1].map((k) => decks.filter((d) => d.ends[k] === end));
    counts[`decks.ends.${end}`] = ends.flat().length;
    counts[`decks.ends.${end}_m`] = Math.round(total(ends.flat()) / 2);
  }
  const by = (key: string, some: readonly Deck[]) => {
    counts[key] = some.length;
    counts[`${key}_m`] = Math.round(total(some));
  };
  for (const rule of DECK_RULES)
    by(
      `decks.rule.${rule}`,
      decks.filter((d) => d.rule === rule)
    );
  for (const paint of DECK_PAINTS)
    by(
      `decks.paint.${paint}`,
      decks.filter((d) => d.paint === paint)
    );
  return counts;
}

async function archiveBounds(file: string): Promise<Box> {
  const h = await new PMTiles(new NodeFileSource(file)).getHeader();
  return [h.minLon, h.minLat, h.maxLon, h.maxLat];
}

/** The ground grid's tiles that the basemap lacks: `basemapBridges` passes over them in silence. */
async function tilesMissing(file: string, ground: GroundGrid): Promise<number> {
  const archive = new PMTiles(new NodeFileSource(file));
  let missing = 0;
  for (const [x, y] of gridTiles(ground)) if (!(await archive.getZxy(BRIDGE_Z, x, y))) missing++;
  return missing;
}

/**
 * Lands the artifact's lines (`decksFile`) on the locked ground, writes DECKS_BIN, encodeDecks'
 * bytes raw-deflated, into outDir, and counts and lists what is in it. Without either artifact
 * nothing is written, and a live build counts `decks.absent`. `live` also holds the bridges to
 * EXCUSED_BRIDGES, looks at all of them on the ground grid, as the map takes them all off the
 * ground (a fixture stops at the archive's bounds: the mini has a bridge with no deck past them),
 * and adds `decks.bytes`, which can vary between zlib builds and would move the fixture report.
 */
export async function writeDeckFiles(a: {
  decksFile: string | null;
  /** The artifact's measured.json and unseen.json. */
  measuredFile: string | null;
  unseenFile: string | null;
  /** The locked basemap, which the dataset serves as it is. */
  basemapFile: string;
  /** Overture's roads, for what the bridges cross; [] without them. */
  roads: readonly RoadSegment[];
  groundFile: string | null;
  outDir: string;
  live: boolean;
}): Promise<{
  written: boolean;
  counts: Record<string, number>;
  warnings: string[];
  lists: DeckLists | null;
}> {
  const without = (id: string) => ({
    written: false,
    counts: a.live ? { 'decks.absent': 1 } : ({} as Record<string, number>),
    warnings: [`no ${id} artifact: ${DECKS_BIN} not written`],
    lists: null
  });
  if (!a.decksFile) return without(DECKS_ID);
  if (!a.groundFile) return without(GROUND_ID);
  const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
  const ground = await readGroundBin(a.groundFile);
  const landed = landDecks(parseDeckLines(readJson(a.decksFile)), ground);
  const file = join(a.outDir, DECKS_BIN);
  const bytes = deflateRawSync(encodeDecks(landed), { level: 9 });
  writeFileSync(file, bytes);

  const decks = await readDecksBin(file);
  const measured = a.measuredFile ? (readJson(a.measuredFile) as MeasuredTops[]) : [];
  const unseen = a.unseenFile ? (readJson(a.unseenFile) as UnseenSlab[]) : [];
  const bridges = await basemapBridges(a.basemapFile);
  const boxes = [gridBounds(ground), ...(a.live ? [] : [await archiveBounds(a.basemapFile)])];
  const counts: Record<string, number> = {
    ...sizeCounts(decks),
    ...bridgeCounts(bridges, decks, boxes, a.live ? EXCUSED_BRIDGES : []),
    'decks.basemap_tiles_missing': await tilesMissing(a.basemapFile, ground),
    ...measuredCounts(measured, decks),
    ...movedCounts(measured, decks),
    ...unseenCounts(unseen)
  };
  if (a.live) counts['decks.bytes'] = bytes.length;
  const lists = {
    workedOutLongest: workedOutLongest(decks),
    notSeen: notSeenStretches(unseen),
    lowCrossings: lowCrossings(bridgeRuns(a.roads, bridges), decks, ground)
  };
  return { written: true, counts, warnings: [], lists };
}

/** The decks of a dataset's DECKS_BIN, a JSON line each, heights and widths in whole decimetres. */
export async function formatDecksDump(outDir: string): Promise<string> {
  const decks = await readDecksBin(join(outDir, DECKS_BIN));
  const metres = (column: Float32Array) => Array.from(column, (v) => Math.round(v * 10) / 10);
  return decks
    .map(
      (d) =>
        JSON.stringify({
          ...d,
          lng: Array.from(d.lng),
          lat: Array.from(d.lat),
          topM: metres(d.topM),
          leftM: metres(d.leftM),
          rightM: metres(d.rightM)
        }) + '\n'
    )
    .join('');
}
