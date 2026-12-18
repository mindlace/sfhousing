import type { Pt } from '../geom/frame';
import { inscribedWidthM, neighbours } from './raster';
import { CHANGE_BY_KIND, isBuiltKind, OPEN_KINDS, PART_RULES } from './rules';
import type { CutState } from './state';
import type { Part, PartCut } from './types';

/**
 * Turns the drafts into parts: stories, floor, joins, sizes, frontage, lit sides, homes held
 * and change. A part's width and depth are its own spans along and away from its main street
 * side (see frameOf); a street bar's leave its ragged edge out, and a court's width is the widest
 * it is inside.
 */
export function finish(
  st: CutState,
  courtOf: Uint8Array,
  ragged: Uint8Array,
  homes: number
): PartCut {
  const { g, cells, cellArea, drafts, voxelPart, maxStories } = st;
  const voxels = new Array<number>(drafts.length).fill(0);
  const from = new Array<number>(drafts.length).fill(Infinity);
  const to = new Array<number>(drafts.length).fill(0);
  const joins = drafts.map(() => new Set<number>());
  const link = (a: number, b: number): void => {
    if (a < 0 || b < 0 || a === b) return;
    joins[a].add(b);
    joins[b].add(a);
  };
  const partAt = (k: number, s: number): number =>
    s < g.stories[k] && g.inLot[k] ? voxelPart[k * maxStories + s] : -1;
  for (let k = 0; k < cells; k++) {
    const stories = g.inLot[k] ? g.stories[k] : 0;
    const i = k % g.nx;
    for (let s = 0; s < stories; s++) {
      const part = voxelPart[k * maxStories + s];
      voxels[part]++;
      from[part] = Math.min(from[part], s + 1);
      to[part] = Math.max(to[part], s + 1);
      if (s + 1 < stories) link(part, voxelPart[k * maxStories + s + 1]);
      if (i < g.nx - 1) link(part, partAt(k + 1, s));
      if (k + g.nx < cells) link(part, partAt(k + g.nx, s));
    }
  }
  // open ground joins the parts whose first story stands beside it
  const openPart = new Int32Array(cells).fill(-1);
  drafts.forEach((d, p) => {
    if (OPEN_KINDS.includes(d.kind)) for (const k of d.cells) openPart[k] = p;
  });
  for (let k = 0; k < cells; k++)
    if (openPart[k] >= 0) for (const r of neighbours(g, k)) link(openPart[k], partAt(r, 0));

  const totalFloor = voxels.reduce((s, v) => s + v, 0) * cellArea;
  const parts: Part[] = drafts.map((d, p) => {
    const plateM2 = d.cells.length * cellArea;
    const floorAreaM2 = voxels[p] * cellArea;
    const own = d.kind === 'street-bar' ? d.cells.filter((k) => !ragged[k]) : d.cells;
    const frame = frameOf(st, own.length ? own : d.cells);
    const widthM = d.kind === 'court' ? inscribedWidthM(g, d.cells) : frame.widthM;
    const depthM = frame.depthM;
    const frontageM = isBuiltKind(d.kind) ? frame.frontageM : 0;
    const lit: Part['litSides'] = [];
    if (d.kind === 'tower' || d.kind === 'stepped-top') lit.push('all');
    else if (isBuiltKind(d.kind)) {
      const beside = (test: (r: number) => boolean): boolean =>
        d.cells.some((k) => neighbours(g, k).some(test));
      if (frontageM > 0) lit.push('street');
      if (beside((r) => g.inLot[r] === 1 && g.stories[r] === 0 && !courtOf[r])) lit.push('yard');
      if (beside((r) => courtOf[r] === 1)) lit.push('court');
      if (d.cells.some((k) => g.toRear[k] <= g.cellM)) lit.push('rear');
    }
    const open = !isBuiltKind(d.kind);
    return {
      kind: d.kind,
      cells: Uint32Array.from(d.cells),
      fromStory: open ? 0 : from[p],
      toStory: open ? 0 : to[p],
      floorAreaM2,
      widthM,
      depthM,
      plateM2,
      frontageM,
      litSides: lit,
      joins: [...joins[p]].sort((a, b) => a - b),
      homesHeld: totalFloor ? (homes * floorAreaM2) / totalFloor : 0,
      change: CHANGE_BY_KIND[d.kind]
    };
  });

  // a run: two or more parts of one kind on the same stories with plates within likeShare
  const groups = new Map<string, Part[]>();
  for (const p of parts) {
    const key = `${p.kind}:${p.fromStory}:${p.toStory}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  for (const group of groups.values())
    for (const p of group)
      if (
        group.some(
          (q) =>
            q !== p &&
            Math.abs(q.plateM2 - p.plateM2) <= PART_RULES.likeShare * Math.max(q.plateM2, p.plateM2)
        )
      )
        p.change = 'repeated';

  const otherFloor = parts.filter((p) => p.kind === 'other').reduce((s, p) => s + p.floorAreaM2, 0);
  return { parts, voxelPart, otherShare: totalFloor ? otherFloor / totalFloor : 0 };
}

/**
 * A part's frontage and own size. On a street side, take the part's nearest cell at each 1 m
 * position along the side: the position counts when that cell is within barMaxSetbackM of the
 * side and nothing else is built between them, so a bay, stoop or notch changes nothing. Its
 * frontage is the length of the positions that count, summed over sides. Its main side
 * is the one it has most frontage on, else the one most of its cells are nearest, else (a lot
 * with no street side) the lot's front along x. Width and depth are the spans of its cells along
 * and across the main side, cell edge to cell edge.
 */
export function frameOf(
  st: CutState,
  cells: readonly number[]
): { frontageM: number; widthM: number; depthM: number } {
  const { g, streetSide, sideDir } = st;
  const centre = (k: number): Pt => {
    const i = k % g.nx;
    return [(i + 0.5) * g.cellM, ((k - i) / g.nx + 0.5) * g.cellM];
  };
  const along = (p: Pt, dir: Pt): number => p[0] * dir[0] + p[1] * dir[1];
  const frontage = sideDir.map(() => 0);
  const nearest = sideDir.map(() => 0);
  const inPart = new Set(cells);
  for (const k of cells)
    if (streetSide[k] >= 0 && streetSide[k] < sideDir.length) nearest[streetSide[k]]++;
  for (let s = 0; s < sideDir.length; s++) {
    // the part's nearest cell to the side at each 1 m position along it
    const best = new Map<number, { k: number; d: number; to: Pt }>();
    for (const k of cells) {
      const p = centre(k);
      let d = Infinity;
      let to: Pt = p;
      for (const [a, b] of st.sideEdges[s]) {
        const q = closestOn(p, a, b);
        const dq = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (dq < d) {
          d = dq;
          to = q;
        }
      }
      const bin = Math.floor(along(p, sideDir[s]) / g.cellM);
      const held = best.get(bin);
      if (!held || d < held.d) best.set(bin, { k, d, to });
    }
    let count = 0;
    for (const { k, d, to } of best.values()) {
      if (d - g.cellM / 2 > PART_RULES.barMaxSetbackM) continue;
      // nothing else built between it and the street
      const p = centre(k);
      let clear = true;
      for (let t = g.cellM; t < d - g.cellM / 2 && clear; t += g.cellM / 2) {
        const x = p[0] + ((to[0] - p[0]) * t) / d;
        const y = p[1] + ((to[1] - p[1]) * t) / d;
        const i = Math.floor(x / g.cellM);
        const j = Math.floor(y / g.cellM);
        if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) break;
        const r = j * g.nx + i;
        if (g.inLot[r] && g.stories[r] > 0 && !inPart.has(r)) clear = false;
      }
      if (clear) count++;
    }
    frontage[s] = count * g.cellM;
  }
  const frontageM = frontage.reduce((sum, f) => sum + f, 0);
  let main = -1;
  if (sideDir.length) {
    const score = frontageM ? frontage : nearest;
    main = score.indexOf(Math.max(...score));
  }
  const dir: Pt = main >= 0 ? sideDir[main] : [1, 0];
  const across: Pt = [-dir[1], dir[0]];
  const span = (axis: Pt): number => {
    let low = Infinity;
    let high = -Infinity;
    for (const k of cells) {
      const v = along(centre(k), axis);
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
    return cells.length ? high - low + g.cellM : 0;
  };
  return { frontageM, widthM: span(dir), depthM: span(across) };
}

function closestOn(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return [a[0] + t * dx, a[1] + t * dy];
}
