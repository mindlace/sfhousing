import { components } from './raster';
import { PART_RULES } from './rules';
import type { CutState } from './state';

/**
 * (5) Open ground: a piece walled on courtSides sides or more (half its cells in each direction
 * see a building) is a court; else, where it touches the rear, its cells nearer the rear than
 * the front are a rear yard; the rest is plain ground, no part. Returns the court cells.
 */
export function cutGround(st: CutState): Uint8Array {
  const { g, cells, built, builtCount, frontDist } = st;
  const open = (k: number): boolean => g.inLot[k] === 1 && g.stories[k] === 0;
  const walled = [0, 1, 2, 3].map(() => new Uint8Array(cells));
  const scan = (dir: number, di: number, dj: number): void => {
    const iStart = di > 0 ? 0 : g.nx - 1;
    const jStart = dj > 0 ? 0 : g.ny - 1;
    if (di !== 0)
      for (let j = 0; j < g.ny; j++) {
        let wall = false;
        for (let i = iStart; i >= 0 && i < g.nx; i += di) {
          const k = j * g.nx + i;
          if (!g.inLot[k]) wall = false;
          else if (built(k)) wall = true;
          else walled[dir][k] = wall ? 1 : 0;
        }
      }
    else
      for (let i = 0; i < g.nx; i++) {
        let wall = false;
        for (let j = jStart; j >= 0 && j < g.ny; j += dj) {
          const k = j * g.nx + i;
          if (!g.inLot[k]) wall = false;
          else if (built(k)) wall = true;
          else walled[dir][k] = wall ? 1 : 0;
        }
      }
  };
  scan(0, 1, 0);
  scan(1, -1, 0);
  scan(2, 0, 1);
  scan(3, 0, -1);
  const courtOf = new Uint8Array(cells);
  const yards: number[][] = [];
  for (const piece of components(g, open)) {
    const sides = walled.filter((w) => piece.filter((k) => w[k]).length * 2 >= piece.length).length;
    if (builtCount && sides >= PART_RULES.courtSides) {
      for (const k of piece) courtOf[k] = 1;
      st.add('court', piece);
      continue;
    }
    if (!piece.some((k) => g.toRear[k] <= g.cellM)) continue;
    const yard = piece.filter((k) => g.toRear[k] <= frontDist[k]);
    if (yard.length) yards.push(yard);
  }
  for (const yard of yards) st.add('rear-yard', yard);
  return courtOf;
}
