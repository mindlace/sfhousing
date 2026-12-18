import { STORY_M } from '../geom/massing';
import { components, extents, median, neighbours, onEdge } from './raster';
import { PART_RULES } from './rules';
import type { CutState } from './state';

export interface Levels {
  /** The base's top story (0 when there is no base). */
  baseTop: number;
  /** Each cell's top for the plan parts: below any stepped top over it. */
  lowerTop: Int32Array;
  /** A cell above the base that no tower holds: what the plan rules cut. */
  rest: (k: number) => boolean;
}

/**
 * The cut by level: (1) the base, (2) towers, (3) stepped tops, each added as drafts. A base is
 * the lowest band of 1 to baseMaxStories stories over most of the built cells that carries
 * taller parts on under half its plate, or on up to baseCarryTall of it when they rise
 * towerRise stories or more. A tower is a compact plate rising towerRise stories or more above
 * what it stands on, at least as tall in that rise as its short side. A stepped top is fewer
 * than towerRise stories on a plate under stepShare of the one below and inside it.
 */
export function cutLevels(st: CutState): Levels {
  const { g, cells, built, builtCount, maxStories } = st;

  // (1) the base
  let baseTop = 0;
  for (let h = 1; h <= PART_RULES.baseMaxStories && builtCount; h++) {
    let plate = 0;
    const taller: number[] = [];
    for (let k = 0; k < cells; k++) {
      if (!built(k)) continue;
      if (g.stories[k] >= h) plate++;
      if (g.stories[k] > h) taller.push(g.stories[k]);
    }
    const carries =
      taller.length > 0 &&
      (taller.length < PART_RULES.baseCarry * plate ||
        (taller.length <= PART_RULES.baseCarryTall * plate &&
          median(taller) - h >= PART_RULES.towerRise));
    if (
      plate >= PART_RULES.baseCover * builtCount &&
      carries &&
      maxStories >= h + PART_RULES.baseRise
    ) {
      baseTop = h;
      break;
    }
  }
  if (baseTop) {
    const part = st.add('base', []);
    for (let k = 0; k < cells; k++)
      if (built(k)) {
        st.drafts[part].cells.push(k);
        st.assign(part, k, 0, Math.min(baseTop, g.stories[k]));
      }
  }
  const body = (k: number): boolean => built(k) && g.stories[k] > baseTop;

  // (2) towers: the lowest threshold at which a compact plate rises well above what is round it
  const towerOf = new Int32Array(cells).fill(-1);
  const towers: number[][] = [];
  const levels = [...new Set(Array.from(g.stories).filter((s) => s > baseTop))].sort(
    (a, b) => a - b
  );
  for (const level of levels) {
    const found = components(g, (k) => body(k) && towerOf[k] < 0 && g.stories[k] >= level);
    for (const plate of found) {
      const { widthM, depthM } = extents(g, plate);
      const shortM = Math.min(widthM, depthM);
      const longM = Math.max(widthM, depthM);
      if (shortM < PART_RULES.towerMinSideM || longM >= PART_RULES.towerMaxAspect * shortM)
        continue;
      if (plate.length * st.cellArea < PART_RULES.towerFill * widthM * depthM) continue;
      const inPlate = new Set(plate);
      const round: number[] = [];
      let lowest = Infinity;
      for (const k of plate) {
        lowest = Math.min(lowest, g.stories[k]);
        for (const r of neighbours(g, k)) if (!inPlate.has(r) && built(r)) round.push(g.stories[r]);
      }
      const standsOn = Math.max(round.length ? median(round) : 0, baseTop);
      const rise = lowest - standsOn;
      if (rise < PART_RULES.towerRise) continue;
      if (!standsOn && lowest < PART_RULES.towerAloneStories) continue;
      if (rise * STORY_M < PART_RULES.towerTall * shortM) continue;
      // with no base under it, a compact building whole is no tower unless it stands alone, or
      // is a high-rise: towerHighStories or more, at least as tall as its longer side
      const alone =
        lowest >= PART_RULES.towerAloneStories &&
        st.builtCount < PART_RULES.towerAloneCover * st.lotCount;
      const highRise = lowest >= PART_RULES.towerHighStories && rise * STORY_M >= longM;
      if (
        !baseTop &&
        plate.length >= PART_RULES.towerMaxShare * st.builtCount &&
        !alone &&
        !highRise
      )
        continue;
      for (const k of plate) towerOf[k] = towers.length;
      towers.push(plate);
    }
  }

  // (3) stepped tops, in each tower and each connected mass of the rest
  const lowerTop = new Int32Array(cells);
  for (let k = 0; k < cells; k++) lowerTop[k] = g.stories[k];
  const inside = (upper: number[], lower: Set<number>): boolean => {
    let frontUpper = Infinity;
    let frontLower = Infinity;
    for (const k of upper) frontUpper = Math.min(frontUpper, st.frontDist[k]);
    for (const k of lower) frontLower = Math.min(frontLower, st.frontDist[k]);
    if (frontUpper - frontLower >= PART_RULES.stepBackM) return true;
    return upper.every((k) => !onEdge(g, k) && neighbours(g, k).every((r) => lower.has(r)));
  };
  type Step = { cells: number[]; from: number };
  /** The steps in a mass from story `from` up, the lowest first; none is towerRise or taller. */
  const findSteps = (mass: number[], from: number): Step[] => {
    for (let s = from; s < maxStories; s++) {
      const plate = mass.filter((k) => g.stories[k] > s);
      const upper = plate.filter((k) => g.stories[k] > s + 1);
      if (!upper.length) return [];
      if (upper.length >= PART_RULES.stepShare * plate.length) continue;
      if (!inside(upper, new Set(plate))) continue;
      const above = findSteps(upper, s + 1);
      // its own stories end where the next step up begins
      const ownTop = new Map(upper.map((k) => [k, g.stories[k]]));
      for (const step of above)
        for (const k of step.cells) ownTop.set(k, Math.min(ownTop.get(k)!, step.from));
      // what rises towerRise stories or more is no stepped top: a tower, or the plan's
      if (Math.max(...ownTop.values()) - (s + 1) >= PART_RULES.towerRise) continue;
      return [{ cells: upper, from: s + 1 }, ...above];
    }
    return [];
  };
  const rest = (k: number): boolean => body(k) && towerOf[k] < 0;
  const steps = [
    ...towers.flatMap((tower) => findSteps(tower, baseTop)),
    ...components(g, rest).flatMap((mass) => findSteps(mass, baseTop))
  ];
  for (const step of steps)
    for (const k of step.cells) lowerTop[k] = Math.min(lowerTop[k], step.from);

  for (const tower of towers) {
    const part = st.add('tower', tower);
    for (const k of tower) st.assign(part, k, baseTop, lowerTop[k]);
  }
  for (const step of steps) {
    const part = st.add('stepped-top', step.cells);
    for (const k of step.cells) st.assign(part, k, step.from, g.stories[k]);
  }
  return { baseTop, lowerTop, rest };
}
