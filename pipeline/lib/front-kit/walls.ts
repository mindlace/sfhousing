// The walls of a front's floors of rooms: their windows, and the balconies under them.
import { FRONT_FLAG, FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { Stretch } from './layouts.js';
import { EPS, FOOT, lengthOf, middleOf, type Span } from './levels.js';
import {
  balcony,
  wallLook,
  windowRow,
  type Band,
  type KitSolid,
  type Opening,
  type Panel,
  type WindowRow
} from './parts.js';
import type { Plot } from './plot.js';

export interface UpperWalls {
  /** The balconies of every wall built so far. */
  slabs: KitSolid[];
  /** The panels of a stretch from `lowM` to the roof, its windows from `leastFloor` up. */
  panelsOf(stretch: Stretch, lowM: number, leastFloor?: number): Panel[];
  /**
   * The bands of a wall with a row of windows from floor `lowest` up: one, or with balconies the
   * floor that has them apart from those under and over it, for a rail is drawn on a whole face.
   */
  bandsOf(
    span: Span,
    o: {
      v: number;
      lowest: number;
      row: WindowRow;
      kind: number;
      isWide?: boolean;
      hasBalconies?: boolean;
    }
  ): Band[];
  /** The windows of a wall: with balconies no wider than leaves these room beside them. */
  rowOf(span: Span, w: { windowM: number; hasBalconies?: boolean }): WindowRow;
}

export function upperWalls(p: Plot, door: Opening | null): UpperWalls {
  const { site, limits, tone, wallV, edgeFlag } = p;
  const { at, pavementAlong, openFloor, floorsFrom, blank } = p;
  const { firstM, floorM, floors, roofM } = p.levels;
  const slabs: KitSolid[] = [];

  const bandsOf: UpperWalls['bandsOf'] = (span, o) => {
    const { v, lowest, row, kind } = o;
    const band = (from: number, to: number, flags = 0): Band => {
      const highM = to === floors ? roofM : firstM + to * floorM;
      const look = wallLook(kind, floorsFrom(from, highM), tone, {
        row,
        flags: flags | (o.isWide ? FRONT_FLAG.wide : 0) | (to === floors ? edgeFlag : 0)
      });
      return { highM, look };
    };
    const { overFloorM, thickM, clearM, pastM } = FRONT_KIT.balcony;
    const cellM = lengthOf(span) / row.columns;
    const leastM = pavementAlong(span)[1] + clearM + thickM - overFloorM;
    const floor = Math.max(lowest, Math.ceil((leastM - firstM) / floorM - EPS));
    const isRailed =
      o.hasBalconies &&
      floor < floors &&
      // clear of the next one, and of what stands forward beside the wall
      cellM - row.windowM >= 2 * (pastM + FRONT_KIT.leastM) - EPS &&
      slabs.length + row.columns <= limits.balconies;
    if (!isRailed) return [band(lowest, floors)];
    for (let k = 0; k < row.columns; k++) {
      const middleU = span[0] + (k + 0.5) * cellM;
      const reachM = row.windowM / 2 + pastM;
      const place = at([middleU - reachM, middleU + reachM]);
      slabs.push(
        balcony({ ...place, wallV: v, floorM: firstM + floor * floorM + overFloorM, tone })
      );
    }
    return [
      ...(floor > lowest ? [band(lowest, floor)] : []),
      band(floor, floor + 1, FRONT_FLAG.rail),
      ...(floor + 1 < floors ? [band(floor + 1, floors)] : [])
    ];
  };

  /** Where a stretch is cut so that a climbing pavement hides less of it; never at the door. */
  const piecesOf = (span: Span): Span[] => {
    const [low, high] = pavementAlong(span);
    const count =
      openFloor(span) > 0
        ? Math.max(1, Math.ceil((high - low) / FRONT_KIT.windows.splitClimbM))
        : 1;
    const { leastM } = FRONT_KIT.windows;
    const own = door && [door.from - FRONT_KIT.leastM, door.to + FRONT_KIT.leastM];
    const seams: number[] = [span[0]];
    for (let k = 1; k < count; k++) {
      let u = span[0] + (lengthOf(span) * k) / count;
      if (own && u > own[0] && u < own[1]) u = u < middleOf([own[0], own[1]]) ? own[0] : own[1];
      if (u - seams.at(-1)! >= leastM && span[1] - u >= leastM) seams.push(u);
    }
    return seams.map((from, k) => [from, seams[k + 1] ?? span[1]]);
  };

  const rowOf: UpperWalls['rowOf'] = (span, w) => {
    const lengthM = lengthOf(span);
    const railedM = lengthM - 2 * (FRONT_KIT.balcony.pastM + FRONT_KIT.leastM);
    return windowRow(
      lengthM,
      w.hasBalconies && railedM >= FRONT_KIT.windows.leastM
        ? Math.min(w.windowM, railedM)
        : w.windowM,
      site.corner ? { pitchM: FRONT_KIT.corner.pitchM } : {}
    );
  };

  const panelsOf: UpperWalls['panelsOf'] = (stretch, lowM, leastFloor = 0) => {
    const { span, windowM, hasBalconies, isWide } = stretch;
    if (windowM === 0) return [blank(span, lowM, roofM)];
    return piecesOf(span).flatMap((piece): Panel[] => {
      const lowest = Math.max(leastFloor, openFloor(piece));
      const row = rowOf(piece, stretch);
      const isShort = stretch.isEven && row.windowM < windowM - EPS;
      if (lowest >= floors || row.columns === 0 || isShort) return [blank(piece, lowM, roofM)];
      const kind = site.corner ? FRONT_KIND.side : p.wallKind;
      const bands = bandsOf(piece, { v: wallV, lowest, row, kind, isWide, hasBalconies });
      return bands.map((band, k) => ({
        ...at(piece),
        lowM: k === 0 ? lowM : bands[k - 1].highM,
        ...band
      }));
    });
  };
  return { slabs, panelsOf, bandsOf, rowOf };
}

/** The panels over the lowest wall, with the door in them where it stands in a floor of rooms. */
export function roomPanels(
  p: Plot,
  walls: UpperWalls,
  layout: { doorU: number; stretches: readonly Stretch[] },
  o: { hasDoor: boolean; isRaised: boolean }
): Panel[] {
  const { isRooms } = p.levels;
  const { seamM } = p;
  // the door's own floor has no window over it: the door stands in it
  const takesFloor = o.hasDoor && (o.isRaised || isRooms);
  return layout.stretches.flatMap((stretch): Panel[] => {
    const [from, to] = stretch.span;
    if (!takesFloor || layout.doorU <= from || layout.doorU >= to)
      return walls.panelsOf(stretch, isRooms ? FOOT : seamM);
    return [
      ...(o.isRaised && isRooms ? [p.blank(stretch.span, FOOT, seamM)] : []),
      ...walls.panelsOf(stretch, o.isRaised ? seamM : FOOT, 1)
    ];
  });
}
