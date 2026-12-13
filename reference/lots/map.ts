import type { DerivedItem } from '../lib/claim';
import { contains } from './contains';
import type { LotRow, Outline } from './file';

export type How = 'active' | 'sub-lot' | 'retired-stated' | 'retired-inside' | 'unmatched';
export interface LotFile {
  rows: Map<string, LotRow>;
  current: Set<string>;
  outlines: Outline[];
}

/** current: each active row's mapblklot. */
export function lotFile(rows: LotRow[], outlines: Outline[]): LotFile {
  const byId = new Map<string, LotRow>();
  const current = new Set<string>();
  for (const r of rows) {
    byId.set(r.blklot, r);
    if (r.active) current.add(r.mapblklot);
  }
  return { rows: byId, current, outlines };
}

export interface Mapping {
  raw: string;
  read: string;
  restored: boolean;
  current: string;
  how: How;
  rows: string[];
}

export function mapLot(raw: string, f: LotFile): Mapping {
  let read = raw.trim().toUpperCase();
  let restored = false;
  if (!f.rows.has(read)) {
    for (const z of ['0', '00', '000']) {
      if (f.rows.has(z + read)) {
        read = z + read;
        restored = true;
        break;
      }
    }
  }
  const row = f.rows.get(read);
  const done = (current: string, how: How, rows: string[]): Mapping => ({
    raw,
    read,
    restored,
    current,
    how,
    rows
  });
  if (!row) return done(read, 'unmatched', []);
  if (row.active) {
    return row.mapblklot === row.blklot
      ? done(row.blklot, 'active', [row.blklot])
      : done(row.mapblklot, 'sub-lot', [row.blklot]);
  }
  if (f.current.has(row.mapblklot)) return done(row.mapblklot, 'retired-stated', [row.blklot]);
  if (row.lon !== null && row.lat !== null) {
    let best: Outline | null = null;
    for (const o of f.outlines) {
      if (!contains(o, row.lon, row.lat)) continue;
      if (
        !best ||
        o.mapblklot < best.mapblklot ||
        (o.mapblklot === best.mapblklot && o.blklot < best.blklot)
      )
        best = o;
    }
    if (best) return done(best.mapblklot, 'retired-inside', [row.blklot, best.blklot]);
  }
  return done(read, 'unmatched', [row.blklot]);
}

/** The mapping as a derived item, resting on the claim that named the lot and the file's rows. */
export function mappingItem(m: Mapping, firstClaim: string): DerivedItem {
  return {
    id: `lot#${m.raw}`,
    origin: 'derived',
    about: { type: 'lot', id: m.raw },
    event: 'link',
    when: null,
    rawWhen: null,
    implausible: null,
    figures: {},
    values: m.restored ? { how: m.how, read: m.read } : { how: m.how },
    link: { type: 'lot', id: m.current },
    rule: { id: `lots/${m.how}`, version: 1 },
    from: [firstClaim, ...m.rows.map((b) => `datasf-parcel-attrs#${b}:row`)]
  };
}
