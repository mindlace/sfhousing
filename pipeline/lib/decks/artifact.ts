// The locked `bridge-decks` artifact: decks.json (a DeckLine a deck, its ends not yet landed) and
// inputs.json, written by `npm run pipeline -- decks` and read by `build`.
import { z } from 'zod';
import { DECK_PAINTS, DECK_RULES, type Deck } from '../../../src/lib/data/decks-codec.js';
import { rawPath, type Lock } from '../lock.js';

export const DECKS_ID = 'bridge-decks';
export const DECKS_FILES = {
  decks: 'bridge-decks/decks.json',
  inputs: 'bridge-decks/inputs.json'
} as const;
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
    square: z.tuple([z.boolean(), z.boolean()])
  })
);

/** The lines of a decks.json; throws on another shape. */
export function parseDeckLines(json: unknown): DeckLine[] {
  return DeckLines.parse(json);
}

/** The path of the locked decks.json (see rawPath), or null without a bridge-decks entry. */
export function decksFileOf(lock: Lock, rawDir: string, byName: boolean): string | null {
  const entry = lock.sources.find((s) => s.id === DECKS_ID);
  if (!entry) return null;
  const f = entry.files.find((x) => x.name === DECKS_FILES.decks);
  if (!f) throw new Error(`the ${DECKS_ID} lock entry lists no ${DECKS_FILES.decks}`);
  return rawPath(rawDir, f, byName);
}
