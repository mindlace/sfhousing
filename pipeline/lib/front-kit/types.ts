// The front of a house by its type: the layout of `layouts.ts` built from the parts, turned round,
// span by span, for a door on the right.
import { FRONT_FLAG, FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import { doorRoof, porchAcross, shopAwning } from './entrance.js';
import type { FrontSite } from './frame.js';
import { groundFloor } from './ground-floor.js';
import { cutDepth, LAYOUTS, wallSetback, type Forward, type Layout } from './layouts.js';
import { EPS, FOOT, lengthOf, levelsOf, middleOf, type Levels } from './levels.js';
import { entryOf, garagesOf, type Entry, type Limits } from './openings.js';
import {
  bay,
  garageRecess,
  mainWall,
  projection,
  recess,
  stairWedge,
  tunnel,
  type Front,
  type KitSolid,
  type Opening,
  type Panel
} from './parts.js';
import { MODERN, plotOf, turnOf, type Plot } from './plot.js';
import { hasCorniceEdge, roofPlan } from './roof-plan.js';
import { cornice, type CorniceStep } from './roofs.js';
import { roomPanels, upperWalls, type UpperWalls } from './walls.js';
import { overWing, type Wing } from './wing.js';

const trianglesIn = (solids: readonly KitSolid[]): number =>
  solids.reduce((sum, s) => sum + s.faceOf.length, 0);

/** Their cornice is thin: drawn, never standing out. */
const DRAWN_CORNICE: ReadonlySet<FrontRecord['type']> = new Set(['FC', 'OG']);

const SPACES = { recess, tunnel, garage: garageRecess };

const cornerLayout = (s: FrontSite): Layout => ({
  doorU: s.widthM / 2,
  isRaised: false,
  plinthMaxM: FRONT_KIT.levels.plinthM[1],
  stretches: [{ span: [0, s.widthM], windowM: FRONT_KIT.corner.windowM }],
  forward: []
});

/** The main wall, and a wing's before it is let in beside it. */
function wallsWith(
  p: Pick<Plot, 'turned' | 'wallV' | 'tone'> & { widthM: number; roofM: number },
  wing: Wing | null,
  panels: readonly Panel[],
  openings: readonly Opening[]
): KitSolid[] {
  const { widthM, tone } = p;
  const toM = wing?.toM ?? 0;
  const main = p.turned([toM, widthM]);
  const isOfWing = ({ from, to }: { from: number; to: number }): boolean =>
    wing !== null && (from < main[0] - EPS || to > main[1] + EPS);
  const { thickM } = FRONT_KIT.wall;
  const walls = [
    mainWall({
      fromM: main[0],
      widthM: lengthOf(main),
      wallV: p.wallV,
      topM: p.roofM,
      // a wall beside a wing reaches as far back as the wing's
      thickM: thickM + (wing ? FRONT_KIT.OG.wing.behindM : 0),
      panels: panels.filter((q) => !isOfWing(q)),
      openings: openings.filter((q) => !isOfWing(q)),
      tone
    })
  ];
  if (wing)
    walls.push(
      mainWall({
        fromM: p.turned([0, toM])[0],
        widthM: toM,
        wallV: wing.wallV,
        topM: wing.topM,
        panels: panels.filter(isOfWing),
        openings: openings.filter(isOfWing),
        tone
      })
    );
  return walls;
}

/** A bay or a projection of the upper floors; none for an oriel with no room for its window. */
function forwardPart(p: Plot, walls: UpperWalls, f: Forward): KitSolid[] {
  const { r, wallV, tone, at, seamM } = p;
  const { firstM, floorM, isRooms, roofM } = p.levels;
  const lowM = isRooms && f.part === 'bay' ? FOOT : seamM;
  const lowest = p.openFloor(f.span);
  if (f.part === 'projection') {
    const { span, outM, isWide, hasBalconies } = f;
    const row = walls.rowOf(span, f);
    const v = wallV + outM;
    const kind = p.wallKind;
    const bands = walls.bandsOf(span, { v, lowest, row, kind, isWide, hasBalconies });
    return [projection({ ...at(span), wallV, outM, lowM, tone, bands })];
  }
  const { form, outM, windowM } = f;
  const topM = f.isLow ? roofM - FRONT_KIT.bay.underRoofM : roofM;
  if (f.isOriel) {
    // on the lowest floor that is all in the open; as high as it is, for its window
    const { overFloorM, underM, leastTallM } = FRONT_KIT.FC.oriel;
    const zeroM = firstM + lowest * floorM;
    const highM = Math.min(zeroM + floorM - underM, topM);
    if (highM - zeroM - overFloorM < leastTallM) return [];
    return [
      bay({
        ...at(f.span),
        form,
        wallV,
        outM,
        lowM: zeroM + overFloorM,
        floors: { zeroM, floorM: highM - zeroM, topM: highM },
        windowM,
        isSingle: true,
        tone,
        roofed: true
      })
    ];
  }
  return [
    bay({
      ...at(f.span),
      form,
      wallV,
      outM,
      lowM,
      floors: p.floorsFrom(lowest, topM),
      windowM,
      isSingle: f.isSingle,
      kind: MODERN.has(r.type) ? FRONT_KIND.modern : undefined,
      tone,
      flags: f.isLow ? 0 : p.edgeFlag,
      roofed: f.isLow
    })
  ];
}

/**
 * The front with these limits, and about how many triangles it has once it is joined to a body: its
 * own, and what the joining adds.
 */
function build(r: FrontRecord, s: FrontSite, limits: Limits): { front: Front; triangles: number } {
  const isTurned = r.doorSide === 'right' && !s.corner;
  const turn = turnOf(s, isTurned);
  const { turned, at, pavementAt } = turn;
  const tone = FRONT_KIT.tonePct[r.tone];
  const { widthM } = s;
  // the layout has the door on the left, the neighbour there with it
  const site = isTurned ? { ...s, roomLeftM: s.roomRightM, roomRightM: s.roomLeftM } : s;
  const layout: Layout = s.corner ? cornerLayout(s) : LAYOUTS[r.type](r, site, limits);

  const wallV = -wallSetback(r, s.corner);
  const { wingToM: wingM = 0 } = layout;
  const wingV = wallV - FRONT_KIT.OG.wing.behindM;
  const setbackM = wingM ? -wingV + FRONT_KIT.leastM : cutDepth(-wallV);
  const roof = roofPlan(r, s, setbackM);
  const roofM = roof.topM;
  const levelsFor = (isRaised: boolean): Levels =>
    levelsOf(r, {
      roofM,
      edgeM: s.roofM,
      pavementM: pavementAt(layout.doorU),
      plinthMaxM: layout.plinthMaxM,
      isRaised,
      partsTall: limits.partsTall,
      mainFloors: limits.mainFloors
    });
  const entryFor = (levels: Levels): Entry =>
    entryOf(r, site, levels, { ...layout, wallV: wingM ? wingV : wallV, limits });
  let levels = levelsFor(layout.isRaised);
  let entry = s.corner ? null : entryFor(levels);
  if (layout.isRaised && entry && !entry.stair) {
    // no stair fits: nothing is raised for one
    levels = levelsFor(false);
    entry = entryFor(levels);
  }

  const hasCornice = hasCorniceEdge(r);
  const isCorniceSolid = hasCornice && limits.isCorniceSolid && !DRAWN_CORNICE.has(r.type);
  const edgeFlag = hasCornice ? FRONT_FLAG.cornice : 0;
  const p = plotOf({ ...turn, r, site, limits, levels, wallV, tone, edgeFlag });
  const wallPlace = { turned, wallV, tone, widthM, roofM };
  const edgeOf = (steps: CorniceStep[]): KitSolid[] =>
    isCorniceSolid ? [cornice({ widthM, wallV, roofM, tone, steps })] : [];

  const add: KitSolid[] = [];
  const front: Front = {
    setbackM,
    add,
    cut: [],
    doorZeroM: null,
    garageZeroM: null,
    doorU: null,
    garageU: null,
    hasCornerWindows: false,
    floors: null,
    isParted: false,
    bays: 0
  };
  const { blankUnderM } = FRONT_KIT;
  const { firstM, floors, isRooms } = levels;
  const isBlank = widthM < blankUnderM.width || roofM - levels.pavementM < blankUnderM.height - EPS;
  const wing: Wing | null = wingM
    ? {
        toM: wingM,
        wallV: wingV,
        topM: Math.min(firstM + FRONT_KIT.OG.wing.overFloorM, roofM - FRONT_KIT.OG.leastOverM)
      }
    : null;
  // no wing where its top would be under the upper floor
  if (wing && (isBlank || floors === 0 || wing.topM < firstM))
    return build(r, s, { ...limits, hasWing: false });
  if (isBlank) {
    add.push(...wallsWith(wallPlace, null, [p.blankWall([0, widthM])], []), ...edgeOf([]));
    return { front, triangles: trianglesIn(add) };
  }

  front.floors = floors;
  front.isParted = levels.isParted;
  const garages = entry
    ? garagesOf(r, site, levels, { door: entry.opening, limits, pavementAt, fromU: wingM })
    : [];
  const taken = [...(entry ? [entry.opening] : []), ...garages];
  const openings = taken.map((o): Opening => ({ ...o, ...at([o.from, o.to]) }));
  const isRaised = entry?.stair != null;
  const walls = upperWalls(p, entry?.opening ?? null);
  const upper = roomPanels(p, walls, layout, { hasDoor: entry !== null, isRaised });
  const ground = isRooms
    ? null
    : groundFloor(p, { openings: taken, hasDoor: entry !== null, wing });
  front.hasCornerWindows = s.corner && (ground?.hasWindows ?? false);
  // nothing stands forward where the pavement hides all of its floors
  const forward = layout.forward.filter((f) => p.openFloor(f.span) < floors);
  // the cornice goes round what reaches the roof edge
  const steps = forward
    .filter((f) => !(f.part === 'bay' && f.isLow))
    .map((f): CorniceStep => ({
      ...at(f.span),
      form: f.part === 'bay' ? f.form : 'square',
      outM: f.outM
    }))
    .sort((a, b) => a.from - b.from);
  const bays = forward.filter((f) => f.part === 'bay').flatMap((f) => forwardPart(p, walls, f));
  const projections = forward
    .filter((f) => f.part !== 'bay')
    .flatMap((f) => forwardPart(p, walls, f));
  front.bays = bays.length;
  add.push(
    ...wallsWith(wallPlace, wing, [...(ground?.panels ?? []), ...upper], openings),
    ...edgeOf(steps),
    ...bays,
    ...projections,
    ...walls.slabs
  );
  const roofParts = roof.parts({
    span: turned([wingM, widthM]),
    wallV,
    outM: Math.max(0, ...steps.map((step) => step.outM)),
    tone,
    hasOrnament: limits.hasOrnament
  });
  add.push(...roofParts);
  if (entry) {
    if (limits.hasExtras) {
      const spans = forward.map((f) => f.span);
      add.push(...doorRoof(p, entry, spans), ...shopAwning(p, ground?.shops ?? []));
    }
    if (entry.stair) {
      if (layout.hasVerandah) add.push(...porchAcross(p, entry.stair));
      add.push(stairWedge({ ...entry.stair, ...at([entry.stair.from, entry.stair.to]), tone }));
    }
    front.cut = openings.map((o) =>
      SPACES[o.part](o, wing && o.part !== 'garage' ? wing.wallV : wallV, tone)
    );
    if (wing) front.cut.push(overWing(p, wing, setbackM));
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
    walls.slabs.length * joining.balcony +
    (roofParts.length === 0 ? 0 : steps.length ? joining.roofOverBay : joining.roof) +
    (wing ? joining.wing : 0) +
    (layout.hasVerandah
      ? joining.verandah + (floors > 1 && limits.hasPorchRoof ? joining.porchRoof : 0)
      : 0) +
    (ground?.hasWindows ? joining.groundWindows : 0) +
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

/** What a front with too many triangles gives up. */
type Part =
  | 'corner windows'
  | 'garages'
  | 'cornice'
  | 'extras'
  | 'balconies'
  | 'ornament'
  | 'porch roof'
  | 'ground windows'
  | 'spare bays'
  | 'stair inside'
  | 'bays';

/**
 * In this order: a corner side's low windows, all garages but one, then a cornice is only drawn,
 * then a door's small roof, an awning and a porch's piers go, the balconies, a dormer or a shaped
 * parapet, the roof of a porch across the front, windows beside a garage, the bays the type does
 * without, then a door whose stair runs inside comes down to the pavement, and the other bays go
 * last.
 */
const GIVEN_UP: readonly Part[] = [
  'corner windows',
  'garages',
  'cornice',
  'extras',
  'balconies',
  'ornament',
  'porch roof',
  'ground windows',
  'spare bays',
  'stair inside',
  'bays'
];
/** The part that makes a type is given up after the others: a shop's awning, a rail or a deck. */
const OWN_LAST: Partial<Record<FrontRecord['type'], Part>> = {
  SH: 'extras',
  MR: 'balconies',
  MB: 'balconies'
};
/** The bays of a type whose stair makes it more than they do; the rest hold on to all of theirs. */
const OWN_BAYS: Partial<Record<FrontRecord['type'], number>> = {
  GB: 1,
  CT: 0,
  DH: 0,
  FC: 0,
  SS: 0
};

const givenUpBy = (type: FrontRecord['type']): readonly Part[] => {
  // the dormer is in what makes a CR, and the windows beside its garage are not
  if (type === 'CR')
    return GIVEN_UP.filter((p) => p !== 'ground windows').flatMap((p): Part[] =>
      p === 'ornament' ? ['ground windows', p] : [p]
    );
  const own = OWN_LAST[type];
  return own ? [...GIVEN_UP.filter((p) => p !== own && p !== 'bays'), own, 'bays'] : GIVEN_UP;
};

/** The limits with one thing less of a part; null where nothing of it is left to give. */
function less(limits: Limits, part: Part, ownBays: number): Limits | null {
  switch (part) {
    case 'corner windows':
      return limits.hasCornerWindows ? { ...limits, hasCornerWindows: false } : null;
    case 'garages':
      return limits.garages > 1 ? { ...limits, garages: 1 } : null;
    case 'cornice':
      return limits.isCorniceSolid ? { ...limits, isCorniceSolid: false } : null;
    case 'extras':
      return limits.hasExtras ? { ...limits, hasExtras: false } : null;
    case 'balconies':
      return limits.balconies > 0 ? { ...limits, balconies: limits.balconies - 1 } : null;
    case 'ornament':
      return limits.hasOrnament ? { ...limits, hasOrnament: false } : null;
    case 'porch roof':
      return limits.hasPorchRoof ? { ...limits, hasPorchRoof: false } : null;
    case 'ground windows':
      return limits.hasGroundWindows ? { ...limits, hasGroundWindows: false } : null;
    case 'spare bays':
      return limits.bays > ownBays ? { ...limits, bays: limits.bays - 1 } : null;
    case 'stair inside':
      return limits.stairInside ? { ...limits, stairInside: false } : null;
    case 'bays':
      return limits.bays > 0 ? { ...limits, bays: limits.bays - 1 } : null;
  }
}

/**
 * The front of a house by its record, on its site. Where there is no room for one (a roof edge near
 * or under the pavement, or a very narrow side) it is a blank wall, with no door. It throws for a
 * site that is not in finite numbers.
 *
 * @param without what it is to have less of from the start
 */
export function frontOf(r: FrontRecord, s: FrontSite, without: Partial<Limits> = {}): Front {
  checkSite(s);
  let limits: Limits = {
    bays: Math.max(r.bays, 0),
    garages: 3,
    balconies: FRONT_KIT.balcony.most,
    isCorniceSolid: true,
    hasExtras: true,
    hasOrnament: true,
    hasWing: true,
    stairInside: true,
    hasCornerWindows: true,
    partsTall: true,
    mainFloors: null,
    hasPorchRoof: true,
    hasGroundWindows: true,
    ...without
  };
  const order = givenUpBy(r.type);
  const ownBays = OWN_BAYS[r.type] ?? Infinity;
  for (;;) {
    const { front, triangles } = build(r, s, limits);
    if (triangles <= FRONT_KIT.triangles) return front;
    let next: Limits | null = null;
    for (const part of order) if ((next = less(limits, part, ownBays))) break;
    if (!next) return front;
    limits = next;
  }
}
