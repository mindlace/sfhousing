// A small polygon to triangles, using every point of its outline. earcut can drop points in the
// middle of a straight side, and a square's sides carry its neighbours' corners there.

/** Points by number, right-handed: counter-clockwise outlines have positive area. */
export interface Points {
  xs: ArrayLike<number>;
  ys: ArrayLike<number>;
}

/** Twice the signed area of a, b, c. */
const turn = ({ xs, ys }: Points, a: number, b: number, c: number) =>
  (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]);

const same = ({ xs, ys }: Points, a: number, b: number) =>
  a === b || (xs[a] === xs[b] && ys[a] === ys[b]);

/** Twice the signed area of an outline. */
export function doubleArea(p: Points, loop: readonly number[]): number {
  let sum = 0;
  for (let i = 1; i + 1 < loop.length; i++) sum += turn(p, loop[0], loop[i], loop[i + 1]);
  return sum;
}

export function isInside(p: Points, loop: readonly number[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi, xj, yj] = [p.xs[loop[i]], p.ys[loop[i]], p.xs[loop[j]], p.ys[loop[j]]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether u is on the segment a, b, given that the three are in line. */
const between = ({ xs, ys }: Points, a: number, b: number, u: number) =>
  Math.min(xs[a], xs[b]) <= xs[u] &&
  xs[u] <= Math.max(xs[a], xs[b]) &&
  Math.min(ys[a], ys[b]) <= ys[u] &&
  ys[u] <= Math.max(ys[a], ys[b]);

/** Whether segments a, b and c, d meet anywhere but at a shared end. */
function blocks(p: Points, a: number, b: number, c: number, d: number): boolean {
  if (same(p, a, c) || same(p, a, d) || same(p, b, c) || same(p, b, d)) return false;
  const [ta, tb, tc, td] = [turn(p, c, d, a), turn(p, c, d, b), turn(p, a, b, c), turn(p, a, b, d)];
  if (ta * tb < 0 && tc * td < 0) return true;
  return (
    (tc === 0 && between(p, a, b, c)) ||
    (td === 0 && between(p, a, b, d)) ||
    (ta === 0 && between(p, c, d, a)) ||
    (tb === 0 && between(p, c, d, b))
  );
}

/** Whether `to` is on the inner side of the corner at place i of an outline. */
function facesIn(p: Points, loop: readonly number[], i: number, to: number): boolean {
  const n = loop.length;
  const [before, at, after] = [loop[(i + n - 1) % n], loop[i], loop[(i + 1) % n]];
  const left = turn(p, at, after, to) >= 0;
  const right = turn(p, before, at, to) >= 0;
  return turn(p, before, at, after) > 0 ? left && right : left || right;
}

/** Joins the holes to the outline by the shortest clear bridge, one at a time. */
function bridged(p: Points, outline: readonly number[], holes: readonly number[][]): number[] {
  let loop = [...outline];
  const left = holes.map((h) => [...h]);
  while (left.length > 0) {
    const pairs: { i: number; hole: number; k: number; d: number }[] = [];
    loop.forEach((v, i) =>
      left.forEach((h, hole) =>
        h.forEach((u, k) => {
          const d = Math.hypot(p.xs[u] - p.xs[v], p.ys[u] - p.ys[v]);
          pairs.push({ i, hole, k, d });
        })
      )
    );
    pairs.sort((a, b) => a.d - b.d);
    const isClear = ({ i, hole, k }: (typeof pairs)[0]) =>
      facesIn(p, loop, i, left[hole][k]) &&
      ![loop, ...left].some((ring) =>
        ring.some((v, m) => blocks(p, loop[i], left[hole][k], v, ring[(m + 1) % ring.length]))
      );
    const { i, hole, k } = pairs.find(isClear) ?? pairs[0];
    const [h] = left.splice(hole, 1);
    loop = [...loop.slice(0, i + 1), ...h.slice(k), ...h.slice(0, k + 1), ...loop.slice(i)];
  }
  return loop;
}

/** Whether the corner at place i can be cut off: it turns left and no point is in or on it. */
function isEar(p: Points, loop: readonly number[], i: number): boolean {
  const n = loop.length;
  const [a, b, c] = [loop[(i + n - 1) % n], loop[i], loop[(i + 1) % n]];
  if (!(turn(p, a, b, c) > 0)) return false;
  const opensTo = (u: number) => turn(p, a, b, u) > 0 && turn(p, b, c, u) > 0;
  return !loop.some((u, k) => {
    // the outline can touch itself at the tip: then another part of it may cross the corner
    if (k !== i && same(p, u, b))
      return opensTo(loop[(k + n - 1) % n]) || opensTo(loop[(k + 1) % n]);
    if (same(p, u, a) || same(p, u, b) || same(p, u, c)) return false;
    return turn(p, a, b, u) >= 0 && turn(p, b, c, u) >= 0 && turn(p, c, a, u) >= 0;
  });
}

/**
 * The triangles of an outline (counter-clockwise) with its holes (clockwise), put on `out`. Every
 * point of either is a corner of some triangle, so pieces that share a side do not crack.
 */
export function triangulate(
  p: Points,
  outline: readonly number[],
  holes: readonly number[][],
  out: number[]
): void {
  let loop = holes.length > 0 ? bridged(p, outline, holes) : [...outline];
  let at = 0;
  while (loop.length > 3) {
    const n = loop.length;
    // a spike, out and back along one line, holds nothing
    const spike = loop.findIndex((_, i) => same(p, loop[(i + n - 1) % n], loop[(i + 1) % n]));
    if (spike >= 0) {
      const [tip, back] = [spike, (spike + 1) % n];
      loop = loop.filter((_, i) => i !== tip && i !== back);
      at = 0;
      continue;
    }
    let ear = -1;
    for (let k = 0; k < n && ear < 0; k++) if (isEar(p, loop, (at + k) % n)) ear = (at + k) % n;
    // only rounding leaves none: a flat corner then goes first
    if (ear < 0) {
      const turns = loop.map((v, i) =>
        Math.abs(turn(p, loop[(i + n - 1) % n], v, loop[(i + 1) % n]))
      );
      ear = turns.indexOf(Math.min(...turns));
    }
    out.push(loop[(ear + n - 1) % n], loop[ear], loop[(ear + 1) % n]);
    loop.splice(ear, 1);
    // past the next point, so the ears go round and not into a fan
    at = ear + 1;
  }
  if (loop.length === 3) out.push(loop[0], loop[1], loop[2]);
}
