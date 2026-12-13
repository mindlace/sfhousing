import { readFileSync } from 'node:fs';
import { rawPath, type LockEntry } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { csvCannotRun, streamCsv } from '../lib/csv';

export interface LotRow {
  blklot: string;
  mapblklot: string;
  active: boolean;
  lon: number | null;
  lat: number | null;
}
/** polygons[p][r] is one ring as flat [lon, lat, lon, lat, ...]; ring 0 is the outer ring. */
export interface Outline {
  blklot: string;
  mapblklot: string;
  bbox: [number, number, number, number];
  polygons: number[][][];
}

const COLUMNS = ['mapblklot', 'blklot', 'active', 'centroid_latitude', 'centroid_longitude'];

const num = (s: string | undefined): number | null => {
  const t = (s ?? '').trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

/** Every row of the City's lot attributes, in page order. */
export async function readLotRows(entry: LockEntry, rawDir: string): Promise<LotRow[]> {
  const out: LotRow[] = [];
  for (const f of entry.files) {
    let at: Record<string, number> | null = null;
    await streamCsv(rawPath(rawDir, f), (fields, i) => {
      if (i === 0) {
        const head = fields.map((h) => h.trim());
        at = {};
        for (const c of COLUMNS) {
          const k = head.indexOf(c);
          if (k < 0) throw new CannotRun(`${entry.id}: ${f.name} has no column ${c}`);
          at[c] = k;
        }
        return;
      }
      if (!at || (fields.length === 1 && fields[0] === '')) return;
      const get = (c: string): string => fields[at![c]] ?? '';
      out.push({
        blklot: get('blklot').trim(),
        mapblklot: get('mapblklot').trim(),
        active: get('active').trim().toLowerCase() === 'true',
        lon: num(get('centroid_longitude')),
        lat: num(get('centroid_latitude'))
      });
    }).catch(csvCannotRun(entry.id, f.name));
  }
  return out;
}

type Position = number[];
const flat = (ring: Position[]): number[] => ring.flatMap((p) => [p[0], p[1]]);

/** The outlines of the current lots, a page at a time; a feature with no geometry is counted. */
export function readOutlines(
  entry: LockEntry,
  rawDir: string
): { outlines: Outline[]; noGeometry: number } {
  const outlines: Outline[] = [];
  let noGeometry = 0;
  for (const f of entry.files) {
    let doc: {
      features?: {
        properties?: { mapblklot?: string; blklot?: string };
        geometry?: { type?: string; coordinates?: Position[][][] | Position[][] } | null;
      }[];
    };
    try {
      doc = JSON.parse(readFileSync(rawPath(rawDir, f), 'utf8'));
    } catch (e) {
      throw new CannotRun(`${entry.id}: ${f.name} is not JSON (${(e as Error).message})`);
    }
    if (!Array.isArray(doc.features)) throw new CannotRun(`${entry.id}: ${f.name} has no features`);
    for (const ft of doc.features) {
      const g = ft.geometry;
      if (!g || !g.coordinates) {
        noGeometry++;
        continue;
      }
      const polys =
        g.type === 'Polygon'
          ? [g.coordinates as Position[][]]
          : g.type === 'MultiPolygon'
            ? (g.coordinates as Position[][][])
            : null;
      if (!polys) {
        noGeometry++;
        continue;
      }
      const polygons = polys.map((p) => p.map(flat));
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const p of polygons)
        for (const r of p)
          for (let i = 0; i < r.length; i += 2) {
            if (r[i] < x0) x0 = r[i];
            if (r[i] > x1) x1 = r[i];
            if (r[i + 1] < y0) y0 = r[i + 1];
            if (r[i + 1] > y1) y1 = r[i + 1];
          }
      outlines.push({
        blklot: String(ft.properties?.blklot ?? '').trim(),
        mapblklot: String(ft.properties?.mapblklot ?? '').trim(),
        bbox: [x0, y0, x1, y1],
        polygons
      });
    }
  }
  return { outlines, noGeometry };
}
