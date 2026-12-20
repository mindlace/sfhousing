// The sfir/1 infrared tile: the City's 2023 near-infrared photo resampled onto one 500 m LiDAR tile
// of EPSG:7131 (row 0 = south edge). Raw cache only, never published.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export interface ImageryTile {
  tx: number;
  ty: number;
  sizeM: number;
  resM: number;
  /** n x n cells, n = sizeM / resM: near-infrared, 0 to 255. */
  nir: Uint8Array;
  /** Red band, same cells. */
  red: Uint8Array;
  /** 1 where a photo covers the cell, else 0 (and the cell's bands are 0). */
  covered: Uint8Array;
}

const MAGIC = [0x73, 0x66, 0x69, 0x72]; // sfir
const VERSION = 1;
const PLANES = ['nir', 'red', 'covered'] as const;

/** Cells along one side of the tile. */
export function imageryCells(t: Pick<ImageryTile, 'sizeM' | 'resM'>): number {
  return Math.round(t.sizeM / t.resM);
}

export function encodeImageryTile(t: ImageryTile): Uint8Array {
  const header = new TextEncoder().encode(
    JSON.stringify({ tx: t.tx, ty: t.ty, sizeM: t.sizeM, resM: t.resM, crs: 'EPSG:7131' })
  );
  const sections = PLANES.map((k) => gzipSync(t[k], { level: 6 }));
  const out = new Uint8Array(9 + header.length + sections.reduce((n, s) => n + 4 + s.length, 0));
  const dv = new DataView(out.buffer);
  out.set(MAGIC, 0);
  out[4] = VERSION;
  dv.setUint32(5, header.length, true);
  out.set(header, 9);
  let p = 9 + header.length;
  for (const s of sections) {
    dv.setUint32(p, s.length, true);
    out.set(s, p + 4);
    p += 4 + s.length;
  }
  return out;
}

export function decodeImageryTile(b: Uint8Array): ImageryTile {
  if (b.length < 9 || MAGIC.some((m, i) => b[i] !== m)) throw new Error('sfir: bad magic');
  if (b[4] !== VERSION) throw new Error(`sfir: unsupported version ${b[4]}`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const hlen = dv.getUint32(5, true);
  if (9 + hlen > b.length) throw new Error('sfir: truncated header');
  const h = JSON.parse(new TextDecoder().decode(b.subarray(9, 9 + hlen))) as {
    tx: number;
    ty: number;
    sizeM: number;
    resM: number;
  };
  const cells = imageryCells(h) ** 2;
  let p = 9 + hlen;
  const planes: Record<(typeof PLANES)[number], Uint8Array> = {
    nir: new Uint8Array(0),
    red: new Uint8Array(0),
    covered: new Uint8Array(0)
  };
  for (const k of PLANES) {
    if (p + 4 > b.length) throw new Error(`sfir: truncated ${k} plane`);
    const len = dv.getUint32(p, true);
    if (p + 4 + len > b.length) throw new Error(`sfir: truncated ${k} plane`);
    let raw: Buffer;
    try {
      raw = gunzipSync(b.subarray(p + 4, p + 4 + len));
    } catch {
      throw new Error(`sfir: corrupt ${k} plane`);
    }
    if (raw.length !== cells) {
      throw new Error(`sfir: ${k} plane has ${raw.length} cells, expected ${cells}`);
    }
    planes[k] = new Uint8Array(raw);
    p += 4 + len;
  }
  return { tx: h.tx, ty: h.ty, sizeM: h.sizeM, resM: h.resM, ...planes };
}

/** `nir.u8`, `red.u8`, `covered.u8` and `tile.json` under `dir`: a tile as sfh_lidar.imagery writes. */
export function writeImageryPlanes(t: ImageryTile, dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const k of PLANES) writeFileSync(join(dir, `${k}.u8`), t[k]);
  writeFileSync(
    join(dir, 'tile.json'),
    JSON.stringify({
      tx: t.tx,
      ty: t.ty,
      sizeM: t.sizeM,
      resM: t.resM,
      n: imageryCells(t),
      covered: t.covered.reduce((n, c) => n + c, 0)
    })
  );
}
