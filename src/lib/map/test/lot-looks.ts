// Test helpers for lot looks: square lots in metres and a `LotLooks` built from plain records.
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { OPEN_DAY } from '$lib/timelapse/time';
import type { LotLookKind, LotLooks, SHARED_BUILDING_MARK } from '../types';

export type Ring = [number, number][];

/** A closed, clockwise square of `sideM` metres, its south-west corner `dxM`, `dyM` from `origin`. */
export function squareLot(origin: [number, number], sideM: number, dxM = 0, dyM = 0): Ring {
  const x0 = origin[0] + dxM / M_PER_DEG_LNG;
  const y0 = origin[1] + dyM / M_PER_DEG_LAT;
  const dx = sideM / M_PER_DEG_LNG;
  const dy = sideM / M_PER_DEG_LAT;
  // Clockwise in lng/lat (y up): SW, NW, NE, SE, SW.
  return [
    [x0, y0],
    [x0, y0 + dy],
    [x0 + dx, y0 + dy],
    [x0 + dx, y0],
    [x0, y0]
  ];
}

export interface LookRecord {
  kind: LotLookKind;
  ring: Ring;
  from?: number;
  to?: number;
  anchor?: [number, number];
  markOf?: LotLookKind | typeof SHARED_BUILDING_MARK;
  baseM?: number;
  topM?: number;
  floors?: number;
  homes?: number;
  projectId?: string;
  parcelId?: string;
}

/** The ring's vertex mean (closing vertex excluded). */
export function ringMean(ring: Ring): [number, number] {
  const n = ring.length - 1;
  let x = 0;
  let y = 0;
  for (let i = 0; i < n; i++) {
    x += ring[i][0];
    y += ring[i][1];
  }
  return [x / n, y / n];
}

/** `LotLooks` from records, in order; defaults: open window, anchor at the ring's mean. */
export function lotLooksOf(records: LookRecord[]): LotLooks {
  const n = records.length;
  const verts = records.reduce((s, r) => s + r.ring.length, 0);
  const l: LotLooks = {
    kind: new Uint8Array(n),
    from: new Float32Array(n),
    to: new Float32Array(n),
    startIndices: new Uint32Array(n + 1),
    positions: new Float64Array(2 * verts),
    baseM: new Float32Array(n),
    topM: new Float32Array(n),
    floors: new Uint8Array(n),
    anchor: new Float32Array(2 * n),
    homes: new Int16Array(n),
    markOf: new Uint8Array(n),
    projectId: [],
    parcelId: []
  };
  let v = 0;
  records.forEach((r, i) => {
    l.kind[i] = r.kind;
    l.from[i] = r.from ?? 0;
    l.to[i] = r.to ?? OPEN_DAY;
    l.startIndices[i] = v;
    for (const [x, y] of r.ring) {
      l.positions[2 * v] = x;
      l.positions[2 * v + 1] = y;
      v++;
    }
    l.baseM[i] = r.baseM ?? 0;
    l.topM[i] = r.topM ?? 0;
    l.floors[i] = r.floors ?? 0;
    const a = r.anchor ?? ringMean(r.ring);
    l.anchor[2 * i] = a[0];
    l.anchor[2 * i + 1] = a[1];
    l.homes[i] = r.homes ?? 0;
    l.markOf[i] = r.markOf ?? 0;
    l.projectId.push(r.projectId ?? `p${i}`);
    l.parcelId.push(r.parcelId ?? `lot${i}`);
  });
  l.startIndices[n] = v;
  return l;
}
