/**
 * The bridge decks: what the pipeline writes and the map reads. Runs in a worker, so no imports.
 *
 * Bytes, little endian: `SFHD`, u32 version, u32 length of a JSON table (every field of each deck
 * but its columns, and its station count), the table, then one column over all stations for each of
 * lng, lat, topM, leftM, rightM; not compressed. Places are i32 in 1e-7 degree, each the difference
 * from the station before, taken modulo 2^32; heights i16 and widths u16, in decimetres. A column is
 * stored byte plane by byte plane, lowest first, the signed ones zigzagged.
 */

/** In the order the ground's layers draw their fills. */
export const DECK_PAINTS = [
  'path',
  'link',
  'service',
  'minor',
  'major',
  'highway',
  'rail'
] as const;
export type DeckPaint = (typeof DECK_PAINTS)[number];

export const DECK_RULES = ['measured', 'recovered', 'lower', 'worked-out', 'carried'] as const;
export type DeckRule = (typeof DECK_RULES)[number];

/** 'landed': meets the ground. 'solid': closed by a face down to it. 'square': closed by the
 *  slab's own face, at another deck, a building's door or the edge of the map. */
export const DECK_ENDS = ['landed', 'solid', 'square'] as const;
export type DeckEnd = (typeof DECK_ENDS)[number];

export interface Deck {
  /** Its OpenStreetMap ways in order along it, 'w123+w456'; '#1', '#2' where decks share theirs. */
  id: string;
  /** A named structure's id (pipeline/structures.ts), or null. */
  structure: string | null;
  paint: DeckPaint;
  /** False: only its road is painted, on the deck or the ground it lies on. */
  slab: boolean;
  rule: DeckRule;
  ends: [start: DeckEnd, end: DeckEnd];
  /** Stations along the centreline, at least two: degrees, metres NAVD88, metres to each side. */
  lng: Float64Array;
  lat: Float64Array;
  topM: Float32Array;
  leftM: Float32Array;
  rightM: Float32Array;
}

type TableRow = Pick<Deck, 'id' | 'structure' | 'paint' | 'slab' | 'rule' | 'ends'> & {
  stations: number;
};

const MAGIC = [0x53, 0x46, 0x48, 0x44]; // SFHD
const VERSION = 1;
const HEADER_BYTES = 12;

interface Column {
  name: 'lng' | 'lat' | 'topM' | 'leftM' | 'rightM';
  /** Stored units in one degree or metre. */
  scale: number;
  bytes: 2 | 4;
  signed: boolean;
  /** Stored as the difference from the station before. */
  delta: boolean;
  min: number;
  max: number;
}

const place = (name: 'lng' | 'lat', degrees: number): Column => ({
  name,
  scale: 1e7,
  bytes: 4,
  signed: true,
  delta: true,
  min: -degrees * 1e7,
  max: degrees * 1e7
});
const width = (name: 'leftM' | 'rightM'): Column => ({
  name,
  scale: 10,
  bytes: 2,
  signed: false,
  delta: false,
  min: 0,
  max: 0xffff
});

const COLUMNS: readonly Column[] = [
  place('lng', 180),
  place('lat', 90),
  { name: 'topM', scale: 10, bytes: 2, signed: true, delta: false, min: -32768, max: 32767 },
  width('leftM'),
  width('rightM')
];
const STATION_BYTES = COLUMNS.reduce((sum, c) => sum + c.bytes, 0);

function fail(message: string): never {
  throw new Error(`decks: ${message}`);
}

/** Refuses a table row that is not a deck's: the same test for writing and reading. */
function checkRow(row: TableRow): void {
  const among = (list: readonly string[], v: unknown) => list.includes(v as string);
  const ok =
    typeof row === 'object' &&
    row !== null &&
    typeof row.id === 'string' &&
    (row.structure === null || typeof row.structure === 'string') &&
    among(DECK_PAINTS, row.paint) &&
    typeof row.slab === 'boolean' &&
    among(DECK_RULES, row.rule) &&
    Array.isArray(row.ends) &&
    row.ends.length === 2 &&
    row.ends.every((end) => among(DECK_ENDS, end));
  if (!ok) fail(`not a deck: ${JSON.stringify(row)}`);
  if (!Number.isInteger(row.stations) || row.stations < 2) {
    fail(`${row.id} has ${row.stations} stations, not at least 2`);
  }
}

export function encodeDecks(decks: readonly Deck[]): Uint8Array {
  const table = decks.map(({ id, structure, paint, slab, rule, ends, lng }) => {
    const row: TableRow = { id, structure, paint, slab, rule, ends, stations: lng.length };
    checkRow(row);
    return row;
  });
  const json = new TextEncoder().encode(JSON.stringify(table));
  const n = table.reduce((sum, row) => sum + row.stations, 0);
  const bytes = new Uint8Array(HEADER_BYTES + json.length + STATION_BYTES * n);
  const view = new DataView(bytes.buffer);
  bytes.set(MAGIC);
  view.setUint32(4, VERSION, true);
  view.setUint32(8, json.length, true);
  bytes.set(json, HEADER_BYTES);

  let at = HEADER_BYTES + json.length;
  for (const column of COLUMNS) {
    let i = 0;
    let before = 0;
    for (const deck of decks) {
      const values = deck[column.name];
      if (values.length !== deck.lng.length) fail(`${deck.id}: ${column.name} length differs`);
      for (const value of values) {
        const units = Math.round(value * column.scale);
        if (!(units >= column.min && units <= column.max)) {
          fail(`${deck.id}: ${column.name} ${value} is out of range`);
        }
        let stored = units;
        if (column.delta) {
          stored = (units - before) | 0;
          before = units;
        }
        if (column.signed) stored = (stored << 1) ^ (stored >> 31);
        for (let plane = 0; plane < column.bytes; plane++) {
          bytes[at + plane * n + i] = stored >>> (8 * plane);
        }
        i++;
      }
    }
    at += column.bytes * n;
  }
  return bytes;
}

function readTable(json: Uint8Array): TableRow[] {
  let table: unknown;
  try {
    table = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch {
    fail('the table is not JSON');
  }
  if (!Array.isArray(table)) fail('the table is not a list');
  table.forEach(checkRow);
  return table;
}

export function decodeDecks(bytes: Uint8Array): Deck[] {
  if (bytes.length < HEADER_BYTES) fail(`length ${bytes.length} is short`);
  if (MAGIC.some((v, k) => bytes[k] !== v)) fail('not a deck file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== VERSION) fail(`version ${version} is not ${VERSION}`);
  const tableEnd = HEADER_BYTES + view.getUint32(8, true);
  if (bytes.length < tableEnd) fail(`length ${bytes.length} cuts the table short`);
  const table = readTable(bytes.subarray(HEADER_BYTES, tableEnd));
  const n = table.reduce((sum, row) => sum + row.stations, 0);
  if (bytes.length !== tableEnd + STATION_BYTES * n) {
    fail(`length ${bytes.length} does not hold ${n} stations`);
  }

  const decks: Deck[] = table.map(({ id, structure, paint, slab, rule, ends, stations }) => ({
    id,
    structure,
    paint,
    slab,
    rule,
    ends,
    lng: new Float64Array(stations),
    lat: new Float64Array(stations),
    topM: new Float32Array(stations),
    leftM: new Float32Array(stations),
    rightM: new Float32Array(stations)
  }));
  let at = tableEnd;
  for (const column of COLUMNS) {
    let i = 0;
    let before = 0;
    for (const deck of decks) {
      const values = deck[column.name];
      for (let k = 0; k < values.length; k++) {
        let stored = 0;
        for (let plane = 0; plane < column.bytes; plane++) {
          stored |= bytes[at + plane * n + i] << (8 * plane);
        }
        if (column.signed) stored = (stored >>> 1) ^ -(stored & 1);
        if (column.delta) stored = before = (before + stored) | 0;
        values[k] = stored / column.scale;
        i++;
      }
    }
    at += column.bytes * n;
  }
  return decks;
}
