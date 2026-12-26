// The photo readings of house fronts, `pipeline/fronts/readings.tsv` (its README and guide.md say
// what the fields are and how they were read).
import type { FrontRecord, FrontType } from './record.js';

type ReadFields = Omit<FrontRecord, 'bid' | 'lot' | 'source' | 'type'>;

/** What was read of one house; a field the reader could not see is null. */
export type Reading = {
  lot: string;
  /** The street (CNN) of the side that was read. */
  cnn: string;
  /** OT: none of the types fits. */
  type: FrontType | 'OT';
  /** The reader's few words, '' when there are none. */
  note: string;
} & { [K in keyof ReadFields]: ReadFields[K] | null };

/** The guide's types. CR is not one: a Craftsman house is found from other fields. */
const TYPES = [
  'GB',
  'CT',
  'FC',
  'FCB',
  'SH',
  'DH',
  'MR',
  'SS',
  'OG',
  'PB',
  'MB',
  'AP',
  'CO',
  'OT'
] as const;

const COLUMNS = [
  'lot',
  'cnn',
  'type',
  'stories',
  'roof',
  'bay',
  'nbay',
  'doorside',
  'doorlevel',
  'entry',
  'stair',
  'garage',
  'shop',
  'overhang',
  'tone',
  'note'
] as const;
type Column = (typeof COLUMNS)[number];

/** The table's readings by lot. Throws on a missing column, an unknown code or a repeated lot. */
export function readReadings(tsv: string): Map<string, Reading> {
  const [header, ...lines] = tsv.split('\n').filter((l) => l !== '');
  const names = (header ?? '').split('\t');
  const at = Object.fromEntries(COLUMNS.map((c) => [c, names.indexOf(c)])) as Record<
    Column,
    number
  >;
  for (const c of COLUMNS) if (at[c] < 0) throw new Error(`readings: no column ${c}`);

  const out = new Map<string, Reading>();
  for (const line of lines) {
    const cells = line.split('\t');
    const lot = cells[at.lot];
    const fail = (c: Column): never => {
      throw new Error(`readings: lot ${lot}: unknown ${c} "${cells[at[c]]}"`);
    };
    if (cells.length !== names.length) {
      throw new Error(`readings: lot ${lot}: ${cells.length} cells, not ${names.length}`);
    }
    if (!lot) fail('lot');
    if (out.has(lot)) throw new Error(`readings: lot ${lot} is read twice`);

    const code = <T extends string>(c: Column, codes: readonly T[]): T =>
      codes.find((k) => k === cells[at[c]]) ?? fail(c);
    const orNull = <T>(c: Column, read: () => T): T | null =>
      cells[at[c]] === '?' ? null : read();
    const maybe = <T extends string>(c: Column, codes: readonly T[]): T | null =>
      orNull(c, () => code(c, codes));
    // `other` is a guide code no front has a shape for, so it reads as not known.
    const shape = <T extends string>(c: Column, codes: readonly T[]): T | null =>
      cells[at[c]] === 'other' ? null : maybe(c, codes);
    const count = (c: Column): number | null =>
      orNull(c, () => (/^\d+$/.test(cells[at[c]]) ? Number(cells[at[c]]) : fail(c)));
    const yes = (c: Column): boolean | null => orNull(c, () => code(c, ['y', 'n']) === 'y');

    if (!/^\d+$/.test(cells[at.cnn])) fail('cnn');
    out.set(lot, {
      lot,
      cnn: cells[at.cnn],
      type: code('type', TYPES),
      floors: count('stories'),
      roof: shape('roof', ['gable', 'hip', 'slope', 'tile', 'shaped', 'cornice', 'plain']),
      bay: shape('bay', ['angled', 'square', 'round', 'full', 'none']),
      bays: count('nbay'),
      doorSide: maybe('doorside', ['left', 'right', 'centre']),
      doorLevel: maybe('doorlevel', ['ground', 'upper']),
      entry: maybe('entry', ['porch', 'recessed', 'tunnel', 'flush']),
      stair: maybe('stair', ['straight', 'side', 'inside', 'none']),
      garage: maybe('garage', ['none', 'single', 'double', 'more']),
      shop: yes('shop'),
      overhang: yes('overhang'),
      tone: maybe('tone', ['light', 'mid', 'dark']),
      note: cells[at.note] === '-' ? '' : cells[at.note]
    });
  }
  return out;
}
