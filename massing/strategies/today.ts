import type { ParcelRecord } from '../../src/lib/data/parcel';
import { generateForm } from '../../src/lib/generator/forms';
import { fromLngLat } from '../../src/lib/generator/geo';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { candidatesOf } from '../../src/lib/sim/choice/options';
import type { Option } from '../../src/lib/sim/choice/types';
import { cleanSolids } from '../geom/clean';
import { fromFrame, toFrame, type Pt, type Ring } from '../geom/frame';
import { STORY_M, type Solid } from '../geom/massing';
import { area, polygons } from '../geom/rings';
import { rngFor } from '../lib/rng';
import type { Lot } from '../population/types';
import type { Strategy } from './types';

/** Options this much farther than the closest, in log homes, are still among the nearest. */
const NEAR_LOG_HOMES = Math.log(1.1);

/** To the centimetre and never -0, as the pipeline writes a parcel's rings. */
const centimetre = (v: number): number => Math.round(v * 100) / 100 + 0;

/**
 * The lot as the map's parcel record: its rings in EPSG:7131 less the label point, to the
 * centimetre, parts largest first (outer, then its holes), eligible, with nothing on it.
 */
export function parcelRecordOf(lot: Lot): ParcelRecord {
  const parts = polygons(lot.rings)
    .map((rings) => ({ rings, areaM2: area(rings) }))
    .sort((a, b) => b.areaM2 - a.areaM2);
  const local = (p: Pt): [number, number] => {
    const [x, y] = fromFrame(lot.frame, p);
    return [centimetre(x - lot.label7131[0]), centimetre(y - lot.label7131[1])];
  };
  const polygon = parts.flatMap((part) => part.rings.map((ring) => ring.map(local)));
  return {
    id: lot.id,
    polygon,
    labelPoint: [lot.labelLngLat[0], lot.labelLngLat[1]],
    areaM2: lot.areaM2,
    existingUnits: 0,
    existingFloorAreaM2: 0,
    existingHeightM: 0,
    landUse: 'RESIDENT',
    eligible: true,
    neighborhood: lot.neighbourhood
  };
}

/**
 * The options nearest the homes wanted: those whose distance in log homes is within log 1.1 of
 * the closest option's, in the order given.
 */
export function nearestOptions(options: readonly Option[], homes: number): Option[] {
  const distance = (o: Option): number => Math.abs(Math.log(o.homes) - Math.log(homes));
  let closest = Infinity;
  for (const o of options) closest = Math.min(closest, distance(o));
  return options.filter((o) => distance(o) <= closest + NEAR_LOG_HOMES);
}

/**
 * The option today's generator builds on the lot for the homes: of the options `candidatesOf`
 * lists (generator seed `fnv1a32(lot.id)`, as the map passes it), one of the nearest, picked by
 * the strategy's seed. Null when the lot holds no option.
 */
export function chooseOption(lot: Lot, homes: number, seed: number): Option | null {
  const near = nearestOptions(candidatesOf(parcelRecordOf(lot), fnv1a32(lot.id)), homes);
  if (!near.length) return null;
  return near[Math.floor(rngFor('today', seed)() * near.length)];
}

/**
 * Today's generator as the map runs it: the chosen option massed by `generateForm`, its occupied
 * parts as solids (roof accents dropped), footprints from lng/lat back through the label point
 * into the lot's frame, then the shared tidy. It copies no building.
 */
export const today: Strategy = {
  id: 'today',
  version: 1,
  name: "Today's generator",
  run({ lot, homes, seed }) {
    const option = chooseOption(lot, homes, seed);
    if (!option) return null;
    const rec = parcelRecordOf(lot);
    const generated = generateForm(rec, option.form, option.stories, fnv1a32(lot.id));
    if (!generated) return null;
    const toLot = (footprint: [number, number][]): Ring =>
      fromLngLat(footprint, rec.labelPoint).map(([x, y]) =>
        toFrame(lot.frame, [x + lot.label7131[0], y + lot.label7131[1]])
      );
    const solids: Solid[] = generated.building.parts
      .filter((part) => part.role !== 'roof')
      .map((part) => ({
        ring: toLot(part.footprint),
        bottomM: part.baseM,
        topM: part.topM,
        stories: Math.max(1, Math.round((part.topM - part.baseM) / STORY_M))
      }));
    const cleaned = cleanSolids(solids, lot.rings);
    return cleaned.length ? { solids: cleaned, sources: [] } : null;
  }
};
