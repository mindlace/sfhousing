// A front being built: its record, site, limits and heights, laid out with the door on the left,
// and what the files that build its walls, ground floor, wing and entrance all ask of it.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';
import { clamp, EPS, FOOT, middleOf, type Levels, type Span } from './levels.js';
import type { Limits } from './openings.js';
import { wallLook, type Floors, type Panel } from './parts.js';

/** Their windows are bare panes in a flat wall. */
export const MODERN: ReadonlySet<FrontRecord['type']> = new Set(['PB', 'MB']);

/** Along a front: laid out with the door on the left, built as the record has it. */
export interface Turn {
  /** A span of the layout as it is built, and back. */
  turned(span: Span): Span;
  at(span: Span): { from: number; to: number };
  /** The pavement at a place of the layout. */
  pavementAt(u: number): number;
}

export function turnOf(s: FrontSite, isTurned: boolean): Turn {
  const { widthM } = s;
  const turned = ([from, to]: Span): Span => (isTurned ? [widthM - to, widthM - from] : [from, to]);
  return {
    turned,
    at(span) {
      const [from, to] = turned(span);
      return { from, to };
    },
    pavementAt: (u) => s.pavementM(isTurned ? widthM - u : u)
  };
}

export interface PlotBase extends Turn {
  r: FrontRecord;
  /** The site as the layout sees it: the neighbour at the door's side is on the left. */
  site: FrontSite;
  limits: Limits;
  levels: Levels;
  /** The main wall. */
  wallV: number;
  tone: number;
  /** The flags of a wall that reaches the roof edge. */
  edgeFlag: number;
}

export interface Plot extends PlotBase {
  /** A bay's underside, which meets the seam between two panels and so cuts neither. */
  seamM: number;
  /** The kind of a wall with windows. */
  wallKind: number;
  /** The least and the most of the pavement along a span, looked at every metre or closer. */
  pavementAlong(span: Span): Span;
  /** The lowest floor of a span that the pavement leaves in the open; their count for none. */
  openFloor(span: Span): number;
  /** The floors of a wall counted from the lowest open one. */
  floorsFrom(lowest: number, topM?: number): Floors;
  /** A wall with no windows. */
  blank(span: Span, lowM: number, highM: number): Panel;
  /** The whole of a front with no room for anything in it. */
  blankWall(span: Span): Panel;
}

export function plotOf(base: PlotBase): Plot {
  const { r, levels, tone, edgeFlag, at, pavementAt } = base;
  const { firstM, floorM, floors, roofM } = levels;
  const pavementAlong = ([from, to]: Span): Span => {
    const steps = Math.max(2, Math.ceil(to - from));
    const levels = Array.from({ length: steps + 1 }, (_, k) =>
      pavementAt(from + ((to - from) * k) / steps)
    );
    return [Math.min(...levels), Math.max(...levels)];
  };
  return {
    ...base,
    seamM: firstM - FRONT_KIT.bay.underM,
    wallKind: MODERN.has(r.type) ? FRONT_KIND.modern : FRONT_KIND.wall,
    pavementAlong,
    openFloor(span) {
      const sunk = pavementAlong(span)[1] - FRONT_KIT.levels.sunkFloorM - firstM;
      return floorM > 0 ? clamp(Math.ceil(sunk / floorM - EPS), 0, floors) : floors;
    },
    floorsFrom: (lowest, topM = roofM) => ({ zeroM: firstM + lowest * floorM, floorM, topM }),
    blank: (span, lowM, highM) => ({
      ...at(span),
      lowM,
      highM,
      look: wallLook(
        FRONT_KIND.wall,
        { zeroM: Math.min(levels.pavementM, highM), floorM: 0, topM: highM },
        tone,
        { flags: highM === roofM ? edgeFlag : 0 }
      )
    }),
    blankWall: (span) => ({
      ...at(span),
      lowM: FOOT,
      highM: roofM,
      look: wallLook(FRONT_KIND.wall, { zeroM: FOOT, floorM: 0, topM: roofM }, tone, {
        flags: edgeFlag
      })
    })
  };
}

/** The pavement at the middle of a span that is given as it is built. */
export const pavementAtMiddle = ({ turned, pavementAt }: Turn, span: Span): number =>
  pavementAt(middleOf(turned(span)));
