// `npx tsx scripts/mesh-tile-measure.ts <datasetDir> [--json]`: what a mesh tile archive costs, a
// line per zoom (z12 to z15): its tiles, triangles and vertices, the bytes the archive stores
// (each tile gzipped, as the archive holds it) in all, a median tile, the 90th percentile and the
// largest, the stored bytes a triangle and each section's share of that (a section's bytes are
// its parts' bytes joined and gzipped alone at level 9, so the sections need not sum to the stored
// bytes a triangle: the header and piece table are in none, and the stored tile is one gzip
// stream over every section), the triangles, vertices and bytes of the house fronts' parts where a
// zoom has any (in the zoom's totals too; their bytes are the tile with those parts alone, gzipped),
// and the time `decodeMeshTile` takes on an inflated tile. A report,
// never a gate. Exit 2 when the archive is missing or cannot be read
// (an archive of an older version is named as such).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PMTiles, tileIdToZxy } from 'pmtiles';
import {
  MESH_FAR_MIN_Z,
  MESH_TILE_MAX_Z,
  MESH_TILE_SECTIONS,
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  meshTileSections,
  type MeshTileSection
} from '../src/lib/data/mesh-tile';
import { NodeFileSource } from '../pipeline/lib/pmtiles-file';

export const MESH_TILES_FILE = 'mesh-tiles.pmtiles';

export interface ZoomMeasure {
  z: number;
  tiles: number;
  triangles: number;
  vertices: number;
  storedBytes: number;
  medianBytes: number;
  p90Bytes: number;
  maxBytes: number;
  bytesPerTriangle: number;
  sectionBytesPerTriangle: Record<MeshTileSection, number>;
  /** The house fronts' parts alone, which are in every figure above too. */
  fronts: { triangles: number; vertices: number; storedBytes: number };
  decodeMs: { p50: number; p95: number; max: number };
}

/** The value at the given percentile of a list sorted ascending (nearest rank). */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

interface Accumulator {
  stored: number[];
  triangles: number;
  vertices: number;
  sections: Record<MeshTileSection, number>;
  fronts: ZoomMeasure['fronts'];
  decode: number[];
}

/** Every zoom's measure, z12 to z15 (a zoom the archive has no tile at is left out). */
export async function measureMeshTiles(archive: string): Promise<ZoomMeasure[]> {
  const source = new NodeFileSource(archive);
  const pmtiles = new PMTiles(source);
  const header = await pmtiles.getHeader();
  const entries = await pmtiles.cache.getDirectory(
    source,
    header.rootDirectoryOffset,
    header.rootDirectoryLength,
    header
  );
  const byZoom = new Map<number, Accumulator>();
  for (let z = MESH_FAR_MIN_Z; z <= MESH_TILE_MAX_Z; z++) {
    byZoom.set(z, {
      stored: [],
      triangles: 0,
      vertices: 0,
      sections: Object.fromEntries(MESH_TILE_SECTIONS.map((s) => [s, 0])) as Record<
        MeshTileSection,
        number
      >,
      fronts: { triangles: 0, vertices: 0, storedBytes: 0 },
      decode: []
    });
  }
  for (const entry of entries) {
    if (entry.runLength === 0)
      throw new Error(`${archive}: a leaf directory, not written by build`);
    const stored = await source.getBytes(header.tileDataOffset + entry.offset, entry.length);
    const gzipped = new Uint8Array(stored.data);
    const inflated = new Uint8Array(gunzipSync(gzipped));
    for (let id = entry.tileId; id < entry.tileId + entry.runLength; id++) {
      const acc = byZoom.get(tileIdToZxy(id)[0]);
      if (!acc) continue;
      acc.stored.push(gzipped.length);
      const t0 = performance.now();
      const tile = decodeMeshTile(inflated);
      acc.decode.push(performance.now() - t0);
      for (const p of tile.parts) {
        acc.triangles += p.indices.length / 3;
        acc.vertices += p.vertices.length / MESH_VERTEX_BYTES;
      }
      const parts = tile.parts.filter((p) => p.walls);
      for (const p of parts) {
        acc.fronts.triangles += p.indices.length / 3;
        acc.fronts.vertices += p.vertices.length / MESH_VERTEX_BYTES;
      }
      if (parts.length) {
        const alone = encodeMeshTile({ ...tile, parts });
        acc.fronts.storedBytes += gzipSync(alone, { level: 9 }).length;
      }
      const sections = meshTileSections(inflated);
      for (const s of MESH_TILE_SECTIONS) {
        const bytes = concat(sections[s]);
        // an empty section costs nothing, though its gzip has a header
        if (bytes.length) acc.sections[s] += gzipSync(bytes, { level: 9 }).length;
      }
    }
  }
  const out: ZoomMeasure[] = [];
  for (const [z, acc] of byZoom) {
    if (acc.stored.length === 0) continue;
    const sizes = [...acc.stored].sort((a, b) => a - b);
    const times = [...acc.decode].sort((a, b) => a - b);
    const storedBytes = sizes.reduce((n, b) => n + b, 0);
    const per = (n: number) => (acc.triangles === 0 ? 0 : n / acc.triangles);
    out.push({
      z,
      tiles: sizes.length,
      triangles: acc.triangles,
      vertices: acc.vertices,
      storedBytes,
      medianBytes: percentile(sizes, 50),
      p90Bytes: percentile(sizes, 90),
      maxBytes: sizes[sizes.length - 1],
      bytesPerTriangle: per(storedBytes),
      sectionBytesPerTriangle: Object.fromEntries(
        MESH_TILE_SECTIONS.map((s) => [s, per(acc.sections[s])])
      ) as Record<MeshTileSection, number>,
      fronts: acc.fronts,
      decodeMs: {
        p50: percentile(times, 50),
        p95: percentile(times, 95),
        max: times[times.length - 1]
      }
    });
  }
  return out;
}

/** One line per zoom. */
export function formatMeshTileMeasure(m: ZoomMeasure[]): string {
  return (
    m
      .map((z) => {
        const sections = MESH_TILE_SECTIONS.map(
          (s) => `${s}=${z.sectionBytesPerTriangle[s].toFixed(2)}`
        );
        const { triangles, vertices, storedBytes } = z.fronts;
        const fronts = triangles
          ? `fronts triangles=${triangles} vertices=${vertices} stored=${storedBytes} `
          : '';
        return (
          `z${z.z} tiles=${z.tiles} triangles=${z.triangles} vertices=${z.vertices} ` +
          `stored=${z.storedBytes} median=${z.medianBytes} p90=${z.p90Bytes} max=${z.maxBytes} ` +
          `bytes/triangle=${z.bytesPerTriangle.toFixed(2)} (${sections.join(' ')}) ` +
          fronts +
          `decode p50=${z.decodeMs.p50.toFixed(2)}ms p95=${z.decodeMs.p95.toFixed(2)}ms ` +
          `max=${z.decodeMs.max.toFixed(2)}ms`
        );
      })
      .join('\n') + '\n'
  );
}

export interface MeasureIo {
  out(line: string): void;
  err(line: string): void;
}

const CONSOLE_IO: MeasureIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line)
};

const USAGE = 'usage: npx tsx scripts/mesh-tile-measure.ts <datasetDir> [--json]';
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function main(argv: string[], io: MeasureIo = CONSOLE_IO): Promise<0 | 2> {
  const json = argv.includes('--json');
  const rest = argv.filter((a) => a !== '--json');
  if (rest.length !== 1 || rest[0].startsWith('--')) {
    io.err(`mesh-tile-measure: ${USAGE}`);
    return 2;
  }
  const archive = join(rest[0], MESH_TILES_FILE);
  if (!existsSync(archive)) {
    io.err(`mesh-tile-measure: ${archive} is missing`);
    return 2;
  }
  try {
    const measures = await measureMeshTiles(archive);
    io.out(json ? JSON.stringify(measures, null, 2) : formatMeshTileMeasure(measures).trimEnd());
    return 0;
  } catch (e) {
    io.err(`mesh-tile-measure: ${archive}: ${messageOf(e)}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(`mesh-tile-measure: ${messageOf(e)}`);
      process.exitCode = 2;
    }
  );
}
