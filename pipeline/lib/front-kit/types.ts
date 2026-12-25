// The front of a house by its type: the layout of `layouts.ts` built from the parts, turned round,
// span by span, for a door on the right.
import { FRONT_FLAG, FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';
import { LAYOUTS, wallSetback, type Layout, type Stretch } from './layouts.js';
import {
  clamp,
  EPS,
  FOOT,
  groundOf,
  lengthOf,
  levelsOf,
  middleOf,
  usableOf,
  type Span
} from './levels.js';
import { entryOf, garagesOf, type Entry, type Limits } from './openings.js';
import {
  awning,
  balcony,
  bay,
  garageRecess,
  mainWall,
  porch,
  projection,
  recess,
  shopBase,
  stairWedge,
  tunnel,
  verandah,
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
import { hasCorniceEdge, roofPlan } from './roof-plan.js';
import { cornice, type CorniceStep } from './roofs.js';
import { lookOf, prism } from './solid.js';

const trianglesIn = (solids: readonly KitSolid[]): number =>
  solids.reduce((sum, s) => sum + s.faceOf.length, 0);

/** Their windows are bare panes in a flat wall. */
const MODERN: ReadonlySet<FrontRecord['type']> = new Set(['PB', 'MB']);
/** Their cornice is thin: drawn, never standing out. */
const DRAWN_CORNICE: ReadonlySet<FrontRecord['type']> = new Set(['FC', 'OG']);
/**
 * Up to these a door never has a small roof over it: no ornament, or a porch or arch of its own.
 */
const NO_PORCH: ReadonlySet<FrontRecord['type']> = new Set(['PB', 'MB', 'CR', 'SS', 'OG', 'AP']);

const SPACES = { recess, tunnel, garage: garageRecess };

/**
 * The front with these limits, and about how many triangles it has once it is joined to a body: its
 * own, and what the joining adds.
 */
function build(r: FrontRecord, s: FrontSite, limits: Limits): { front: Front; triangles: number } {
  const isTurned = r.doorSide === 'right' && !s.corner;
  const tone = FRONT_KIT.tonePct[r.tone];
  const { thickM, inBodyM } = FRONT_KIT.wall;
  const wallV = -wallSetback(r, s.corner);
  const { widthM } = s;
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
    : LAYOUTS[r.type](r, site, limits);
  const { wingToM: wingM = 0 } = layout;
  const { wing } = FRONT_KIT.OG;
  /** The front of the entry's low wing. */
  const wingV = wallV - wing.behindM;
  const setbackM = wingM ? -wingV + FRONT_KIT.leastM : -wallV + thickM - inBodyM;
  const roof = roofPlan(r, s, setbackM);
  const roofM = roof.topM;
  const levels = levelsOf(r, roofM, pavementAt(layout.doorU), layout.plinthMaxM);
  const isBlank = widthM < blankUnderM.width || roofM - levels.pavementM < blankUnderM.height - EPS;

  const { cornice: corniceFlag } = FRONT_FLAG;
  const hasCornice = hasCorniceEdge(r);
  const isCorniceSolid = hasCornice && limits.isCorniceSolid && !DRAWN_CORNICE.has(r.type);
  const edgeFlag = hasCornice ? corniceFlag : 0;
  const add: KitSolid[] = [];
  const front: Front = {
    setbackM,
    add,
    cut: [],
    doorZeroM: null,
    garageZeroM: null,
    doorU: null,
    garageU: null
  };
  const wall = (panels: Panel[], openings: Opening[], steps: CorniceStep[]): void => {
    const main = turned([wingM, widthM]);
    const isOfWing = (p: { from: number; to: number }): boolean =>
      wingM > 0 && (p.from < main[0] - EPS || p.to > main[1] + EPS);
    add.push(
      mainWall({
        fromM: main[0],
        widthM: lengthOf(main),
        wallV,
        topM: roofM,
        // a wall beside a wing reaches as far back as the wing's
        thickM: thickM + (wingM ? wing.behindM : 0),
        panels: panels.filter((p) => !isOfWing(p)),
        openings: openings.filter((o) => !isOfWing(o)),
        tone
      })
    );
    if (wingM)
      add.push(
        mainWall({
          fromM: turned([0, wingM])[0],
          widthM: wingM,
          wallV: wingV,
          topM: wingTopM,
          panels: panels.filter(isOfWing),
          openings: openings.filter(isOfWing),
          tone
        })
      );
    if (isCorniceSolid) add.push(cornice({ widthM, wallV, roofM, tone, steps }));
  };
  if (isBlank) {
    if (wingM) return build(r, s, { ...limits, hasWing: false });
    const floors = { zeroM: FOOT, floorM: 0, topM: roofM };
    const look = wallLook(FRONT_KIND.wall, floors, tone, { flags: edgeFlag });
    wall([{ from: 0, to: widthM, lowM: FOOT, highM: roofM, look }], [], []);
    return { front, triangles: trianglesIn(add) };
  }

  const { firstM, floorM, floors, isRooms } = levels;
  const wingTopM = Math.min(firstM + wing.overFloorM, roofM - FRONT_KIT.OG.leastOverM);
  // no wing where its top would be under the upper floor
  if (wingM && (floors === 0 || wingTopM < firstM))
    return build(r, s, { ...limits, hasWing: false });
  const entry = s.corner
    ? null
    : entryOf(r, site, levels, { ...layout, wallV: wingM ? wingV : wallV, limits });
  const garages = entry
    ? garagesOf(r, site, levels, { door: entry.opening, limits, pavementAt, fromU: wingM })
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
  const wallKind = MODERN.has(r.type) ? FRONT_KIND.modern : FRONT_KIND.wall;
  const isShop = groundOf(r) === 'shop' && !s.corner;
  const slabs: KitSolid[] = [];
  /**
   * The bands of a wall with a row of windows from floor `lowest` up: one, or with balconies the
   * floor that has them apart from those under and over it, for a rail is drawn on a whole face.
   */
  const bandsOf = (
    span: Span,
    o: {
      v: number;
      lowest: number;
      row: WindowRow;
      kind: number;
      isWide?: boolean;
      hasBalconies?: boolean;
    }
  ): Band[] => {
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
        : w.windowM,
      s.corner ? { pitchM: FRONT_KIT.corner.pitchM } : {}
    );
  };
  /** The panels of a stretch from `lowM` to the roof, its windows from `leastFloor` up. */
  const panelsOf = (stretch: Stretch, lowM: number, leastFloor = 0): Panel[] => {
    const { span, windowM, hasBalconies, isWide } = stretch;
    if (windowM === 0) return [blank(span, lowM, roofM)];
    return piecesOf(span).flatMap((piece): Panel[] => {
      const lowest = Math.max(leastFloor, openFloor(piece));
      const row = rowOf(piece, stretch);
      const isShort = stretch.isEven && row.windowM < windowM - EPS;
      if (lowest >= floors || row.columns === 0 || isShort) return [blank(piece, lowM, roofM)];
      const kind = s.corner ? FRONT_KIND.side : wallKind;
      const bands = bandsOf(piece, { v: wallV, lowest, row, kind, isWide, hasBalconies });
      return bands.map((band, k) => ({
        ...at(piece),
        lowM: k === 0 ? lowM : bands[k - 1].highM,
        ...band
      }));
    });
  };
  const shops: Span[] = [];
  let hasGroundWindows = false;
  /**
   * The lowest wall, with windows where neither a door nor a garage breaks a long stretch of it.
   */
  const groundPanels = (): Panel[] => {
    const { bareM, bareWindowM } = FRONT_KIT.garage;
    const { endM } = FRONT_KIT.bay;
    const taken = [...(entry ? [entry.opening] : []), ...garages].sort((a, b) => a.from - b.from);
    const out: Panel[] = [];
    let at0 = wingM;
    if (wingM) out.push(blank([0, wingM], FOOT, wingTopM));
    const add = (span: Span, look?: Panel['look']): void => {
      if (lengthOf(span) > EPS)
        out.push(look ? { ...at(span), lowM: FOOT, highM: seamM, look } : blank(span, FOOT, seamM));
    };
    const shopTaken = taken.filter((o) => o.from >= wingM - EPS);
    const edges = [wingM, ...shopTaken.flatMap((o) => [o.from, o.to]), widthM];
    for (let k = 0; k < edges.length; k += 2) {
      const bare: Span = [edges[k] + endM, edges[k + 1] - endM];
      if (isShop && lengthOf(bare) >= FRONT_KIT.shop.leastM) {
        add([at0, bare[0]]);
        const [from, to] = turned(bare);
        const pavementOf = (u0: number, u1: number): number =>
          pavementAt(middleOf(turned([u0, u1])));
        out.push(...shopBase({ from, to, highM: seamM, pavementOf, tone }));
        shops.push(bare);
        at0 = bare[1];
        continue;
      }
      const zeroM = pavementAlong(bare)[1];
      const row = windowRow(lengthOf(bare), bareWindowM);
      const hasRoom = firstM - zeroM >= FRONT_KIT.levels.baseM[0] - 0.1;
      if (!entry || lengthOf(bare) < bareM || !hasRoom || row.columns === 0) continue;
      add([at0, bare[0]]);
      const heightM = Math.min(firstM - zeroM, FRONT_KIT.floorM[1]);
      const floors = { zeroM, floorM: heightM, topM: zeroM + heightM };
      add(bare, wallLook(wallKind, floors, tone, { row }));
      hasGroundWindows = true;
      at0 = bare[1];
    }
    add([at0, widthM]);
    return out;
  };
  /** The room over a low wing: the upper part's side and a wall behind it, a window in it. */
  const overWing = (): KitSolid => {
    const [from, to] = turned([-FRONT_KIT.sunkM, wingM]);
    const [back, front] = [-setbackM - wing.deepM, 0];
    const row = windowRow(wingM, FRONT_KIT.OG.backWindowM, { onBay: true });
    const highM = roofM + FRONT_KIT.join.edgeReachM;
    const behind = wallLook(FRONT_KIND.wall, floorsFrom(0), tone, { row });
    const side = lookOf({ tone });
    return prism(
      [
        { at: [from, back], look: side },
        { at: [from, front], look: side },
        { at: [to, front], look: side },
        { at: [to, back], look: behind }
      ],
      wingTopM,
      highM,
      { bottom: lookOf({ kind: FRONT_KIND.roof }) }
    );
  };
  /** A small roof over the door, and an awning over the widest shop. */
  const extras = ({ opening }: Entry): KitSolid[] => {
    const out: KitSolid[] = [];
    const { besideM, thickM: slabM, overDoorM, underRoofM } = FRONT_KIT.porch;
    if (r.entry === 'porch' && !NO_PORCH.has(r.type)) {
      const lowM = opening.highM + overDoorM;
      const [left, right] = usableOf(site);
      let [from, to] = [opening.from - besideM, opening.to + besideM];
      const beside = forward.map((f) => f.span);
      const isUnder = beside.some(([a, b]) => a < opening.to && b > opening.from);
      // up to what is too near for a gap beside it
      const { leastM, sunkM } = FRONT_KIT;
      for (const [a, b] of beside) {
        if (b <= opening.from && from - b < leastM) from = b - sunkM;
        if (a >= opening.to && a - to < leastM) to = a + sunkM;
      }
      if (from - left < leastM) from = left;
      if (right - to < leastM) to = right;
      if (!isUnder && lowM + slabM <= roofM - underRoofM)
        out.push(porch({ ...at([from, to]), wallV, lowM, tone }));
    }
    // before the front line, so not where a neighbour stands
    const [least, most] = usableOf(site);
    const [widest] = shops
      .map(([from, to]): Span => [Math.max(from, least), Math.min(to, most)])
      .filter((span) => lengthOf(span) >= FRONT_KIT.shop.leastM)
      .sort((a, b) => lengthOf(b) - lengthOf(a));
    if (r.shop && !MODERN.has(r.type) && widest) {
      const { outM: far, dropM, lipM, clearM, overShopM, share, mostM } = FRONT_KIT.awning;
      const half = Math.min(mostM, share * lengthOf(widest)) / 2;
      const span: Span = [middleOf(widest) - half, middleOf(widest) + half];
      const zeroM = pavementAlong(span)[1];
      const topM = Math.min(zeroM + overShopM, seamM - FRONT_KIT.sunkM);
      if (far + wallV <= 1 && topM - dropM - lipM >= zeroM + clearM)
        out.push(awning({ ...at(span), wallV, topM }));
    }
    return out;
  };
  /** The porch of a front that has one all across, from the stair on. */
  const porchAcross = (stair: NonNullable<Entry['stair']>): KitSolid[] => {
    const { leastPorchM, overPorchM, mostSunkM } = FRONT_KIT.CR;
    const [left, right] = usableOf(site);
    const from = stair.to - FRONT_KIT.sunkM;
    // not past where a climbing pavement would bury it
    let to = right;
    while (to > from && pavementAt(to) > firstM + mostSunkM) to -= 0.25;
    const span: Span = [from, to];
    if (lengthOf(span) < leastPorchM) return [];
    const isOneFloor = floors === 1;
    const lowM = Math.min(firstM + floorM - FRONT_KIT.leastM, firstM + 2.6);
    return [
      ...verandah({
        ...at(span),
        wallV,
        frontV: 0,
        floorM: firstM,
        isOnGround: isRooms,
        roofM: !limits.hasExtras ? null : isOneFloor ? roofM : lowM + FRONT_KIT.sunkM,
        tone
      }),
      ...(isOneFloor
        ? []
        : [porch({ ...at([left, right]), wallV, outM: -wallV + overPorchM, lowM, tone })])
    ];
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
      const bands = bandsOf(span, {
        v,
        lowest,
        row,
        kind: wallKind,
        isWide: f.isWide,
        hasBalconies
      });
      add.push(projection({ ...at(span), wallV, outM, lowM, tone, bands }));
      continue;
    }
    const topM = f.isLow ? roofM - FRONT_KIT.bay.underRoofM : roofM;
    if (f.isOriel) {
      // on the lowest floor that is all in the open; as high as it is, for its window
      const { overFloorM, underM } = FRONT_KIT.FC.oriel;
      const zeroM = firstM + lowest * floorM;
      const highM = Math.min(zeroM + floorM - underM, topM);
      const own = { zeroM, floorM: highM - zeroM, topM: highM };
      if (own.topM - zeroM - overFloorM < FRONT_KIT.FC.oriel.leastTallM) continue;
      add.push(
        bay({
          ...at(f.span),
          form: f.form,
          wallV,
          outM: f.outM,
          lowM: zeroM + overFloorM,
          floors: own,
          windowM: f.windowM,
          isSingle: true,
          tone,
          roofed: true
        })
      );
      continue;
    }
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
        kind: MODERN.has(r.type) ? FRONT_KIND.modern : undefined,
        tone,
        flags: f.isLow ? 0 : edgeFlag,
        roofed: f.isLow
      })
    );
  }

  add.push(...slabs);
  const outM = Math.max(0, ...steps.map((step) => step.outM));
  const roofParts = roof.parts({
    span: turned([wingM, widthM]),
    wallV,
    outM,
    tone,
    hasOrnament: limits.hasOrnament
  });
  add.push(...roofParts);
  if (entry && limits.hasExtras) add.push(...extras(entry));
  if (entry?.stair && layout.hasVerandah) add.push(...porchAcross(entry.stair));
  if (entry) {
    if (entry.stair)
      add.push(stairWedge({ ...entry.stair, ...at([entry.stair.from, entry.stair.to]), tone }));
    front.cut = openings.map((o) =>
      SPACES[o.part](o, wingM && o.part !== 'garage' ? wingV : wallV, tone)
    );
    if (wingM) front.cut.push(overWing());
    front.doorZeroM = levels.pavementM;
    front.doorU = turned([layout.doorU, layout.doorU])[0];
    if (garages.length > 0) {
      const [first] = garages;
      front.garageZeroM = first.zeroM;
      front.garageU = middleOf(turned([first.from, first.to]));
    }
  }
  const { joiningTriangles: joining } = FRONT_KIT;
  const isSolid = isCorniceSolid;
  const hasTunnel = openings.some((o) => o.part === 'tunnel');
  const triangles =
    trianglesIn(add) +
    (isRaised
      ? (hasTunnel ? joining.stairInside : joining.stair) + (isSolid ? joining.corniceWithStair : 0)
      : (isSolid ? joining.cornice : 0) + (hasTunnel ? joining.tunnel : 0)) +
    slabs.length * joining.balcony +
    (roofParts.length === 0 ? 0 : steps.length ? joining.roofOverBay : joining.roof) +
    (wingM ? joining.wing : 0) +
    (layout.hasVerandah ? joining.verandah + (floors > 1 ? joining.porchRoof : 0) : 0) +
    (hasGroundWindows ? joining.groundWindows : 0) +
    Math.max(0, garages.length - 1) * joining.secondGarage;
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

/**
 * The front of a house by its record, on its site. Where there is no room for one (a roof edge near
 * or under the pavement, or a very narrow side) it is a blank wall, with no door. It throws for a
 * site that is not in finite numbers.
 */
export function frontOf(r: FrontRecord, s: FrontSite): Front {
  checkSite(s);
  // too many triangles: first all garages but one go, then the cornice is only drawn, then a
  // door's small roof, an awning and a porch's piers go, then the balconies, then the dormer or a
  // shaped parapet, then a door whose stair runs inside comes down to the pavement, and bays go
  // last
  let limits: Limits = {
    bays: Math.max(r.bays, 0),
    garages: 3,
    balconies: FRONT_KIT.balcony.most,
    isCorniceSolid: true,
    hasExtras: true,
    hasOrnament: true,
    hasWing: true,
    stairInside: true
  };
  for (;;) {
    const { front, triangles } = build(r, s, limits);
    if (triangles <= FRONT_KIT.triangles) return front;
    if (limits.garages > 1) limits = { ...limits, garages: 1 };
    else if (limits.isCorniceSolid) limits = { ...limits, isCorniceSolid: false };
    else if (limits.hasExtras) limits = { ...limits, hasExtras: false };
    else if (limits.balconies > 0) limits = { ...limits, balconies: limits.balconies - 1 };
    else if (limits.hasOrnament) limits = { ...limits, hasOrnament: false };
    else if (limits.stairInside) limits = { ...limits, stairInside: false };
    else if (limits.bays > 0) limits = { ...limits, bays: limits.bays - 1 };
    else return front;
  }
}
