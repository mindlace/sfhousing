// The locked `bridge-decks` artifact: decks.json (a DeckLine a deck, its ends not yet landed),
// measured.json (MeasuredTops, for V46), unseen.json (UnseenSlab, for the build report; neither is
// served) and inputs.json, written by `npm run pipeline -- decks` and read by `build`. The lock
// entry's upstreamVersion carries 12-hex prefixes of every recorded input, so the stale checks need
// only the locks.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  DECK_PAINTS,
  DECK_RULES,
  type Deck,
  type DeckPaint
} from '../../../src/lib/data/decks-codec.js';
import { DECKS } from '../../decks-config.js';
import { GROUND } from '../../ground-config.js';
import { entryHash } from '../lidar/artifact.js';
import { canonicalJson, rawPath, type Lock, type LockEntry } from '../lock.js';

export const DECKS_ID = 'bridge-decks';
export const DECKS_FILES = {
  decks: 'bridge-decks/decks.json',
  measured: 'bridge-decks/measured.json',
  unseen: 'bridge-decks/unseen.json',
  inputs: 'bridge-decks/inputs.json'
} as const;
/** Inputs the runs of bridge come from: a mismatch stops `build`. */
export const DECKS_GATED = ['overture-roads', 'protomaps-basemap'] as const;
const LIDAR_SOURCE = 'usgs-lidar-sf';
/**
 * Every recorded source; those not gated only warn. usgs-lidar-sf stands for the point cloud its
 * tiles came from and is read from the LiDAR lock; usgs-3dep-13 is the ground where that cloud has
 * no point. Never ground-surface, which is mended with these decks.
 */
const DECKS_RECORDED = [...DECKS_GATED, 'usgs-3dep-13', LIDAR_SOURCE] as const;
/** The centrelines are OpenStreetMap's. */
export const DECKS_LICENSE = 'ODbL-1.0';
export const DECKS_LABEL = 'Bridge decks (USGS 3DEP LiDAR 2023 and OpenStreetMap)';
export const DECKS_HOMEPAGE = 'https://www.usgs.gov/3d-elevation-program';

export type LngLat = [number, number];

/** A deck before its ends are landed. Heights are NAVD88 metres, widths metres to each side. */
export interface DeckLine extends Pick<Deck, 'id' | 'structure' | 'paint' | 'slab' | 'rule'> {
  stations: [lng: number, lat: number, topM: number, leftM: number, rightM: number][];
  /** The road past each end, every 2 m from the end outwards for up to 100 m (the first 2 m past
   *  it), at the height of its own surface; [] where the road stops. */
  approaches: [
    [lng: number, lat: number, topM: number][],
    [lng: number, lat: number, topM: number][]
  ];
  /** The ends that meet another deck or the edge of the map: never carried on. */
  square: [boolean, boolean];
  /** The edge of the map cuts the road past an end: that end is square where the road does not
   *  land. */
  approachAtEdge: [boolean, boolean];
}

const Approach = z.array(z.tuple([z.number(), z.number(), z.number()]));
const DeckLines: z.ZodType<DeckLine[]> = z.array(
  z.strictObject({
    id: z.string().min(1),
    structure: z.string().nullable(),
    paint: z.enum(DECK_PAINTS),
    slab: z.boolean(),
    rule: z.enum(DECK_RULES),
    stations: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()])).min(2),
    approaches: z.tuple([Approach, Approach]),
    square: z.tuple([z.boolean(), z.boolean()]),
    approachAtEdge: z.tuple([z.boolean(), z.boolean()])
  })
);

/** The lines of a decks.json; throws on another shape. */
export function parseDeckLines(json: unknown): DeckLine[] {
  return DeckLines.parse(json);
}

/**
 * One run of measured.json: the highest class 17 surface within 1.5 m of its line, NAVD88 metres,
 * at each station that shows one and lies under no other deck.
 */
export interface MeasuredTops {
  paint: DeckPaint;
  at: [lng: number, lat: number, topM: number][];
}

/**
 * One run of unseen.json: its stations, about 2 m apart, where the slab is over 2 m above the
 * ground and the cloud has nothing within 1 m of its top. The ground is class 2 at the line, else
 * the nearest to it, or the USGS elevation where the cloud has 'no point' at all.
 */
export interface UnseenSlab {
  id: string;
  paint: DeckPaint;
  at: [
    lng: number,
    lat: number,
    topM: number,
    groundM: number,
    why: 'under a deck' | 'no point' | 'not seen'
  ][];
}

const SCHEMA = 'decks/2';
const HINT = 'run npm run pipeline -- decks';

/** Full sha256 hex of every recorded input; 'none' = the source is absent from its lock. */
export interface DecksInputs {
  code: string;
  config: string;
  sources: Record<string, string>;
}

const entryOf = (lock: Lock | null, id: string): LockEntry | undefined =>
  lock?.sources.find((s) => s.id === id);

const sourceHash = (lock: Lock | null, id: string): string =>
  entryHash(entryOf(lock, id)) || 'none';

/** The config is DECKS and the extent of the grid, which cuts the runs. */
export function decksInputsOf(lock: Lock, lidarLock: Lock | null, code: string): DecksInputs {
  const sources: Record<string, string> = {};
  for (const id of DECKS_RECORDED)
    sources[id] = sourceHash(id === LIDAR_SOURCE ? lidarLock : lock, id);
  const config = createHash('sha256')
    .update(canonicalJson({ ...DECKS, grid: GROUND.grid }))
    .digest('hex');
  return { code, config, sources };
}

const prefix = (h: string): string => h.slice(0, 12);

/** 'decks/2 code=<12> config=<12> overture-roads=<12> …' in DECKS_RECORDED order. */
export function decksUpstreamVersion(i: DecksInputs): string {
  const parts = [`code=${prefix(i.code)}`, `config=${prefix(i.config)}`];
  for (const id of DECKS_RECORDED) parts.push(`${id}=${prefix(i.sources[id])}`);
  return `${SCHEMA} ${parts.join(' ')}`;
}

/** The prefixes of decksUpstreamVersion; throws on another format. */
function parseDecksUpstreamVersion(s: string): DecksInputs {
  const [schema, ...fields] = s.split(' ');
  if (schema !== SCHEMA) throw new Error(`${DECKS_ID} upstreamVersion is not ${SCHEMA}: ${s}`);
  const values = new Map<string, string>();
  for (const f of fields) {
    const m = /^([a-z0-9-]+)=([0-9a-f]{12}|none)$/.exec(f);
    if (!m) throw new Error(`${DECKS_ID} upstreamVersion has a bad field '${f}'`);
    values.set(m[1], m[2]);
  }
  const value = (key: string): string => {
    const v = values.get(key);
    if (v === undefined) throw new Error(`${DECKS_ID} upstreamVersion lacks '${key}'`);
    return v;
  };
  return {
    code: value('code'),
    config: value('config'),
    sources: Object.fromEntries(DECKS_RECORDED.map((id) => [id, value(id)]))
  };
}

/**
 * null without a bridge-decks entry or when every DECKS_GATED prefix matches the lock; else one
 * clause per differing gated source, joined by '; ' and ending `: run npm run pipeline -- decks`.
 * Lock-only: needs no raw files.
 */
export function decksLockProblem(lock: Lock): string | null {
  const entry = entryOf(lock, DECKS_ID);
  if (!entry) return null;
  let recorded: DecksInputs;
  try {
    recorded = parseDecksUpstreamVersion(entry.upstreamVersion);
  } catch (e) {
    return `${(e as Error).message}: ${HINT}`;
  }
  const clauses: string[] = [];
  for (const id of DECKS_GATED) {
    const now = prefix(sourceHash(lock, id));
    if (recorded.sources[id] !== now)
      clauses.push(
        `${DECKS_ID} was derived from ${id} ${recorded.sources[id]}, the lock has ${now}`
      );
  }
  return clauses.length ? `${clauses.join('; ')}: ${HINT}` : null;
}

/**
 * One warning each for another USGS elevation, LiDAR lock, code or config, ending `: run npm run
 * pipeline -- decks to refresh`. [] without a bridge-decks entry; a malformed entry is
 * decksLockProblem's to report.
 */
export function decksStaleWarnings(lock: Lock, lidarLock: Lock | null, code: string): string[] {
  const entry = entryOf(lock, DECKS_ID);
  if (!entry) return [];
  let recorded: DecksInputs;
  try {
    recorded = parseDecksUpstreamVersion(entry.upstreamVersion);
  } catch {
    return [];
  }
  const now = decksInputsOf(lock, lidarLock, code);
  const compared: [what: string, was: string, is: string, holder: string][] = [
    ...DECKS_RECORDED.filter((id) => !(DECKS_GATED as readonly string[]).includes(id)).map(
      (id): [string, string, string, string] => [
        id,
        recorded.sources[id],
        now.sources[id],
        id === LIDAR_SOURCE ? 'the LiDAR lock' : 'the lock'
      ]
    ),
    ['decks code', recorded.code, now.code, 'this tree'],
    ['DECKS config', recorded.config, now.config, 'this tree']
  ];
  return compared
    .filter(([, was, is]) => was !== prefix(is))
    .map(
      ([what, was, is, holder]) =>
        `${DECKS_ID} was derived from ${what} ${was}, ${holder} has ${prefix(is)}: ${HINT} to refresh`
    );
}

function lockedFileOf(lock: Lock, rawDir: string, byName: boolean, name: string): string | null {
  const entry = entryOf(lock, DECKS_ID);
  if (!entry) return null;
  const f = entry.files.find((x) => x.name === name);
  if (!f) throw new Error(`the ${DECKS_ID} lock entry lists no ${name}`);
  return rawPath(rawDir, f, byName);
}

/** The path of the locked decks.json (see rawPath), or null without a bridge-decks entry. */
export const decksFileOf = (lock: Lock, rawDir: string, byName: boolean): string | null =>
  lockedFileOf(lock, rawDir, byName, DECKS_FILES.decks);

/** The path of the locked measured.json, as decksFileOf. */
export const decksMeasuredFileOf = (lock: Lock, rawDir: string, byName: boolean): string | null =>
  lockedFileOf(lock, rawDir, byName, DECKS_FILES.measured);

/** The path of the locked unseen.json, as decksFileOf. */
export const decksUnseenFileOf = (lock: Lock, rawDir: string, byName: boolean): string | null =>
  lockedFileOf(lock, rawDir, byName, DECKS_FILES.unseen);
