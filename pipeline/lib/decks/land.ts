// Straightens the decks' sides and lands their ends on the ground: the last step from the locked
// lines to decks.bin.
import type { Deck, DeckEnd } from '../../../src/lib/data/decks-codec';
import { groundAt, type GroundGrid } from '../../../src/lib/data/ground-codec';
import { DECKS } from '../../decks-config';
import type { DeckLine } from './artifact';
import { straightSides } from './sides';

type Station = DeckLine['stations'][number];

/** Whether a top is within DECKS.landedM of the ground, or under it. */
function onGround(g: GroundGrid, lng: number, lat: number, topM: number): boolean {
  // A hair over, so that a difference of just 0.3 m still counts in floating point.
  return topM - groundAt(g, lng, lat) <= DECKS.landedM + 1e-6;
}

/** How one end of a line is closed, and the stations it gains, from the end outwards. */
function landEnd(
  line: DeckLine,
  end: 0 | 1,
  g: GroundGrid
): { closed: DeckEnd; gained: Station[] } {
  if (line.square[end]) return { closed: 'square', gained: [] };
  const [lng, lat, topM, leftM, rightM] = line.stations.at(end === 0 ? 0 : -1)!;
  if (onGround(g, lng, lat, topM)) return { closed: 'landed', gained: [] };
  if (!line.slab) return { closed: 'square', gained: [] };
  const approach = line.approaches[end];
  const landsAt = approach.findIndex((at) => onGround(g, ...at));
  // A footbridge that does not land leads into a building.
  if (landsAt < 0 && line.paint === 'path') return { closed: 'square', gained: [] };
  const taken = landsAt < 0 ? approach : approach.slice(0, landsAt + 1);
  const atEdge = line.approachAtEdge[end];
  return {
    closed: landsAt >= 0 ? 'landed' : atEdge ? 'square' : 'solid',
    gained: taken.map((at): Station => [...at, leftM, rightM])
  };
}

/**
 * The decks as the map draws them, in the order of the lines, with straight sides. An end above the
 * ground carries on along its approach, at its own widths, to the first station on the ground or
 * under it; with the approach used up it ends there in a solid face, or square where the edge of
 * the map cut the road. A footbridge ends square at its own end.
 */
export function landDecks(lines: readonly DeckLine[], g: GroundGrid): Deck[] {
  return straightSides(lines).map((line) => {
    const start = landEnd(line, 0, g);
    const end = landEnd(line, 1, g);
    const stations = [...start.gained.toReversed(), ...line.stations, ...end.gained];
    const { id, structure, paint, slab, rule } = line;
    return {
      id,
      structure,
      paint,
      slab,
      rule,
      ends: [start.closed, end.closed],
      lng: Float64Array.from(stations, (s) => s[0]),
      lat: Float64Array.from(stations, (s) => s[1]),
      topM: Float32Array.from(stations, (s) => s[2]),
      leftM: Float32Array.from(stations, (s) => s[3]),
      rightM: Float32Array.from(stations, (s) => s[4])
    };
  });
}
