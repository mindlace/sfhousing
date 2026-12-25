// What V46 (check.ts) counts of the landed decks, and the build report's lists of what it cannot
// judge. Not in lib/decks: a change here leaves the locked bridge-decks artifact current.
import type { Deck, DeckPaint } from '../../src/lib/data/decks-codec';
import { groundAt, type GroundGrid } from '../../src/lib/data/ground-codec';
import { DECKS } from '../decks-config';
import type { LngLat, MeasuredTops, UnseenSlab } from '../lib/decks/artifact';
import type { BasemapBridge } from '../lib/decks/basemap-bridges';
import {
  alongOf,
  distanceToLineM,
  eastNorthM,
  EdgeIndex,
  isInside,
  metresApart,
  pointAt,
  type Box
} from '../lib/decks/polyline';
import type { BridgeRun } from '../lib/decks/runs';

export const DECK_GROUPS = ['road', 'path', 'rail'] as const;
export type DeckGroup = (typeof DECK_GROUPS)[number];
export const groupOf = (paint: DeckPaint): DeckGroup =>
  paint === 'path' || paint === 'rail' ? paint : 'road';

/** A bridge is read this often. */
const BRIDGE_POINT_M = 5;
/**
 * It has a deck when one of its group is this near: enough for the tiles' own rounding, and less
 * than the way to the next track, ramp or carriageway, which must not stand for it.
 */
const DECK_WITHIN_M = 2;
/** Decks this near a measured place are at it: `measured.json` is read this far from its line. */
const AT_PLACE_M = 1.5;
/** A deck with fewer measured places of its own than this is not judged by itself. */
export const JUDGED_PLACES = 5;
/**
 * How far a deck may be from the LiDAR's top. A path beside a road takes the roadway's height and
 * its own surface is a kerb higher: 99% of the measured paths lie from 0.23 m under their deck to
 * 0.60 over it, so a path moved by 2 m is off by 1.4 m or more.
 */
export const DECK_OFF_M: Record<DeckGroup, number> = { road: 0.5, path: 0.75, rail: 0.5 };
/** Heights are stored in decimetres as floats: a hair over, so that just 0.5 m is not more. */
const ROUNDING_M = 1e-4;

const isOff = (topM: number, deckM: number, group: DeckGroup): boolean =>
  Math.abs(topM - deckM) > DECK_OFF_M[group] + ROUNDING_M;

/** Bridges of the basemap with no deck of their group, by ruling. */
export interface ExcusedBridge {
  name: string;
  paint: DeckPaint;
  line: readonly LngLat[];
  why: string;
}
/** How far from an entry's line it holds: tiles hold places to a quarter of a metre. */
const EXCUSED_WITHIN_M = 1;

/** Held to live builds only. V46 fails an entry that is no longer needed. */
export const EXCUSED_BRIDGES: readonly ExcusedBridge[] = [
  {
    name: 'busway under the freeway',
    paint: 'path',
    line: [
      [-122.3944518, 37.7839224],
      [-122.395345, 37.7831953]
    ],
    why: 'the LiDAR sees only the freeway above'
  },
  {
    name: 'busway into a ramp',
    paint: 'path',
    line: [
      [-122.3929605, 37.7851159],
      [-122.3931777, 37.7850777],
      [-122.3934755, 37.7850353]
    ],
    why: 'it runs into a ramp, whose deck stands for both'
  }
];

const lineOf = (deck: Deck): LngLat[] => Array.from(deck.lng, (lng, i) => [lng, deck.lat[i]]);
const lengthOf = (line: readonly LngLat[]): number => alongOf(line).at(-1)!;

interface DeckAt {
  deck: Deck;
  distanceM: number;
  /** The deck's top at its nearest place. */
  topM: number;
}

/** The decks by place. */
class DeckIndex {
  private readonly edges = new EdgeIndex<{ deck: Deck; i: number }>();

  constructor(decks: readonly Deck[]) {
    for (const deck of decks) {
      const line = lineOf(deck);
      for (let i = 1; i < line.length; i++) this.edges.add([line[i - 1], line[i]], { deck, i });
    }
  }

  /** Each deck that passes a test and comes within `withinM` of a place, the nearest first. */
  near(at: LngLat, withinM: number, holds: (deck: Deck) => boolean): DeckAt[] {
    const found = new Map<Deck, DeckAt>();
    // At least that far in latitude, and in longitude, where a degree is shorter.
    for (const { from, to, of } of this.edges.near(at, at, (2 * withinM) / 110_000)) {
      const { deck, i } = of;
      if (!holds(deck)) continue;
      const [ax, ay] = eastNorthM(at, from);
      const [bx, by] = eastNorthM(at, to);
      const [dx, dy] = [bx - ax, by - ay];
      const squared = dx * dx + dy * dy;
      const share = squared && Math.min(1, Math.max(0, -(ax * dx + ay * dy) / squared));
      const distanceM = Math.hypot(ax + share * dx, ay + share * dy);
      if (distanceM > withinM || distanceM >= (found.get(deck)?.distanceM ?? Infinity)) continue;
      const topM = deck.topM[i - 1] + share * (deck.topM[i] - deck.topM[i - 1]);
      found.set(deck, { deck, distanceM, topM });
    }
    return [...found.values()].sort((a, b) => a.distanceM - b.distanceM);
  }
}

/** A stretch counts for at least a metre, so that none is lost in rounding. */
const wholeMetres = (m: number): number => Math.max(1, Math.round(m));

/**
 * `decks.bridges` and `decks.bridges_m`, the basemap's flagged bridges read every BRIDGE_POINT_M
 * inside all the `boxes`; `decks.no_deck.<paint>.<lng>,<lat>`, the metres of each stretch with no
 * deck of its group, by its middle; `decks.excused.<name>`, the metres each entry of `excused`
 * stands for, 0 when it is not needed.
 */
export function bridgeCounts(
  bridges: readonly BasemapBridge[],
  decks: readonly Deck[],
  boxes: readonly Box[],
  excused: readonly ExcusedBridge[]
): Record<string, number> {
  const index = new DeckIndex(decks);
  const missing = new Map<string, number>();
  const excusedM = new Map(excused.map(({ name }) => [name, 0]));
  let count = 0;
  let metres = 0;
  for (const { paint, line, flagged } of bridges) {
    if (!flagged) continue;
    const alongM = alongOf(line);
    const steps = Math.max(1, Math.ceil(alongM.at(-1)! / BRIDGE_POINT_M));
    const stepM = alongM.at(-1)! / steps;
    let insideM = 0;
    let stretch: LngLat[] = [];
    let stretchM = 0;
    const close = () => {
      if (stretch.length > 0) {
        const [lng, lat] = stretch[Math.floor(stretch.length / 2)];
        const key = `decks.no_deck.${paint}.${lng.toFixed(5)},${lat.toFixed(5)}`;
        missing.set(key, (missing.get(key) ?? 0) + stretchM);
      }
      stretch = [];
      stretchM = 0;
    };
    for (let i = 0; i <= steps; i++) {
      const at = pointAt(line, alongM, i * stepM);
      const pointM = i === 0 || i === steps ? stepM / 2 : stepM;
      const isRead = boxes.every((box) => isInside(at, box));
      if (isRead) insideM += pointM;
      const hasDeck =
        index.near(at, DECK_WITHIN_M, (d) => groupOf(d.paint) === groupOf(paint)).length > 0;
      const entry = excused.find(
        (e) => e.paint === paint && distanceToLineM(at, e.line) <= EXCUSED_WITHIN_M
      );
      if (isRead && !hasDeck && !entry) {
        stretch.push(at);
        stretchM += pointM;
        continue;
      }
      close();
      if (isRead && !hasDeck && entry) excusedM.set(entry.name, excusedM.get(entry.name)! + pointM);
    }
    close();
    if (insideM > 0) count++;
    metres += insideM;
  }
  const counts: Record<string, number> = {
    'decks.bridges': count,
    'decks.bridges_m': Math.round(metres)
  };
  for (const [key, m] of missing) counts[key] = wholeMetres(m);
  for (const [name, m] of excusedM) counts[`decks.excused.${name}`] = m === 0 ? 0 : wholeMetres(m);
  return counts;
}

/**
 * For each group with any, `decks.measured_m.<group>`, the length of its decks the LiDAR saw, and
 * `decks.measured_off_m.<group>`, how much of it is more than DECK_OFF_M from the deck there. The
 * LiDAR sees the upper of two decks, so that one is held to it; with no deck there it is off.
 */
export function measuredCounts(
  measured: readonly MeasuredTops[],
  decks: readonly Deck[]
): Record<string, number> {
  const index = new DeckIndex(decks);
  const counts: Record<string, number> = {};
  for (const { paint, at } of measured) {
    const group = groupOf(paint);
    const [allKey, offKey] = [`decks.measured_m.${group}`, `decks.measured_off_m.${group}`];
    for (const [lng, lat, topM] of at) {
      const there = index.near([lng, lat], AT_PLACE_M, (d) => groupOf(d.paint) === group);
      const deckM = Math.max(...there.map((d) => d.topM)); // -Infinity with none
      counts[allKey] = (counts[allKey] ?? 0) + DECKS.stationM;
      counts[offKey] = (counts[offKey] ?? 0) + (isOff(topM, deckM, group) ? DECKS.stationM : 0);
    }
  }
  return counts;
}

/**
 * The decks judged one by one. A measured place is its nearest deck's, held to that deck's own top.
 * `decks.moved.<paint>.<lng>,<lat>.<id>`: the metres off of each deck that is more than DECK_OFF_M
 * off on over half of its places, by the middle one of those, the id last as it may hold dots;
 * `decks.unjudged` and `decks.unjudged_m`: the decks with under JUDGED_PLACES of their own.
 */
export function movedCounts(
  measured: readonly MeasuredTops[],
  decks: readonly Deck[]
): Record<string, number> {
  const index = new DeckIndex(decks);
  const places = new Map(decks.map((deck) => [deck, { count: 0, off: [] as LngLat[] }]));
  for (const { paint, at } of measured) {
    const group = groupOf(paint);
    for (const [lng, lat, topM] of at) {
      const [nearest] = index.near([lng, lat], AT_PLACE_M, (d) => groupOf(d.paint) === group);
      if (!nearest) continue;
      const own = places.get(nearest.deck)!;
      own.count++;
      if (isOff(topM, nearest.topM, group)) own.off.push([lng, lat]);
    }
  }
  const counts: Record<string, number> = {};
  const unjudged: Deck[] = [];
  for (const [deck, { count, off }] of places) {
    if (count < JUDGED_PLACES) unjudged.push(deck);
    else if (off.length > count / 2) {
      const [lng, lat] = off[Math.floor(off.length / 2)];
      const key = `decks.moved.${deck.paint}.${lng.toFixed(5)},${lat.toFixed(5)}.${deck.id}`;
      counts[key] = off.length * DECKS.stationM;
    }
  }
  counts['decks.unjudged'] = unjudged.length;
  counts['decks.unjudged_m'] = Math.round(
    unjudged.reduce((sum, deck) => sum + lengthOf(lineOf(deck)), 0)
  );
  return counts;
}

interface DeckPlace {
  id: string;
  paint: DeckPaint;
  lngLat: LngLat;
}

/** The ten longest decks whose height was worked out, by their middles. */
export function workedOutLongest(decks: readonly Deck[]): (DeckPlace & { metres: number })[] {
  return decks
    .filter((d) => d.rule === 'worked-out')
    .map((d) => {
      const line = lineOf(d);
      const m = lengthOf(line);
      return {
        id: d.id,
        paint: d.paint,
        metres: Math.round(m),
        lngLat: pointAt(line, alongOf(line), m / 2)
      };
    })
    .sort((a, b) => b.metres - a.metres)
    .slice(0, 10);
}

/** Metres of unseen slab by reason: `decks.unseen.not_seen_m` and the like. */
export function unseenCounts(unseen: readonly UnseenSlab[]): Record<string, number> {
  const counts: Record<string, number> = {
    'decks.unseen.not_seen_m': 0,
    'decks.unseen.under_a_deck_m': 0,
    'decks.unseen.no_point_m': 0
  };
  for (const [, , , , why] of unseen.flatMap(({ at }) => at))
    counts[`decks.unseen.${why.replaceAll(' ', '_')}_m`] += DECKS.stationM;
  return counts;
}

/**
 * The stretches of slab in open air where the cloud shows nothing: 'not seen' stations in a row,
 * the longest first, with the most any is over the ground and the middle one's place.
 */
export function notSeenStretches(
  unseen: readonly UnseenSlab[]
): (DeckPlace & { metres: number; overGroundM: number })[] {
  return unseen
    .flatMap(({ id, paint, at }) => {
      const stretches: UnseenSlab['at'][] = [];
      let before: UnseenSlab['at'][number] | null = null;
      for (const station of at) {
        if (station[4] !== 'not seen') continue;
        const goesOn =
          before &&
          metresApart([before[0], before[1]], [station[0], station[1]]) <= 1.5 * DECKS.stationM;
        if (goesOn) stretches.at(-1)!.push(station);
        else stretches.push([station]);
        before = station;
      }
      return stretches.map((stretch) => {
        const [lng, lat] = stretch[Math.floor(stretch.length / 2)];
        const over = Math.max(...stretch.map(([, , topM, groundM]) => topM - groundM));
        return {
          id,
          paint,
          metres: stretch.length * DECKS.stationM,
          overGroundM: Math.round(over * 10) / 10,
          lngLat: [lng, lat] as LngLat
        };
      });
    })
    .sort((a, b) => b.metres - a.metres || b.overGroundM - a.overGroundM);
}

/** A crossing this near a run's end is where it meets the street. */
const NEAR_END_M = 4;
const LOW_CROSSING_M = 2;

/**
 * Where a flagged run crosses a road less than LOW_CROSSING_M over the ground, the lowest first: a
 * bridge laid on the street reads so.
 */
export function lowCrossings(
  runs: readonly BridgeRun[],
  decks: readonly Deck[],
  ground: GroundGrid
): (DeckPlace & { overRoadM: number })[] {
  const index = new DeckIndex(decks);
  return runs
    .filter((run) => run.flagged)
    .flatMap(({ paint, line, crosses }) => {
      const alongM = alongOf(line);
      return crosses.flatMap(({ alongM: m, kind }) => {
        if (kind !== 'road' || Math.min(m, alongM.at(-1)! - m) < NEAR_END_M) return [];
        const at = pointAt(line, alongM, m);
        const [there] = index.near(at, AT_PLACE_M, (d) => d.paint === paint);
        if (!there) return [];
        const overM = there.topM - groundAt(ground, ...at);
        if (overM >= LOW_CROSSING_M) return [];
        const overRoadM = Math.round(overM * 100) / 100;
        return [{ id: there.deck.id, paint, overRoadM, lngLat: at }];
      });
    })
    .sort((a, b) => a.overRoadM - b.overRoadM);
}
