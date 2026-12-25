/**
 * What the faces of a carved house front hold: the kinds, the flags, the mark of a front's foot and
 * the 16 bytes a vertex of a front part carries beside its position and normal. The pipeline writes
 * them, the tile codec (`mesh-tile.ts`) stores them and the shader reads them. No imports; it runs
 * under tsx and in the page's worker.
 */

/** What a face is, for the shader: which openings and lines it draws there. */
export const FRONT_KIND = {
  plain: 0,
  wall: 1,
  bay: 2,
  garage: 3,
  door: 4,
  recess: 5,
  gable: 6,
  trim: 7,
  steps: 8,
  side: 9,
  modern: 10,
  eave: 11,
  shop: 12,
  awning: 13,
  roof: 14
} as const;

/**
 * The bits of `FrontFace.flags`. `cornice`: a thin line along the top; `rail`: tall windows with a
 * balcony's rail across them; `arch`: the head of a door or a recess is round; `wide`: windows of
 * several panes side by side.
 */
export const FRONT_FLAG = { cornice: 1, rail: 2, arch: 4, wide: 8 } as const;

/**
 * Sizes, metres, that the shader draws and a solid part must share: how far a rail passes its
 * window at each side, as the balcony under it does, and how far a cornice comes down from the roof
 * edge, with the shadow under it, whether it is drawn or stands out.
 */
export const FRONT_DRAWN = { railPastM: 0.15, corniceM: 0.17, corniceShadeM: 0.12 } as const;

/**
 * The z of a front part's vertex that stands at the foot, in place of a height: the page's worker
 * writes the depth to stand it at. A z of 0 is an ordinary height in a front part.
 */
export const FRONT_FOOT_DM = -32768;

/** What a face holds, the same for all its vertices. */
export interface FrontFace {
  /** A `FRONT_KIND`. */
  kind: number;
  /** The wall's whole length and its top above `zeroCm`. */
  lengthCm: number;
  topCm: number;
  /** The level its floors count from, above the building's base; may be negative. */
  zeroCm: number;
  columns: number;
  floorCm: number;
  windowCm: number;
  /** Lightness against the wall colour in per cent of it, -127 to 127; -100 and below is black. */
  tone: number;
  /** `FRONT_FLAG` bits. */
  flags: number;
  /**
   * How far the top falls towards each end, for a gable: `topCm` is its ridge, which stands where
   * the two slopes have one pitch. 0 and 0 is a level top.
   */
  rakeLeftCm: number;
  rakeRightCm: number;
}

/** Bytes a vertex in `MeshTilePart.walls`. */
export const WALL_BYTES = 16;

type WallFieldType = 'uint8' | 'uint16' | 'int16';

/**
 * A field of the wall layout: its byte offset, how it is stored and its least and greatest value.
 */
interface WallField<Name extends string> {
  name: Name;
  at: number;
  type: WallFieldType;
  /** The stored whole number is value / step + bias. */
  step: number;
  bias: number;
  min: number;
  max: number;
  /** A value that is not a whole number is refused, where another field rounds it to its step. */
  whole?: true;
}

const field = <Name extends string>(
  name: Name,
  at: number,
  type: WallFieldType,
  { step = 1, bias = 0 } = {}
): WallField<Name> => {
  const [least, most] =
    type === 'uint8' ? [0, 255] : type === 'uint16' ? [0, 65_535] : [-32_768, 32_767];
  return { name, at, type, step, bias, min: (least - bias) * step, max: (most - bias) * step };
};

/** The one field that is each vertex's own: how far along its wall the vertex stands. */
const ALONG = field('alongCm', 0, 'uint16');

/** The fields every vertex of a face shares, in byte order. */
export const WALL_FACE_FIELDS: readonly WallField<keyof FrontFace>[] = [
  field('lengthCm', 2, 'uint16'),
  field('topCm', 4, 'uint16'),
  field('zeroCm', 6, 'int16'),
  // the kinds run from 0 without a gap
  { ...field('kind', 8, 'uint8'), max: Math.max(...Object.values(FRONT_KIND)), whole: true },
  { ...field('columns', 9, 'uint8'), whole: true },
  field('floorCm', 10, 'uint8', { step: 2 }),
  field('windowCm', 11, 'uint8', { step: 2 }),
  // -127 to 127, so that both signs reach as far
  { ...field('tone', 12, 'uint8', { bias: 128 }), min: -127 },
  // the bits fill the low end, so a bit that is no flag is past their sum
  {
    ...field('flags', 13, 'uint8'),
    max: Object.values(FRONT_FLAG).reduce((sum, bit) => sum + bit, 0),
    whole: true
  },
  field('rakeLeftCm', 14, 'uint8', { step: 10 }),
  field('rakeRightCm', 15, 'uint8', { step: 10 })
];

function writeField(dv: DataView, start: number, f: WallField<string>, value: number): void {
  if (f.whole && !Number.isInteger(value)) {
    throw new RangeError(`front face: ${f.name} ${value} is not a whole number`);
  }
  const whole = Math.round(value / f.step) * f.step;
  if (!(whole >= f.min && whole <= f.max)) {
    throw new RangeError(`front face: ${f.name} ${value} is outside ${f.min} to ${f.max}`);
  }
  const stored = whole / f.step + f.bias;
  if (f.type === 'uint8') dv.setUint8(start + f.at, stored);
  else if (f.type === 'uint16') dv.setUint16(start + f.at, stored, true);
  else dv.setInt16(start + f.at, stored, true);
}

function readField(dv: DataView, start: number, f: WallField<string>): number {
  const stored =
    f.type === 'uint8'
      ? dv.getUint8(start + f.at)
      : f.type === 'uint16'
        ? dv.getUint16(start + f.at, true)
        : dv.getInt16(start + f.at, true);
  return (stored - f.bias) * f.step;
}

/**
 * Writes one vertex's wall at byte `at`. Little-endian: u16 along, u16 length, u16 top, i16 zero;
 * u8 kind, columns, floor/2, window/2, tone+128, flags, rakeLeft/10, rakeRight/10. A length or a
 * tone is rounded to the step it is stored in. A RangeError names the field for a value the layout
 * cannot hold, a kind, column count or flags that are not whole, and a kind or flag bit not above.
 */
export function writeWall(dv: DataView, at: number, alongCm: number, face: FrontFace): void {
  writeField(dv, at, ALONG, alongCm);
  for (const f of WALL_FACE_FIELDS) writeField(dv, at, f, face[f.name]);
}

/** One vertex's wall, as `writeWall` wrote it at byte `at`. */
export function readWall(dv: DataView, at: number): { alongCm: number; face: FrontFace } {
  const face = {} as FrontFace;
  for (const f of WALL_FACE_FIELDS) face[f.name] = readField(dv, at, f);
  return { alongCm: readField(dv, at, ALONG), face };
}
