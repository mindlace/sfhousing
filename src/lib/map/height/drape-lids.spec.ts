import { describe, expect, it } from 'vitest';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { LAT0, LNG0, M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { DRAPE_STEP_M, splitEdge, type Sheet } from '../ground/drape';
import { hillGrid } from '../test/hill-grid';
import { makeSyntheticLimits } from '../test/synthetic-limits';
import type { StagedBuild } from './city';
import {
  createContourDrape,
  createLidDrape,
  drapeContours,
  drapeLids,
  flatWalls,
  type DrapedLids
} from './drape-lids';
import { storiesToM } from './room';
import { runLids, scene, synthBlocks, tinyLimits } from './test/fixtures';
import type { HeightLids, LabelSet } from './types';

/** 60 m deep hollows 140 to 190 m apart: slopes to 90%. */
const waves = (e: number, n: number) => 60 + 40 * Math.sin(e / 45) * Math.cos(n / 60);
const view = { spanM: 3300 };
/** Every block of 3 × 2 lots at a limit of its own, with exceptions and paint. */
const { lids } = makeSyntheticLimits(1);
const g = hillGrid(waves, { ...view, at: [-122.401, 37.789] });
/** The city's own fabric: districts of one limit, 1 lot in 60 an exception. */
const fabric = scene(synthBlocks(-1500, -1500, 3000, 3000));
const full = runLids(fabric.input);
const around = hillGrid(waves, { ...view, at: [LNG0, LAT0] });
const tiny = tinyLimits().lids;

const draped = drapeLids(lids, g);
const onFull = drapeLids(full, around);
const onTiny = drapeLids(tiny, around);

const limitOf = (l: HeightLids, piece: number) => storiesToM(l.pieces.stories[piece]);
const at = (xyz: ArrayLike<number>, i: number) => `${xyz[3 * i]} ${xyz[3 * i + 1]}`;

/** The most a sheet is off the ground plus its offset, read at 21 points of each triangle. */
function worstGap(s: Sheet, grid: GroundGrid, offsetM: number): number {
  let worst = 0;
  const p = s.positions;
  for (let t = 0; t < s.indices.length; t += 3) {
    const [a, b, c] = [3 * s.indices[t], 3 * s.indices[t + 1], 3 * s.indices[t + 2]];
    for (let i = 0; i <= 5; i++)
      for (let j = 0; i + j <= 5; j++) {
        const mix = (k: number) => (p[a + k] * i + p[b + k] * j + p[c + k] * (5 - i - j)) / 5;
        worst = Math.max(worst, Math.abs(mix(2) - offsetM - groundAt(grid, mix(0), mix(1))));
      }
  }
  return worst;
}

/** A sheet's own rim: the edges only one of its triangles has, as `from|to` of `lng lat`. */
function openEdges(s: Sheet): Map<string, [number, number]> {
  const open = new Map<string, [number, number]>();
  for (let t = 0; t < s.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const [a, b] = [s.indices[t + k], s.indices[t + ((k + 1) % 3)]];
      if (!open.delete(`${b}|${a}`)) open.set(`${a}|${b}`, [a, b]);
    }
  return open;
}

/** The heights the sheets have at each place, exact. */
function heightsAt(d: DrapedLids): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const { sheet } of d.sheets)
    for (let i = 0; i < sheet.positions.length / 3; i++) {
      const key = at(sheet.positions, i);
      const z = sheet.positions[3 * i + 2];
      const seen = out.get(key);
      if (seen) seen.add(z);
      else out.set(key, new Set([z]));
    }
  return out;
}

/** The heights of the sheets at a point inside them. */
function lidsOver(d: DrapedLids, lng: number, lat: number): number[] {
  const out: number[] = [];
  for (const { sheet } of d.sheets) {
    const p = sheet.positions;
    for (let t = 0; t < sheet.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => 3 * sheet.indices[t + k]);
      const area = (i: number, j: number, x: number, y: number) =>
        (p[j] - p[i]) * (y - p[i + 1]) - (p[j + 1] - p[i + 1]) * (x - p[i]);
      const whole = area(a, b, p[c], p[c + 1]);
      const [u, v] = [area(b, c, lng, lat) / whole, area(c, a, lng, lat) / whole];
      if (u >= 0 && v >= 0 && u + v <= 1)
        out.push(u * p[a + 2] + v * p[b + 2] + (1 - u - v) * p[c + 2]);
    }
  }
  return out;
}

function unitsOf<T>(b: StagedBuild<T>): { units: number; result: T } {
  let units = 1;
  while (!b.step(0, () => 0)) units++;
  return { units, result: b.result() };
}

describe('drapeLids', () => {
  it('keeps every lid within 1 m of its limit above the ground', () => {
    for (const [l, grid, d] of [
      [lids, g, draped],
      [full, around, onFull]
    ] as const) {
      expect(d.sheets).toHaveLength(l.faces.length);
      expect(d.sheets.map((s) => s.piece)).toEqual(l.faces.map((f) => f.piece));
      const worst = Math.max(...d.sheets.map((s) => worstGap(s.sheet, grid, limitOf(l, s.piece))));
      expect(worst).toBeLessThanOrEqual(1);
      expect(worst).toBeGreaterThan(0);
    }
  });

  it('leaves no crack between two lids that share an edge', () => {
    // the ground under each lid's rim, by edge
    const rims = new Map<string, number[]>();
    for (const { piece, sheet } of draped.sheets)
      for (const [a, b] of openEdges(sheet).values()) {
        const [p, z] = [sheet.positions, limitOf(lids, piece)];
        const key = `${at(p, a)}|${at(p, b)}`;
        expect(rims.has(key)).toBe(false);
        rims.set(key, [p[3 * a + 2] - z, p[3 * b + 2] - z]);
      }
    const faces = new Map<string, [number, number][]>();
    for (const f of lids.faces)
      for (const r of f.rings)
        for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
          if (r[i] === r[j] && r[i + 1] === r[j + 1]) continue;
          const ends: [number, number][] = [[r[j], r[j + 1]], [r[i], r[i + 1]]]; // prettier-ignore
          faces.set(ends.map((p) => p.join(' ')).join('|'), ends);
        }
    let shared = 0;
    for (const [key, [a, b]] of faces) {
      if (!faces.has(key.split('|').reverse().join('|'))) continue;
      shared++;
      const line = [a, ...splitEdge(g, a, b), b].map((p) => p.join(' '));
      for (let i = 1; i < line.length; i++) {
        const [here, there] = [
          rims.get(`${line[i - 1]}|${line[i]}`)!,
          rims.get(`${line[i]}|${line[i - 1]}`)!
        ];
        expect(here[0]).toBeCloseTo(there[1], 9);
        expect(here[1]).toBeCloseTo(there[0], 9);
      }
    }
    expect(shared).toBeGreaterThan(1000);
  });

  it('ends each wall on the lids it joins, at both ends', () => {
    const { walls } = draped;
    expect(walls.count).toBeGreaterThan(lids.walls.count);
    expect([walls.a.length, walls.b.length, walls.z.length]).toEqual([
      2 * walls.count,
      2 * walls.count,
      4 * walls.count
    ]);
    const heights = heightsAt(draped);
    /** Whether a lid is there: the walls are in single precision, 0.01 mm off here. */
    const isAt = (zs: Set<number>, z: number) => [...zs].some((lid) => Math.abs(lid - z) < 1e-4);
    for (let i = 0; i < walls.count; i++)
      for (const [end, lowAt] of [
        [walls.a, 4 * i],
        [walls.b, 4 * i + 2]
      ] as const) {
        const lid = heights.get(`${end[2 * i]} ${end[2 * i + 1]}`)!;
        expect(isAt(lid, walls.z[lowAt])).toBe(true);
        expect(isAt(lid, walls.z[lowAt + 1])).toBe(true);
        const ground = groundAt(g, end[2 * i], end[2 * i + 1]);
        expect(walls.z[lowAt + 1] - ground).toBeCloseTo(limitOf(lids, walls.piece[i]), 3);
        expect(walls.z[lowAt]).toBeLessThan(walls.z[lowAt + 1]);
      }
  });

  it('keeps rims and labels on their lid', () => {
    const { rims } = draped;
    expect(rims.piece).toEqual(lids.rims.piece);
    expect(rims.kind).toEqual(lids.rims.kind);
    expect(rims.starts).toHaveLength(lids.rims.starts.length);
    const edges = new Map<number, Set<string>>();
    for (const { piece, sheet } of draped.sheets) {
      const own = edges.get(piece) ?? new Set();
      edges.set(piece, own);
      const p = sheet.positions;
      for (const [a, b] of openEdges(sheet).values())
        for (const [from, to] of [
          [a, b],
          [b, a]
        ])
          own.add(`${at(p, from)} ${p[3 * from + 2]}|${at(p, to)} ${p[3 * to + 2]}`);
    }
    const r = rims.positions;
    for (let k = 0; k + 1 < rims.starts.length; k++)
      for (let v = rims.starts[k]; v + 1 < rims.starts[k + 1]; v++)
        expect(
          edges
            .get(rims.piece[k])!
            .has(`${at(r, v)} ${r[3 * v + 2]}|${at(r, v + 1)} ${r[3 * v + 5]}`)
        ).toBe(true);

    const labelled = (from: LabelSet, to: LabelSet) => {
      expect({ ...to, position: null }).toEqual({ ...from, position: null });
      expect(to.text.length).toBeGreaterThan(0);
      for (let i = 0; i < to.text.length; i++) {
        const [lng, lat, z] = to.position.subarray(3 * i, 3 * i + 3);
        expect([lng, lat]).toEqual([...from.position.subarray(3 * i, 3 * i + 2)]);
        expect(lidsOver(onTiny, lng, lat).some((lid) => Math.abs(lid - z) <= 1)).toBe(true);
      }
    };
    labelled(tiny.labels, onTiny.labels);
    labelled(tiny.paintLabels, onTiny.paintLabels);
  });

  it('drapes a full 3 km view', () => {
    const triangles = onFull.sheets.reduce((n, s) => n + s.sheet.indices.length / 3, 0);
    expect(triangles).toBeLessThan(300_000);
    expect(triangles).toBeGreaterThan(2 * full.faces.length);
  });

  it('goes a little at a time, to the same lids', () => {
    const { units, result } = unitsOf(createLidDrape(lids, g));
    expect(units).toBeGreaterThan(50);
    expect(result).toEqual(draped);
  });

  it('cuts one lid of 3 km into many steps', () => {
    const [w, s, e, n] = fabric.input.bbox;
    const one: HeightLids = {
      ...tiny,
      faces: [{ piece: 0, rings: [Float64Array.of(w, s, e, s, e, n, w, n, w, s)] }]
    };
    expect(unitsOf(createLidDrape(one, around)).units).toBeGreaterThan(20);
  });
});

describe('drapeContours', () => {
  it('drapes contours on the ground', () => {
    const { city } = fabric;
    const c = drapeContours(city, around);
    const metres = (i: number, j: number) =>
      Math.hypot(
        (c.positions[3 * i] - c.positions[3 * j]) * M_PER_DEG_LNG,
        (c.positions[3 * i + 1] - c.positions[3 * j + 1]) * M_PER_DEG_LAT
      );
    expect(c.starts).toHaveLength(city.chains.starts.length);
    for (let k = 0; k + 1 < c.starts.length; k++) {
      const [from, to] = [c.starts[k], c.starts[k + 1]];
      const points = new Set<string>();
      for (let i = from; i < to; i++) {
        points.add(at(c.positions, i));
        const [lng, lat, z] = c.positions.subarray(3 * i, 3 * i + 3);
        expect(z).toBe(groundAt(around, lng, lat));
        if (i > from) expect(metres(i, i - 1)).toBeLessThanOrEqual(DRAPE_STEP_M + 1e-6);
      }
      const given = city.chains;
      for (let i = given.starts[k]; i < given.starts[k + 1]; i++)
        expect(points.has(`${given.positions[2 * i]} ${given.positions[2 * i + 1]}`)).toBe(true);
    }
    expect(c.labels.text).toBe(city.labels.text);
    for (let i = 0; i < c.labels.text.length; i++) {
      const [lng, lat, z] = c.labels.position.subarray(3 * i, 3 * i + 3);
      expect(z).toBe(groundAt(around, lng, lat));
    }
    const { units, result } = unitsOf(createContourDrape(city, around));
    expect(units).toBeGreaterThan(1);
    expect(result).toEqual(c);
  });
});

describe('flatWalls', () => {
  it('gives both ends of a wall its low and high', () => {
    const w = flatWalls(tiny.walls);
    expect(w.count).toBe(tiny.walls.count);
    expect(w.count).toBeGreaterThan(0);
    expect([w.a, w.b, w.piece]).toEqual([tiny.walls.a, tiny.walls.b, tiny.walls.piece]);
    for (let i = 0; i < w.count; i++) {
      const [lo, hi] = [tiny.walls.zLo[i], tiny.walls.zHi[i]];
      expect([...w.z.subarray(4 * i, 4 * i + 4)]).toEqual([lo, hi, lo, hi]);
    }
  });
});
