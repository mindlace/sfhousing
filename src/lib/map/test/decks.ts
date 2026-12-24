// Test only: hand-made bridge decks, and their file's body.
import { encodeDecks, type Deck } from '$lib/data/decks-codec';
import { offset, RUSSIAN_HILL } from './hill-grid';

/** A deck through points that many metres east and north of `at`, its top level at `topM`. */
export function deckThrough(
  points: [eastM: number, northM: number][],
  { topM = 20, halfM = 8, at = RUSSIAN_HILL }: { topM?: number; halfM?: number; at?: Place } = {},
  o: Partial<Deck> = {}
): Deck {
  const places = points.map(([e, n]) => offset(e, n, at));
  const all = (value: number) => new Float32Array(points.length).fill(value);
  return {
    id: 'w1',
    structure: null,
    paint: 'major',
    slab: true,
    rule: 'measured',
    ends: ['square', 'square'],
    lng: Float64Array.from(places, (p) => p[0]),
    lat: Float64Array.from(places, (p) => p[1]),
    topM: all(topM),
    leftM: all(halfM),
    rightM: all(halfM),
    ...o
  };
}
type Place = [lng: number, lat: number];

export async function decksBody(decks: readonly Deck[]): Promise<ArrayBuffer> {
  const bytes = new Blob([encodeDecks(decks).slice()]).stream();
  return new Response(bytes.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
}
