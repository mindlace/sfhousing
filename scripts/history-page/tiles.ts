/**
 * The dataset's surveyed buildings by lot, read from `buildings.pmtiles` at its highest zoom (the
 * render boxes of docs/dev/building-boxes.md, each with its lot's `parcelId` and its top,
 * `heightM`). A lot's pieces of one height are unioned, so a building that tiles cut at an edge
 * is one ring again. Holes (a courtyard) are dropped: a shape part is one outer ring.
 */
import { statSync } from 'node:fs';
import { VectorTile } from '@mapbox/vector-tile';
import { areaD, FillRule, unionD, type PathD } from 'clipper2-ts';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import { NodeFileSource } from '../../pipeline/lib/pmtiles-file';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '../../src/lib/plan/geometry';

/** By lot: its tile building's rings ([lng, lat], open), one or more per height. */
export type TileParts = Map<string, { ring: [number, number][]; topM: number }[]>;

/** One feature's polygon on a lot: its outer ring and its holes, [lng, lat]. */
export interface TilePiece {
  lot: string;
  topM: number;
  polygon: [number, number][][];
}

/** Millimetres are kept through the union. */
const PRECISION = 3;

/**
 * The pieces of each lot unioned per height, in metres around the first piece's first vertex.
 * Each lot's parts are sorted by height, then by their first vertex.
 */
export function unionByHeight(pieces: TilePiece[]): TileParts {
  const groups = new Map<string, TilePiece[]>();
  for (const p of pieces) {
    const key = `${p.lot}\u0000${p.topM}`;
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  const out: TileParts = new Map();
  for (const list of groups.values()) {
    const origin = list[0].polygon[0][0];
    const toM = ([lng, lat]: [number, number]) => ({
      x: (lng - origin[0]) * M_PER_DEG_LNG,
      y: (lat - origin[1]) * M_PER_DEG_LAT
    });
    const paths: PathD[] = list.flatMap((p) => p.polygon.map((ring) => openRing(ring).map(toM)));
    const merged = unionD(paths, [], FillRule.NonZero, PRECISION);
    if (merged.length === 0) continue;
    // Outer rings share the orientation of the largest; holes have the other.
    const largest = merged.reduce((a, b) => (Math.abs(areaD(b)) > Math.abs(areaD(a)) ? b : a));
    const outerSign = Math.sign(areaD(largest));
    const parts = out.get(list[0].lot) ?? [];
    for (const path of merged) {
      if (Math.sign(areaD(path)) !== outerSign) continue;
      const ring = withoutStraightVertices(path);
      if (ring.length < 3) continue;
      parts.push({
        ring: ring.map(({ x, y }): [number, number] => [
          origin[0] + x / M_PER_DEG_LNG,
          origin[1] + y / M_PER_DEG_LAT
        ]),
        topM: list[0].topM
      });
    }
    out.set(list[0].lot, parts);
  }
  for (const parts of out.values())
    parts.sort(
      (a, b) => a.topM - b.topM || a.ring[0][0] - b.ring[0][0] || a.ring[0][1] - b.ring[0][1]
    );
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** A vertex closer than a millimetre to the line through its neighbours is left out. */
function withoutStraightVertices(path: PathD): PathD {
  let ring = path;
  for (let changed = true; changed && ring.length > 3;) {
    changed = false;
    for (let i = 0; i < ring.length && ring.length > 3; i++) {
      const a = ring[(i + ring.length - 1) % ring.length];
      const b = ring[i];
      const c = ring[(i + 1) % ring.length];
      const length = Math.hypot(c.x - a.x, c.y - a.y);
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (length === 0 || Math.abs(cross) / length < 1e-3) {
        ring = [...ring.slice(0, i), ...ring.slice(i + 1)];
        changed = true;
        i--;
      }
    }
  }
  return ring;
}

/** A ring without its closing vertex. */
function openRing(ring: [number, number][]): [number, number][] {
  const last = ring.at(-1)!;
  return ring.length > 1 && last[0] === ring[0][0] && last[1] === ring[0][1]
    ? ring.slice(0, -1)
    : ring;
}

const tileX = (lng: number, n: number) => Math.floor(((lng + 180) / 360) * n);
const tileY = (lat: number, n: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
};

/** Throws when the file is shorter than its header's sections say: a cut-short copy. */
export async function checkWholeTiles(pmtilesPath: string): Promise<void> {
  const header = await new PMTiles(new NodeFileSource(pmtilesPath)).getHeader();
  const end = Math.max(
    header.rootDirectoryOffset + header.rootDirectoryLength,
    header.jsonMetadataOffset + header.jsonMetadataLength,
    header.leafDirectoryOffset + (header.leafDirectoryLength ?? 0),
    header.tileDataOffset + (header.tileDataLength ?? 0)
  );
  const size = statSync(pmtilesPath).size;
  if (size < end)
    throw new Error(`${pmtilesPath} is cut short: ${size} bytes, its header says ${end}`);
}

/** The tile buildings of `lots`, from every tile of the archive's highest zoom. */
export async function tileBuildings(pmtilesPath: string, lots: Set<string>): Promise<TileParts> {
  await checkWholeTiles(pmtilesPath);
  const archive = new PMTiles(new NodeFileSource(pmtilesPath));
  const header = await archive.getHeader();
  const z = header.maxZoom;
  const n = 2 ** z;
  const pieces: TilePiece[] = [];
  for (let x = tileX(header.minLon, n); x <= tileX(header.maxLon, n); x++)
    for (let y = tileY(header.maxLat, n); y <= tileY(header.minLat, n); y++) {
      const tile = await archive.getZxy(z, x, y);
      if (!tile) continue;
      const layer = new VectorTile(new Pbf(new Uint8Array(tile.data))).layers.buildings;
      for (let i = 0; i < (layer?.length ?? 0); i++) {
        const feature = layer.feature(i);
        const lot = feature.properties.parcelId;
        const topM = Number(feature.properties.heightM);
        if (typeof lot !== 'string' || !lots.has(lot) || !(topM > 0)) continue;
        const geometry = feature.toGeoJSON(x, y, z).geometry;
        if (geometry.type === 'Polygon')
          pieces.push({ lot, topM, polygon: geometry.coordinates as [number, number][][] });
        else if (geometry.type === 'MultiPolygon')
          for (const polygon of geometry.coordinates)
            pieces.push({ lot, topM, polygon: polygon as [number, number][][] });
      }
    }
  return unionByHeight(pieces);
}
