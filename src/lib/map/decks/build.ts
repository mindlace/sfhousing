// The bridge decks → one mesh: a closed slab a deck, and the strip its road is painted on. Runs in
// the mesh worker.
import { DECK_PAINTS, type Deck } from '$lib/data/decks-codec';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { EARTH_CIRCUMFERENCE_M } from '$lib/data/mesh-grid';
import { footUnder } from '../ground/stand';
import { refPlace, unitsPerMetre } from '../mesh/model-frame';

export const DECK_THICK_M = 1.5;
/**
 * Bytes per vertex. float32: u, v at 0, the centreline's place in MODEL_REF_TILE units; at 8 the
 * mitred direction to its side (u east, v south; at most MITRE_LIMIT long), the same whatever the
 * width; at 16 the real width to that side, 20 the height, 24 the height above the ground (at the
 * real edge), 28 the metres along the deck; 32 the tile units in a metre there. uint8: at 36 the
 * index in DECK_PAINTS, 37 the side (0 left, 1 right), 38 what it is of (DECK_PART), 39 on the body
 * the height of the face down to it, decimetres to 255: the slab's thickness, at a solid end's foot
 * the wall's; on the paint 0. float32 at 40: how much more height over the ground each metre farther
 * out to its side has; at 44 and 48, for each end, how much of the landing it has behind it
 * (`landingsOf`).
 * The shader puts it at place + direction · width in metres · units in a metre.
 */
export const DECK_STRIDE = 52;
/** `paintEdge`: the paint's room for a soft edge, on out from its slab's. */
export const DECK_PART = { body: 0, paint: 1, paintEdge: 2 } as const;
type Part = (typeof DECK_PART)[keyof typeof DECK_PART];
/** The longest a mitre is, in widths: past a turn of 120 degrees the edges come in. */
const MITRE_LIMIT = 2;
/**
 * Stations nearer than this to the last one that had a direction take that one's. Places are in
 * whole 1e-7 degrees, a centimetre, which would swing a shorter stretch by more than 2 degrees.
 */
const DIRECTION_STEP_M = 0.25;
/**
 * How far the road runs on past an end with more road beyond it, over the end's face: seen from
 * there, that would be a dark line across the road. A landed end's is up to 0.3 m high, which a
 * metre covers to a pitch of 70.
 */
const ROAD_PAST_END_M = 1;
/**
 * How far to each side the ground's cross slope is taken from, metres: about as far as a road is
 * drawn at zoom 12. The deck's own width would make a slope of any kerb beside a narrow one.
 */
const CROSS_SLOPE_M = 30;
/** Two decks' ends no farther apart than this, along and up, are one place on a road. */
const SAME_END_M = 1;
/**
 * How far in from a landed end its slab goes from the ground's colour over to its own: a slab cut
 * off square on the ground is a line across the land beside the road. At most this share of a deck.
 */
const LANDING_FADE_M = 30;
const LANDING_FADE_SHARE = 1 / 3;
/**
 * A landing is over sooner where the middle of the road stands this high over the ground, metres:
 * from the first on for its height alone, whole at the second. The slab then hides the water or the
 * street under it. The middle and not the edge: land that falls away beside the road would leave a
 * corner of the slab hanging there.
 */
const LANDING_LOW_M = 0.5;
const LANDING_HIGH_M = 2;
const METRES_PER_DEGREE = EARTH_CIRCUMFERENCE_M / 360;

const LEFT = 0;
const RIGHT = 1;
type Side = typeof LEFT | typeof RIGHT;
/** The vertices of a station: of the body its top's left and right, then its underside's. */
const BODY_VERTICES = 4;
/** Of the paint: the left's soft edge, the slab's left and right, the right's soft edge. */
const PAINT_VERTICES = 4;
const SEGMENT_INDICES = 24;
const STRIP_INDICES = 18;
const END_INDICES = 6;
const SOLID_END_INDICES = 18;

/** `from` and `count` are indices. */
export interface DeckRange {
  structure: string | null;
  from: number;
  count: number;
}

export interface DeckMesh {
  /** Interleaved, DECK_STRIDE bytes a vertex; places in MODEL_REF_TILE units. */
  vertices: ArrayBuffer;
  /** Closed slabs; a solid end's wall under its slab faces both ways. */
  body: Uint32Array;
  /** The road strip on the tops, on past some ends (`runsOn`); drawn twice: casing, fill. */
  paint: Uint32Array;
  /** One a deck with a slab, file order. */
  bodyRanges: DeckRange[];
  /** One a deck, by DECK_PAINTS and then file order. */
  paintRanges: DeckRange[];
}

/** The structures the mesh has decks of. */
export function structuresOf(mesh: DeckMesh): Set<string> {
  // the paint's, which has a range a deck; the body has none for one with no slab
  return new Set(mesh.paintRanges.flatMap((r) => r.structure ?? []));
}

/** A deck's centreline in the drawing frame: a value a station, two in `left`. */
interface Line {
  u: Float64Array;
  v: Float64Array;
  unitsPerM: Float64Array;
  alongM: Float64Array;
  /** The mitred direction to the left, u and v; the right's is its opposite. */
  left: Float64Array;
}

function lineOf({ lng, lat }: Deck): Line {
  const n = lng.length;
  const line: Line = {
    u: new Float64Array(n),
    v: new Float64Array(n),
    unitsPerM: new Float64Array(n),
    alongM: new Float64Array(n),
    left: new Float64Array(2 * n)
  };
  for (let i = 0; i < n; i++) {
    [line.u[i], line.v[i]] = refPlace(lng[i], lat[i]);
    line.unitsPerM[i] = unitsPerMetre(lat[i]);
    if (i > 0) line.alongM[i] = line.alongM[i - 1] + metresApart(line, i - 1, i);
  }
  setDirections(line);
  return line;
}

const metresApart = ({ u, v, unitsPerM }: Line, a: number, b: number) =>
  Math.hypot(u[b] - u[a], v[b] - v[a]) / unitsPerM[a];

/**
 * The directions to the left. At an end, square to its stretch; at a bend, the mitre, which keeps
 * both edges their width from the line. Where a road drawn wide bends within a few short stations
 * its inner edge turns back: those faces turn over and are culled. The others cover their road,
 * unless the deck runs on past the bend for less than the width drawn: there the turned underside
 * may show, 1.5 m down.
 */
function setDirections(line: Line): void {
  const { u, v, left } = line;
  const n = u.length;
  /** The station the last direction is of, and the way the line comes into it. */
  let from = 0;
  let inU = 0;
  let inV = 0;
  const share = (to: number) => {
    for (let i = from + 1; i < to; i++) {
      left[2 * i] = left[2 * from];
      left[2 * i + 1] = left[2 * from + 1];
    }
  };
  for (let i = 1; i < n; i++) {
    if (metresApart(line, from, i) < DIRECTION_STEP_M) continue;
    const long = Math.hypot(u[i] - u[from], v[i] - v[from]);
    const outU = (u[i] - u[from]) / long;
    const outV = (v[i] - v[from]) / long;
    setMitre(left, from, from === 0 ? outU : inU, from === 0 ? outV : inV, outU, outV);
    share(i);
    [from, inU, inV] = [i, outU, outV];
  }
  // a deck all in one place has no way to run: east
  if (from === 0) inU = 1;
  setMitre(left, from, inU, inV, inU, inV);
  share(n);
}

/** The left of a station the line comes into one way and leaves another, both 1 long. */
function setMitre(
  left: Float64Array,
  station: number,
  inU: number,
  inV: number,
  outU: number,
  outV: number
): void {
  // v runs south, so the left of (u, v) is (v, -u)
  let dirU = inV + outV;
  let dirV = -inU - outU;
  const long = Math.hypot(dirU, dirV);
  if (long < 1e-6) {
    // straight back: what a left turn comes to
    dirU = -MITRE_LIMIT * inU;
    dirV = -MITRE_LIMIT * inV;
  } else {
    // the mitre is 2 / long in length
    const scale = Math.min(2 / long, MITRE_LIMIT) / long;
    dirU *= scale;
    dirV *= scale;
  }
  left[2 * station] = dirU;
  left[2 * station + 1] = dirV;
}

/** Where a station's edge is: the real one, or as if it were that wide. */
function edgeAt(
  deck: Deck,
  { left }: Line,
  station: number,
  side: Side,
  outM = (side === LEFT ? deck.leftM : deck.rightM)[station]
): [number, number] {
  const [lng, lat] = [deck.lng[station], deck.lat[station]];
  const perLng = METRES_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
  const widthM = side === LEFT ? outM : -outM;
  return [
    lng + (left[2 * station] * widthM) / perLng,
    lat - (left[2 * station + 1] * widthM) / METRES_PER_DEGREE
  ];
}

interface GroundUnder {
  /** Under the two real edges, metres: left and right a station. */
  atEdges: Float64Array;
  /** Under the centreline, a station. */
  atCentre: Float64Array;
  /** How much it rises each metre to the left, a station. */
  riseToLeft: Float64Array;
}

function groundUnder(deck: Deck, line: Line, g: GroundGrid): GroundUnder {
  const n = deck.lng.length;
  const atEdges = new Float64Array(2 * n);
  const atCentre = new Float64Array(n);
  const riseToLeft = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    atCentre[i] = groundAt(g, deck.lng[i], deck.lat[i]);
    for (const side of [LEFT, RIGHT] as const)
      atEdges[2 * i + side] = groundAt(g, ...edgeAt(deck, line, i, side));
    const [left, right] = ([LEFT, RIGHT] as const).map((side) =>
      groundAt(g, ...edgeAt(deck, line, i, side, CROSS_SLOPE_M))
    );
    riseToLeft[i] = (left - right) / (2 * CROSS_SLOPE_M);
  }
  return { atEdges, atCentre, riseToLeft };
}

class DeckWriter {
  readonly vertices: ArrayBuffer;
  readonly #view: DataView;
  #count = 0;

  constructor(vertexCount: number) {
    this.vertices = new ArrayBuffer(vertexCount * DECK_STRIDE);
    this.#view = new DataView(this.vertices);
  }

  /** The number of the next vertex. */
  get next(): number {
    return this.#count;
  }

  /** `pastM`: that far from its station along the deck. */
  vertex(
    deck: Deck,
    line: Line,
    station: number,
    side: Side,
    heightM: number,
    ground: GroundUnder,
    { part = DECK_PART.body as Part, faceM = 0, pastM = 0 }
  ): void {
    const toward = side === LEFT ? 1 : -1;
    const at = this.#count++ * DECK_STRIDE;
    const float = (offset: number, value: number) =>
      this.#view.setFloat32(at + offset, value, true);
    // on along the line: a quarter turn to the right of its left
    const past = pastM * line.unitsPerM[station];
    float(0, line.u[station] - past * line.left[2 * station + 1]);
    float(4, line.v[station] + past * line.left[2 * station]);
    float(8, toward * line.left[2 * station]);
    float(12, toward * line.left[2 * station + 1]);
    float(16, (side === LEFT ? deck.leftM : deck.rightM)[station]);
    float(20, heightM);
    float(24, heightM - ground.atEdges[2 * station + side]);
    float(28, line.alongM[station] + pastM);
    float(32, line.unitsPerM[station]);
    float(40, -toward * ground.riseToLeft[station]);
    const [start, finish] = landingsOf(deck, line, ground, station);
    float(44, start);
    float(48, finish);
    this.#view.setUint8(at + 36, DECK_PAINTS.indexOf(deck.paint));
    this.#view.setUint8(at + 37, side);
    this.#view.setUint8(at + 38, part);
    this.#view.setUint8(at + 39, Math.min(Math.round(10 * faceM), 255));
  }
}

/** Indices filled front to back; faces wind as the tiles' do: clockwise from above, v south. */
class IndexWriter {
  readonly indices: Uint32Array;
  count = 0;

  constructor(length: number) {
    this.indices = new Uint32Array(length);
  }

  triangle(a: number, b: number, c: number): void {
    this.indices[this.count++] = a;
    this.indices[this.count++] = b;
    this.indices[this.count++] = c;
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.triangle(a, b, c);
    this.triangle(a, c, d);
  }
}

/**
 * How much of each end's landing a station has behind it, 0 at the end and past 1 beyond it; 1 for
 * an end that does not land. Two numbers and not the lesser: a deck of two stations that lands at
 * both would be 0 all along.
 */
function landingsOf(
  deck: Deck,
  { alongM }: Line,
  { atCentre }: GroundUnder,
  station: number
): [number, number] {
  const longM = alongM[alongM.length - 1];
  const fadeM = Math.min(LANDING_FADE_M, LANDING_FADE_SHARE * longM);
  const inM = [alongM[station], longM - alongM[station]];
  const overM = deck.topM[station] - atCentre[station];
  const byHeight = (overM - LANDING_LOW_M) / (LANDING_HIGH_M - LANDING_LOW_M);
  const share = (end: 0 | 1) =>
    deck.ends[end] === 'landed' && fadeM > 0 ? Math.max(inM[end] / fadeM, byHeight, 0) : 1;
  return [share(0), share(1)];
}

const isSolid = (deck: Deck, end: 0 | 1) => deck.ends[end] === 'solid';
const solidEnds = (deck: Deck) => Number(isSolid(deck, 0)) + Number(isSolid(deck, 1));

/** A deck's slab: its vertices and triangles. */
function writeBody(
  w: DeckWriter,
  body: IndexWriter,
  deck: Deck,
  line: Line,
  ground: GroundUnder,
  g: GroundGrid
): void {
  const n = deck.lng.length;
  const first = w.next;
  for (let i = 0; i < n; i++)
    for (const heightM of [deck.topM[i], deck.topM[i] - DECK_THICK_M])
      for (const side of [LEFT, RIGHT] as const)
        w.vertex(deck, line, i, side, heightM, ground, { faceM: DECK_THICK_M });

  for (let i = 0; i + 1 < n; i++) {
    const a = first + BODY_VERTICES * i;
    const b = a + BODY_VERTICES;
    const [under, underNext] = [a + 2, b + 2];
    body.quad(a + LEFT, b + LEFT, b + RIGHT, a + RIGHT);
    body.quad(under + LEFT, under + RIGHT, underNext + RIGHT, underNext + LEFT);
    body.quad(b + LEFT, a + LEFT, under + LEFT, underNext + LEFT);
    body.quad(a + RIGHT, b + RIGHT, underNext + RIGHT, under + RIGHT);
  }

  for (const end of [0, 1] as const) {
    const station = end === 0 ? 0 : n - 1;
    const top = first + BODY_VERTICES * station;
    // as seen facing the end from beyond it
    const [near, far]: Side[] = end === 0 ? [LEFT, RIGHT] : [RIGHT, LEFT];
    const [a, b, c, d] = [top + near, top + far, top + 2 + far, top + 2 + near];
    if (!isSolid(deck, end)) {
      body.quad(a, b, c, d);
      continue;
    }
    const foot = w.next;
    const underM = deck.topM[station] - DECK_THICK_M;
    for (const side of [LEFT, RIGHT] as const) {
      const groundM = ground.atEdges[2 * station + side];
      const footM = Math.min(underM, footUnder(g, [edgeAt(deck, line, station, side)], groundM));
      w.vertex(deck, line, station, side, footM, ground, { faceM: deck.topM[station] - footM });
    }
    const [e, f] = [foot + far, foot + near];
    // from the top to the foot, with no edge across at the slab's underside
    body.triangle(a, b, c);
    body.triangle(a, c, e);
    body.triangle(a, e, d);
    body.triangle(d, e, f);
    // the wall under the slab, seen from under the deck
    body.quad(c, d, f, e);
  }
}

/**
 * Whether the road runs on past each end of a deck: a landed one, and a square one where another
 * deck's end is. A deck with no slab has no face to cover.
 */
function runsOn(decks: readonly Deck[], lines: readonly Line[]): [boolean, boolean][] {
  const ends = decks.flatMap((deck, i) =>
    [0, deck.lng.length - 1].map((station) => ({
      deck: i,
      u: lines[i].u[station],
      v: lines[i].v[station],
      topM: deck.topM[station],
      reach: SAME_END_M * lines[i].unitsPerM[station]
    }))
  );
  const meetsAnother = (at: (typeof ends)[number]) =>
    ends.some(
      (o) =>
        o.deck !== at.deck &&
        Math.abs(o.topM - at.topM) <= SAME_END_M &&
        Math.hypot(o.u - at.u, o.v - at.v) <= at.reach
    );
  return decks.map((deck, i) => {
    const on = (end: 0 | 1) =>
      deck.slab &&
      (deck.ends[end] === 'landed' ||
        (deck.ends[end] === 'square' && meetsAnother(ends[2 * i + end])));
    return [on(0), on(1)];
  });
}

/** A deck's paint strip: a row of vertices a station, and one past each end it runs on from. */
function writePaint(
  w: DeckWriter,
  deck: Deck,
  line: Line,
  ground: GroundUnder,
  [before, after]: [boolean, boolean]
): void {
  const row = (i: number, pastM = 0) => {
    for (const [side, part] of [
      [LEFT, DECK_PART.paintEdge],
      [LEFT, DECK_PART.paint],
      [RIGHT, DECK_PART.paint],
      [RIGHT, DECK_PART.paintEdge]
    ] as const)
      w.vertex(deck, line, i, side, deck.topM[i], ground, { part, pastM });
  };
  if (before) row(0, -ROAD_PAST_END_M);
  for (let i = 0; i < deck.lng.length; i++) row(i);
  if (after) row(deck.lng.length - 1, ROAD_PAST_END_M);
}

/** Every deck as one mesh, its heights finished: only the step to the side is the shader's. */
export function buildDeckMesh(decks: readonly Deck[], g: GroundGrid): DeckMesh {
  let vertexCount = 0;
  let bodyCount = 0;
  let paintCount = 0;
  const lines = decks.map(lineOf);
  const past = runsOn(decks, lines);
  const rows = decks.map((deck, i) => deck.lng.length + past[i].filter(Boolean).length);
  for (const [i, deck] of decks.entries()) {
    const n = deck.lng.length;
    vertexCount += PAINT_VERTICES * rows[i];
    paintCount += STRIP_INDICES * (rows[i] - 1);
    if (!deck.slab) continue;
    const solid = solidEnds(deck);
    vertexCount += BODY_VERTICES * n + 2 * solid;
    bodyCount += SEGMENT_INDICES * (n - 1) + SOLID_END_INDICES * solid + END_INDICES * (2 - solid);
  }
  const w = new DeckWriter(vertexCount);
  const body = new IndexWriter(bodyCount);
  const paint = new IndexWriter(paintCount);

  const bodyRanges: DeckRange[] = [];
  const strips = decks.map((deck, i) => {
    const { structure } = deck;
    const line = lines[i];
    const ground = groundUnder(deck, line, g);
    if (deck.slab) {
      const from = body.count;
      writeBody(w, body, deck, line, ground, g);
      bodyRanges.push({ structure, from, count: body.count - from });
    }
    const first = w.next;
    writePaint(w, deck, line, ground, past[i]);
    return { deck, first, rows: rows[i] };
  });

  const paintRanges: DeckRange[] = [];
  for (const kind of DECK_PAINTS)
    for (const { deck, first, rows } of strips) {
      if (deck.paint !== kind) continue;
      const from = paint.count;
      for (let i = 0; i + 1 < rows; i++) {
        const a = first + PAINT_VERTICES * i;
        const b = a + PAINT_VERTICES;
        // as the slab's top is cut, so that both have one height over the ground at each place
        for (let k = 0; k + 1 < PAINT_VERTICES; k++) paint.quad(a + k, b + k, b + k + 1, a + k + 1);
      }
      paintRanges.push({ structure: deck.structure, from, count: paint.count - from });
    }
  return {
    vertices: w.vertices,
    body: body.indices,
    paint: paint.indices,
    bodyRanges,
    paintRanges
  };
}
