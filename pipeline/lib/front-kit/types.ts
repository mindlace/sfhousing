// The front of a house by its type: the layout of `layouts.ts` built from the parts, turned round,
// span by span, for a door on the right.
import { FRONT_FLAG, FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';
import { LAYOUTS, type KitType, type Layout, type Stretch } from './layouts.js';
import { clamp, EPS, FOOT, lengthOf, levelsOf, middleOf, type Span } from './levels.js';
import { entryOf, garagesOf, type Limits } from './openings.js';
import {
  balcony,
  bay,
  garageRecess,
  mainWall,
  projection,
  recess,
  stairWedge,
  tunnel,
  wallLook,
  windowRow,
  type Band,
  type Floors,
  type Front,
  type KitSolid,
  type Opening,
  type Panel,
  type WindowRow
} from './parts.js';
import { cornice, type CorniceStep } from './roofs.js';

const trianglesIn = (solids: readonly KitSolid[]): number =>
  solids.reduce((sum, s) => sum + s.faceOf.length, 0);

const SPACES = { recess, tunnel, garage: garageRecess };

/**
 * The front with these limits, and about how many triangles it has once it is joined to a body: its
 * own, and what the joining adds.
 */
function build(r: FrontRecord, s: FrontSite, limits: Limits): { front: Front; triangles: number } {
  const type = r.type as KitType;
  const isTurned = r.doorSide === 'right' && !s.corner;
  const tone = FRONT_KIT.tonePct[r.tone];
  const wallV = -FRONT_KIT.setbackM[type];
  const { widthM, roofM } = s;
  const turned = ([from, to]: Span): Span => (isTurned ? [widthM - to, widthM - from] : [from, to]);
  const at = (span: Span): { from: number; to: number } => {
    const [from, to] = turned(span);
    return { from, to };
  };
  const pavementAt = (u: number): number => s.pavementM(isTurned ? widthM - u : u);
  // the layout has the door on the left, the neighbour there with it
  const site = isTurned ? { ...s, roomLeftM: s.roomRightM, roomRightM: s.roomLeftM } : s;

  const { blankUnderM } = FRONT_KIT;
  const layout: Layout = s.corner
    ? {
        doorU: widthM / 2,
        isRaised: false,
        plinthMaxM: FRONT_KIT.levels.plinthM[1],
        stretches: [{ span: [0, widthM], windowM: FRONT_KIT.corner.windowM }],
        forward: []
      }
    : LAYOUTS[type](r, site, limits);
  const levels = levelsOf(r, roofM, pavementAt(layout.doorU), layout.plinthMaxM);
  const isBlank = widthM < blankUnderM.width || roofM - levels.pavementM < blankUnderM.height - EPS;

  const { cornice: corniceFlag } = FRONT_FLAG;
  const hasCornice = r.roof === 'cornice';
  const edgeFlag = hasCornice ? corniceFlag : 0;
  const add: KitSolid[] = [];
  const front: Front = {
    setbackM: -wallV + FRONT_KIT.wall.thickM - FRONT_KIT.wall.inBodyM,
    add,
    cut: [],
    doorZeroM: null,
    garageZeroM: null,
    doorU: null,
    garageU: null
  };
  const wall = (panels: Panel[], openings: Opening[], steps: CorniceStep[]): void => {
    add.push(mainWall({ widthM, wallV, topM: roofM, panels, openings, tone }));
    if (hasCornice && limits.isCorniceSolid)
      add.push(cornice({ widthM, wallV, roofM, tone, steps }));
  };
  if (isBlank) {
    const floors = { zeroM: FOOT, floorM: 0, topM: roofM };
    const look = wallLook(FRONT_KIND.wall, floors, tone, { flags: edgeFlag });
    wall([{ from: 0, to: widthM, lowM: FOOT, highM: roofM, look }], [], []);
    return { front, triangles: trianglesIn(add) };
  }

  const { firstM, floorM, floors, isRooms } = levels;
  const entry = s.corner ? null : entryOf(r, site, levels, { ...layout, wallV, limits });
  const garages = entry
    ? garagesOf(r, site, levels, { door: entry.opening, limits, pavementAt })
    : [];
  const openings = [...(entry ? [entry.opening] : []), ...garages].map((o): Opening => ({
    ...o,
    ...at([o.from, o.to])
  }));

  /** The least and the most of the pavement along a span, looked at every metre or closer. */
  const pavementAlong = ([from, to]: Span): Span => {
    const steps = Math.max(2, Math.ceil(to - from));
    const at = Array.from({ length: steps + 1 }, (_, k) =>
      pavementAt(from + ((to - from) * k) / steps)
    );
    return [Math.min(...at), Math.max(...at)];
  };
  /** The lowest floor of a span that the pavement leaves in the open; `floors` for none. */
  const openFloor = (span: Span): number => {
    const sunk = pavementAlong(span)[1] - FRONT_KIT.levels.sunkFloorM - firstM;
    return floorM > 0 ? clamp(Math.ceil(sunk / floorM - EPS), 0, floors) : floors;
  };
  /** The floors of a wall counted from the lowest open one. */
  const floorsFrom = (lowest: number, topM = roofM): Floors => ({
    zeroM: firstM + lowest * floorM,
    floorM,
    topM
  });
  const blank = (span: Span, lowM: number, highM: number): Panel => ({
    ...at(span),
    lowM,
    highM,
    look: wallLook(
      FRONT_KIND.wall,
      { zeroM: Math.min(levels.pavementM, highM), floorM: 0, topM: highM },
      tone,
      { flags: highM === roofM ? edgeFlag : 0 }
    )
  });
  const slabs: KitSolid[] = [];
  /**
   * The bands of a wall with a row of windows from floor `lowest` up: one, or with balconies the
   * floor that has them apart from those under and over it, for a rail is drawn on a whole face.
   */
  const bandsOf = (
    span: Span,
    o: { v: number; lowest: number; row: WindowRow; kind: number; hasBalconies?: boolean }
  ): Band[] => {
    const { v, lowest, row, kind } = o;
    const band = (from: number, to: number, flags = 0): Band => {
      const highM = to === floors ? roofM : firstM + to * floorM;
      const look = wallLook(kind, floorsFrom(from, highM), tone, {
        row,
        flags: flags | (to === floors ? edgeFlag : 0)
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
    const door = entry && [
      entry.opening.from - FRONT_KIT.leastM,
      entry.opening.to + FRONT_KIT.leastM
    ];
    const seams: number[] = [span[0]];
    for (let k = 1; k < count; k++) {
      let u = span[0] + (lengthOf(span) * k) / count;
      if (door && u > door[0] && u < door[1])
        u = u < middleOf([door[0], door[1]]) ? door[0] : door[1];
      if (u - seams.at(-1)! >= leastM && span[1] - u >= leastM) seams.push(u);
    }
    return seams.map((from, k) => [from, seams[k + 1] ?? span[1]]);
  };
  /** The windows of a wall: with balconies no wider than leaves these room beside them. */
  const rowOf = (span: Span, w: { windowM: number; hasBalconies?: boolean }): WindowRow => {
    const lengthM = lengthOf(span);
    const railedM = lengthM - 2 * (FRONT_KIT.balcony.pastM + FRONT_KIT.leastM);
    return windowRow(
      lengthM,
      w.hasBalconies && railedM >= FRONT_KIT.windows.leastM
        ? Math.min(w.windowM, railedM)
        : w.windowM
    );
  };
  /** The panels of a stretch from `lowM` to the roof, its windows from `leastFloor` up. */
  const panelsOf = (stretch: Stretch, lowM: number, leastFloor = 0): Panel[] => {
    const { span, windowM, hasBalconies } = stretch;
    if (windowM === 0) return [blank(span, lowM, roofM)];
    return piecesOf(span).flatMap((piece): Panel[] => {
      const lowest = Math.max(leastFloor, openFloor(piece));
      const row = rowOf(piece, stretch);
      const isShort = stretch.isEven && row.windowM < windowM - EPS;
      if (lowest >= floors || row.columns === 0 || isShort) return [blank(piece, lowM, roofM)];
      const kind = s.corner ? FRONT_KIND.side : FRONT_KIND.wall;
      const bands = bandsOf(piece, { v: wallV, lowest, row, kind, hasBalconies });
      return bands.map((band, k) => ({
        ...at(piece),
        lowM: k === 0 ? lowM : bands[k - 1].highM,
        ...band
      }));
    });
  };
  /** The lowest wall, with windows where neither a door nor a garage breaks a long stretch of it. */
  const groundPanels = (): Panel[] => {
    const { bareM, bareWindowM } = FRONT_KIT.garage;
    const { endM } = FRONT_KIT.bay;
    const taken = [...(entry ? [entry.opening] : []), ...garages].sort((a, b) => a.from - b.from);
    const out: Panel[] = [];
    let at0 = 0;
    const add = (span: Span, look?: Panel['look']): void => {
      if (lengthOf(span) > EPS)
        out.push(look ? { ...at(span), lowM: FOOT, highM: seamM, look } : blank(span, FOOT, seamM));
    };
    const edges = [0, ...taken.flatMap((o) => [o.from, o.to]), widthM];
    for (let k = 0; k < edges.length; k += 2) {
      const bare: Span = [edges[k] + endM, edges[k + 1] - endM];
      const zeroM = pavementAlong(bare)[1];
      const row = windowRow(lengthOf(bare), bareWindowM);
      const hasRoom = firstM - zeroM >= FRONT_KIT.levels.baseM[0] - 0.1;
      if (!entry || lengthOf(bare) < bareM || !hasRoom || row.columns === 0) continue;
      add([at0, bare[0]]);
      const heightM = Math.min(firstM - zeroM, FRONT_KIT.floorM[1]);
      const floors = { zeroM, floorM: heightM, topM: zeroM + heightM };
      add(bare, wallLook(FRONT_KIND.wall, floors, tone, { row }));
      at0 = bare[1];
    }
    add([at0, widthM]);
    return out;
  };
  // a bay's underside meets the seam between two panels, and so cuts neither
  const seamM = firstM - FRONT_KIT.bay.underM;
  const upperLowM = isRooms ? FOOT : seamM;
  const isRaised = entry?.stair != null;
  // the door's own floor has no window over it: the door stands in it
  const takesFloor = entry !== null && (isRaised || isRooms);
  const panels = layout.stretches.flatMap((stretch): Panel[] => {
    const [from, to] = stretch.span;
    if (!takesFloor || layout.doorU <= from || layout.doorU >= to)
      return panelsOf(stretch, upperLowM);
    return [
      ...(isRaised && isRooms ? [blank(stretch.span, FOOT, seamM)] : []),
      ...panelsOf(stretch, isRaised ? seamM : FOOT, 1)
    ];
  });
  if (!isRooms) panels.unshift(...groundPanels());
  // nothing stands forward where the pavement hides all of its floors
  const forward = layout.forward.filter((f) => openFloor(f.span) < floors);
  // the cornice goes round what reaches the roof edge
  const steps = forward
    .filter((f) => !(f.part === 'bay' && f.isLow))
    .map((f): CorniceStep => ({
      ...at(f.span),
      form: f.part === 'bay' ? f.form : 'square',
      outM: f.outM
    }))
    .sort((a, b) => a.from - b.from);
  wall(panels, openings, steps);

  for (const f of forward) {
    const lowM = isRooms && f.part === 'bay' ? FOOT : seamM;
    const lowest = openFloor(f.span);
    if (f.part === 'projection') {
      const { span, outM, hasBalconies } = f;
      const row = rowOf(span, f);
      const v = wallV + outM;
      const bands = bandsOf(span, { v, lowest, row, kind: FRONT_KIND.wall, hasBalconies });
      add.push(projection({ ...at(span), wallV, outM, lowM, tone, bands }));
      continue;
    }
    const topM = f.isLow ? roofM - FRONT_KIT.bay.underRoofM : roofM;
    add.push(
      bay({
        ...at(f.span),
        form: f.form,
        wallV,
        outM: f.outM,
        lowM,
        floors: floorsFrom(lowest, topM),
        windowM: f.windowM,
        isSingle: f.isSingle,
        tone,
        flags: f.isLow ? 0 : edgeFlag,
        roofed: f.isLow
      })
    );
  }

  add.push(...slabs);
  if (entry) {
    if (entry.stair)
      add.push(stairWedge({ ...entry.stair, ...at([entry.stair.from, entry.stair.to]), tone }));
    front.cut = openings.map((o) => SPACES[o.part](o, wallV, tone));
    front.doorZeroM = levels.pavementM;
    front.doorU = turned([layout.doorU, layout.doorU])[0];
    if (garages.length > 0) {
      const [first] = garages;
      front.garageZeroM = first.zeroM;
      front.garageU = middleOf(turned([first.from, first.to]));
    }
  }
  const { joiningTriangles: joining } = FRONT_KIT;
  const isSolid = hasCornice && limits.isCorniceSolid;
  const hasTunnel = openings.some((o) => o.part === 'tunnel');
  const triangles =
    trianglesIn(add) +
    (isRaised
      ? joining.stair + (isSolid ? joining.corniceWithStair : 0)
      : (isSolid ? joining.cornice : 0) + (hasTunnel ? joining.tunnel : 0)) +
    slabs.length * joining.balcony;
  return { front, triangles };
}

function checkSite(s: FrontSite): void {
  const numbers: [string, number, number][] = [
    ['width', s.widthM, 0.1],
    ['depth', s.depthM, 0.1],
    ['roof edge', s.roofM, FRONT_KIT.leastM - FRONT_KIT.footM],
    ['distance to the lot line', s.toLotLineM, 0],
    ['room at the left', s.roomLeftM, -Infinity],
    ['room at the right', s.roomRightM, -Infinity],
    ...[0, 0.5, 1].map((k): [string, number, number] => [
      'pavement',
      s.pavementM(k * s.widthM),
      -FRONT_KIT.footM
    ])
  ];
  for (const [name, value, least] of numbers)
    if (Number.isNaN(value) || Math.abs(value) === Infinity || value < least)
      throw new RangeError(`front kit: a ${name} of ${value} m`);
}

/** The kit has no such type yet. */
export class NoKitError extends Error {
  constructor(type: string) {
    super(`no kit for ${type}`);
  }
}

/**
 * The front of a house by its record, on its site. Where there is no room for one (a roof edge near
 * or under the pavement, or a very narrow side) it is a blank wall, with no door. It throws for a
 * site that is not in finite numbers and for a type it has no kit for.
 */
export function frontOf(r: FrontRecord, s: FrontSite): Front {
  if (!Object.hasOwn(LAYOUTS, r.type)) throw new NoKitError(r.type);
  checkSite(s);
  // too many triangles: first all garages but one go, then the cornice is only drawn, then the
  // balconies go, then a door whose stair runs inside comes down to the pavement, and bays go last
  let limits: Limits = {
    bays: Math.max(r.bays, 0),
    garages: 3,
    balconies: FRONT_KIT.balcony.most,
    isCorniceSolid: true,
    stairInside: true
  };
  for (;;) {
    const { front, triangles } = build(r, s, limits);
    if (triangles <= FRONT_KIT.triangles) return front;
    if (limits.garages > 1) limits = { ...limits, garages: 1 };
    else if (limits.isCorniceSolid) limits = { ...limits, isCorniceSolid: false };
    else if (limits.balconies > 0) limits = { ...limits, balconies: limits.balconies - 1 };
    else if (limits.stairInside) limits = { ...limits, stairInside: false };
    else if (limits.bays > 0) limits = { ...limits, bays: limits.bays - 1 };
    else return front;
  }
}
