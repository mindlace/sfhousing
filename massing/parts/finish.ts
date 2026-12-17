import { extents, inscribedWidthM, neighbours, spanOf } from './raster';
import { CHANGE_BY_KIND, isBuiltKind, OPEN_KINDS, PART_RULES } from './rules';
import type { CutState } from './state';
import type { Part, PartCut } from './types';

/**
 * Turns the drafts into parts: stories, floor, joins, sizes, frontage, lit sides, homes held
 * and change. A part's depth and width are its own: a street bar's or a deep block's depth is
 * the span of its own distance from the street (no setback, no ragged edge), its width its
 * plate over that depth.
 */
export function finish(
  st: CutState,
  courtOf: Uint8Array,
  ragged: Uint8Array,
  homes: number
): PartCut {
  const { g, cells, cellArea, drafts, voxelPart, maxStories, frontDist } = st;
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
    const box = extents(g, d.cells);
    let widthM = box.widthM;
    let depthM = box.depthM;
    if (d.kind === 'street-bar' || d.kind === 'deep-block') {
      const own = d.cells.filter((k) => !ragged[k]);
      depthM = spanOf(frontDist, own, g.cellM);
      widthM = (own.length * cellArea) / depthM;
    } else if (d.kind === 'side-wing') {
      depthM = spanOf(frontDist, d.cells, g.cellM);
      widthM = plateM2 / depthM;
    } else if (d.kind === 'rear-bar') {
      depthM = spanOf(g.toRear, d.cells, g.cellM);
      widthM = plateM2 / depthM;
    } else if (d.kind === 'court') {
      widthM = inscribedWidthM(g, d.cells);
    } else if (d.kind === 'rear-yard') {
      depthM = spanOf(g.toRear, d.cells, g.cellM);
    }
    const frontageM = isBuiltKind(d.kind)
      ? d.cells.filter((k) => frontDist[k] < g.cellM).length * g.cellM
      : 0;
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
