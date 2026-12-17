import { components, inscribedWidthM, neighbours, spanOf, squaredDistanceTo } from './raster';
import { PART_RULES } from './rules';
import type { CutState } from './state';
import type { Levels } from './levels';
import type { PartKind } from './types';

/** The plan cut's result beside its drafts: the cells added as a street bar's ragged edge. */
export interface Plan {
  ragged: Uint8Array;
}

/**
 * (4) The rest by plan position, over its voxels from the base's top to under any stepped top:
 * deep blocks, street bars, rear bars and side wings by distance and width; what is left is
 * `other`. One part per kind and connected piece (street bars also per street side).
 */
export function cutPlan(st: CutState, { baseTop, lowerTop, rest }: Levels): Plan {
  const { g, cells, cellArea, built, frontDist, streetSide, sides } = st;
  const kindOf = new Array<PartKind | null>(cells).fill(null);
  const ragged = new Uint8Array(cells);

  /** Where the built share along a distance starts (within setbackM) and how far it runs. */
  const reach = (values: ArrayLike<number>, region: readonly number[], setbackM: number) => {
    let farthest = 0;
    for (let k = 0; k < cells; k++)
      if (g.inLot[k]) farthest = Math.max(farthest, Math.floor(values[k] / g.cellM));
    const bins = farthest + 1;
    const ground = new Float64Array(bins);
    const hit = new Float64Array(bins);
    const inRegion = new Uint8Array(cells);
    for (const k of region) inRegion[k] = 1;
    for (let k = 0; k < cells; k++) {
      if (!g.inLot[k]) continue;
      const bin = Math.floor(values[k] / g.cellM);
      ground[bin]++;
      if (inRegion[k]) hit[bin]++;
    }
    const share = Array.from(ground, (n, b) => (n ? hit[b] / n : 0));
    const peak = Math.max(0, ...share);
    if (!peak) return null;
    const start = share.findIndex((v) => v >= PART_RULES.barDrop * peak);
    if (start * g.cellM > setbackM) return null;
    let end = start;
    while (end < bins && share[end] >= PART_RULES.barDrop * peak) end++;
    return { startM: start * g.cellM, depthM: (end - start) * g.cellM };
  };

  // deep blocks: the solid core of a mass on a street, too far from light (deepBlockCells)
  const restCells: number[] = [];
  for (let k = 0; k < cells; k++) if (rest(k)) restCells.push(k);
  for (const k of deepBlockCells(st, rest)) kindOf[k] = 'deep-block';
  const barCells = restCells.filter((k) => kindOf[k] === null);

  const street = reach(frontDist, barCells, PART_RULES.barMaxSetbackM);
  if (street) {
    for (const k of barCells)
      if (frontDist[k] < street.startM + street.depthM) kindOf[k] = 'street-bar';
    // a ragged back edge: a shallow piece behind a street bar is the bar's own back
    const behind = barCells.filter((k) => kindOf[k] === null);
    const isBehind = new Uint8Array(cells);
    for (const k of behind) isBehind[k] = 1;
    for (const piece of components(g, (k) => isBehind[k] === 1, behind))
      if (
        spanOf(frontDist, piece, g.cellM) <= PART_RULES.barRaggedM &&
        piece.some((k) => neighbours(g, k).some((r) => kindOf[r] === 'street-bar'))
      )
        for (const k of piece) {
          kindOf[k] = 'street-bar';
          ragged[k] = 1;
        }
  }
  const rear = reach(g.toRear, barCells, PART_RULES.rearMaxSetbackM);
  if (rear) {
    const candidates = barCells.filter(
      (k) => kindOf[k] === null && g.toRear[k] < rear.startM + rear.depthM
    );
    const isCandidate = new Uint8Array(cells);
    for (const k of candidates) isCandidate[k] = 1;
    // lot cells over the bar's span of distance from the rear
    const spanGround = (bar: number[]): number => {
      let low = Infinity;
      let high = -Infinity;
      for (const k of bar) {
        low = Math.min(low, g.toRear[k]);
        high = Math.max(high, g.toRear[k]);
      }
      let n = 0;
      for (let k = 0; k < cells; k++)
        if (g.inLot[k] && g.toRear[k] >= low && g.toRear[k] <= high) n++;
      return n;
    };
    for (const bar of components(g, (k) => isCandidate[k] === 1, candidates)) {
      if (bar.some((k) => frontDist[k] < g.cellM)) continue;
      const depthM = spanOf(g.toRear, bar, g.cellM);
      // a length along the back: longer than deep, or across most of the lot where it stands
      const alongM = (bar.length * cellArea) / depthM;
      const lotAlongM = (spanGround(bar) * cellArea) / depthM;
      if (alongM < depthM && alongM < PART_RULES.rearAcross * lotAlongM) continue;
      if (!isBack(bar)) continue;
      for (const k of bar) kindOf[k] = 'rear-bar';
    }
  }
  // a wing runs from a bar or a deep block
  const isBar = (k: number): boolean =>
    kindOf[k] === 'street-bar' || kindOf[k] === 'rear-bar' || kindOf[k] === 'deep-block';
  const left = barCells.filter((k) => kindOf[k] === null);
  const isLeft = new Uint8Array(cells);
  for (const k of left) isLeft[k] = 1;
  for (const piece of components(g, (k) => isLeft[k] === 1, left)) {
    const lengthM = spanOf(frontDist, piece, g.cellM);
    const widthM = (piece.length * cellArea) / lengthM;
    const touchesBar = piece.some((k) => neighbours(g, k).some(isBar));
    const wing = touchesBar && widthM <= PART_RULES.wingMaxWidthM && widthM <= lengthM;
    if (wing) for (const k of piece) kindOf[k] = 'side-wing';
    else splitPiece(piece);
  }

  /** The next cell along the axis, on the side farther from the street; -1 off the grid. */
  function awayFromStreet(
    k: number,
    step: number,
    sameLine: (k: number, r: number) => boolean
  ): number {
    let best = -1;
    for (const r of [k + step, k - step])
      if (sameLine(k, r) && (best < 0 || frontDist[r] > frontDist[best])) best = r;
    if (best >= 0 && frontDist[best] <= frontDist[k] && g.inLot[best]) return -1;
    return best;
  }

  /** Cells run back along y when most of them face a street side lying along x. */
  function runsBackAlongY(piece: readonly number[]): boolean {
    let facingX = 0;
    for (const k of piece) {
      const edge = sides[streetSide[k]];
      if (!edge || Math.abs(edge[1][0] - edge[0][0]) >= Math.abs(edge[1][1] - edge[0][1]))
        facingX++;
    }
    return facingX * 2 >= piece.length;
  }

  /** The building's back: from most of the strip's back edge, nothing built further back. */
  function isBack(strip: readonly number[]): boolean {
    const backIsY = runsBackAlongY(strip);
    const step = backIsY ? g.nx : 1;
    const sameLine = (k: number, r: number): boolean =>
      backIsY ? r >= 0 && r < cells : r >= 0 && Math.floor(r / g.nx) === Math.floor(k / g.nx);
    const inStrip = new Set(strip);
    let edges = 0;
    let clear = 0;
    for (const k of strip) {
      const away = awayFromStreet(k, step, sameLine);
      if (away >= 0 && inStrip.has(away)) continue;
      edges++;
      let r = away;
      let blocked = false;
      while (r >= 0 && g.inLot[r]) {
        if (built(r)) {
          blocked = true;
          break;
        }
        r = awayFromStreet(r, step, sameLine);
      }
      if (!blocked) clear++;
    }
    return edges > 0 && clear * 2 >= edges;
  }

  /**
   * A piece that is no wing whole is taken apart by its runs of cells: a strip at most a wing
   * wide across and longer back is a wing where it joins a bar; one at most that deep and longer
   * across, with open ground behind most of its back edge, is the building's rear bar; the rest
   * is `other`.
   */
  function splitPiece(piece: number[]): void {
    const inPiece = new Uint8Array(cells);
    for (const k of piece) inPiece[k] = 1;
    const runX = new Int32Array(cells);
    const runY = new Int32Array(cells);
    for (let j = 0; j < g.ny; j++)
      for (let i = 0; i < g.nx;) {
        if (!inPiece[j * g.nx + i]) {
          i++;
          continue;
        }
        let end = i;
        while (end < g.nx && inPiece[j * g.nx + end]) end++;
        for (let x = i; x < end; x++) runX[j * g.nx + x] = end - i;
        i = end;
      }
    for (let i = 0; i < g.nx; i++)
      for (let j = 0; j < g.ny;) {
        if (!inPiece[j * g.nx + i]) {
          j++;
          continue;
        }
        let end = j;
        while (end < g.ny && inPiece[end * g.nx + i]) end++;
        for (let y = j; y < end; y++) runY[y * g.nx + i] = end - j;
        j = end;
      }
    const backIsY = runsBackAlongY(piece);
    const wingCells = PART_RULES.wingMaxWidthM / g.cellM;
    const role = new Uint8Array(cells); // 1 cross strip, 2 strip running back
    for (const k of piece) {
      const back = backIsY ? runY[k] : runX[k];
      const across = backIsY ? runX[k] : runY[k];
      if (back <= wingCells && across > back) role[k] = 1;
      else if (across <= wingCells && back >= across) role[k] = 2;
    }
    for (const strip of components(g, (k) => role[k] === 1, piece)) {
      const back = isBack(strip);
      for (const k of strip) kindOf[k] = back ? 'rear-bar' : null;
    }
    for (const strip of components(g, (k) => role[k] === 2, piece)) {
      const joinsBar = strip.some((k) => neighbours(g, k).some(isBar));
      for (const k of strip) kindOf[k] = joinsBar ? 'side-wing' : 'other';
    }
    for (const k of piece) if (kindOf[k] === null) kindOf[k] = 'other';
  }

  // one part per kind, connected piece and (for street bars) street side; a piece under
  // minPartM2 joins the touching piece it shares most cell sides with
  const sideKey = (k: number): number => (kindOf[k] === 'street-bar' ? streetSide[k] : -1);
  const label = new Int32Array(cells).fill(-1);
  const pieces: number[][] = [];
  for (let k = 0; k < cells; k++) {
    if (!rest(k) || label[k] >= 0) continue;
    const own = components(
      g,
      (r) => rest(r) && kindOf[r] === kindOf[k] && sideKey(r) === sideKey(k),
      [k]
    )[0];
    for (const r of own) label[r] = pieces.length;
    pieces.push(own);
  }
  const smallest = pieces
    .map((piece, id) => ({ id, size: piece.length }))
    .filter((p) => p.size * cellArea < PART_RULES.minPartM2)
    .sort((x, y) => x.size - y.size || x.id - y.id);
  for (const { id } of smallest) {
    const contacts = new Map<number, number>();
    for (const k of pieces[id])
      for (const r of neighbours(g, k))
        if (label[r] >= 0 && label[r] !== id)
          contacts.set(label[r], (contacts.get(label[r]) ?? 0) + 1);
    if (!contacts.size) continue;
    const into = [...contacts].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
    const to = pieces[into][0];
    for (const k of pieces[id]) {
      label[k] = into;
      kindOf[k] = kindOf[to];
      streetSide[k] = streetSide[to];
    }
    pieces[into] = [...pieces[into], ...pieces[id]].sort((x, y) => x - y);
    pieces[id] = [];
  }
  for (const kind of ['street-bar', 'deep-block', 'side-wing', 'rear-bar', 'other'] as const)
    for (const own of pieces) {
      if (!own.length || kindOf[own[0]] !== kind) continue;
      const part = st.add(kind, own);
      for (const k of own) st.assign(part, k, baseTop, lowerTop[k]);
    }
  return { ragged };
}

/**
 * The deep blocks' cells: of each connected mass of the rest on a street (starting within
 * barMaxSetbackM of it), what holds a disc barLitDepthM across, with light wells no wider than
 * wellMaxM counted solid, grown back over the mass by barRaggedM at most; a leftover piece lying
 * wholly within coreReachM of that is the block's too. What the disc cannot
 * reach (the legs of an L or a U, thin ends, anything under barLitDepthM across) is left to the
 * bars and wings. It reads the mass alone: not the number of streets or which is nearest.
 */
export function deepBlockCells(st: CutState, rest: (k: number) => boolean): number[] {
  const { g, cells, frontDist } = st;
  const solid = new Uint8Array(cells);
  for (let k = 0; k < cells; k++) if (rest(k)) solid[k] = 1;
  // light wells: holes enclosed by the rest, too narrow to light a plan
  const notRest = (k: number): boolean => g.inLot[k] === 1 && !rest(k);
  for (const hole of components(g, notRest)) {
    const enclosed = hole.every(
      (k) => neighbours(g, k).every((r) => rest(r) || notRest(r)) && neighbours(g, k).length === 4
    );
    if (enclosed && inscribedWidthM(g, hole) <= PART_RULES.wellMaxM)
      for (const k of hole) solid[k] = 1;
  }
  const radius = PART_RULES.barLitDepthM / 2 / g.cellM;
  const reach = radius * radius;
  // the opening: cells the disc fits round, then every cell the fitted discs cover
  const toOpen = squaredDistanceTo(g, (k) => !solid[k], true);
  const centre = new Uint8Array(cells);
  let any = false;
  for (let k = 0; k < cells; k++)
    if (solid[k] && toOpen[k] > reach) {
      centre[k] = 1;
      any = true;
    }
  if (!any) return [];
  const toCentre = squaredDistanceTo(g, (k) => centre[k] === 1, false);
  const grow = PART_RULES.barRaggedM / g.cellM;
  const opened = (k: number): boolean => toCentre[k] <= reach;
  const toOpened = squaredDistanceTo(g, opened, false);
  const out: number[] = [];
  for (const mass of components(g, rest)) {
    let front = Infinity;
    for (const k of mass) front = Math.min(front, frontDist[k]);
    if (front - g.cellM / 2 > PART_RULES.barMaxSetbackM) continue;
    const inCore = new Set(mass.filter((k) => toOpened[k] <= grow * grow));
    if (!inCore.size) continue;
    out.push(...inCore);
    // a leftover lying wholly within coreReachM of the core is the block's own; a leg runs on
    const near = (PART_RULES.coreReachM / g.cellM) ** 2;
    const left = new Set(mass.filter((k) => !inCore.has(k)));
    for (const piece of components(g, (k) => left.has(k), [...left]))
      if (piece.every((k) => toOpened[k] <= near)) out.push(...piece);
  }
  return out;
}
