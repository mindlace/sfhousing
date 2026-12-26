// The parts of a house front, one builder a part, each a closed solid in the frame of `frame.ts`.
// Parts overlap where they meet; the solids step joins them. Sizes are in front-kit-config.ts.
import { FRONT_FLAG, FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import {
  lookOf,
  prism,
  solidOf,
  type FlatFace,
  type KitSolid,
  type Place,
  type PlanCorner
} from './solid.js';

export { faceLine, type KitSolid } from './solid.js';

/** A front of a house, ready for the solids step: the body cut back, less `cut`, with `add`. */
export interface Front {
  /**
   * How far back from the front line to cut the body, over the front's whole width. The front's own
   * wall stands before that plane and reaches behind it, so no face of the front lies in it.
   */
  setbackM: number;
  add: KitSolid[];
  /** The space of each recess: the wall in `add` has it open already, the body behind has not. */
  cut: KitSolid[];
  /**
   * The pavement the entry and the garage stand on, above the base, and where they are along the
   * front. An entry up a stair is the stair's foot. Null without one.
   */
  doorZeroM: number | null;
  garageZeroM: number | null;
  doorU: number | null;
  garageU: number | null;
  /** A corner side's lowest floor has windows: they go first when the joined house has too much. */
  hasCornerWindows: boolean;
  /** The floors over its lowest level; null for a blank wall. */
  floors: number | null;
  /** They are more than the record's, which were too tall. */
  isParted: boolean;
  /** How many bays are built. */
  bays: number;
}

type Look = FlatFace['look'];
/** The bay forms of a front record, with a bay in it. */
export type BayForm = 'angled' | 'square' | 'round' | 'full';

const cm = (m: number): number => Math.round(m * 100);
const FOOT = -FRONT_KIT.footM;

/** The floors a wall's windows stand in, levels above the base. */
export interface Floors {
  /** The floor the rows count from. */
  zeroM: number;
  /** The height of a floor, or 0 for a wall that holds none. */
  floorM: number;
  /** The wall's top. */
  topM: number;
}

/** How many windows a wall gets, and how wide. */
export interface WindowRow {
  columns: number;
  windowM: number;
}

/**
 * The windows of a wall: about `pitchM` of wall each, `wantM` wide or as wide as the wall between
 * them allows. None on a wall too short for one. A lone window needs less wall beside it on a bay;
 * `leastColumns` asks for more than the length alone gives.
 */
export function windowRow(
  lengthM: number,
  wantM: number,
  o: { onBay?: boolean; leastColumns?: number; pitchM?: number } = {}
): WindowRow {
  const { leastM, mostM, betweenM, besideM, pitchM, pitchBesideM } = FRONT_KIT.windows;
  const pitch = Math.max(o.pitchM ?? pitchM, wantM + pitchBesideM);
  const columns = o.onBay ? 1 : Math.max(o.leastColumns ?? 1, Math.round(lengthM / pitch));
  const clear = o.onBay ? 2 * besideM : betweenM;
  const windowM = Math.min(wantM, mostM, lengthM / columns - clear);
  return windowM >= leastM - 1e-9 ? { columns, windowM } : { columns: 0, windowM: 0 };
}

/** What an upright face holds: a kind, its floors and its windows. */
export const wallLook = (
  kind: number,
  floors: Floors,
  tone: number,
  o: { row?: WindowRow; flags?: number } = {}
): Look =>
  lookOf({
    kind,
    zeroCm: cm(floors.zeroM),
    topCm: Math.max(0, cm(floors.topM - floors.zeroM)),
    // stored in steps of 2 cm: down, so that the top floor is never short of its height
    floorCm: 2 * Math.floor(cm(floors.floorM) / 2),
    columns: o.row?.columns ?? 0,
    windowCm: 2 * Math.round(cm(o.row?.windowM ?? 0) / 2),
    tone,
    flags: o.flags ?? 0
  });

/** An opening in the main wall: a doorway, a tunnel or a garage. */
export interface Opening {
  part: 'recess' | 'tunnel' | 'garage';
  from: number;
  to: number;
  /** Its floor; at the foot when it stands on the pavement. */
  lowM: number;
  highM: number;
  /** From the wall in; at least `leastM`. */
  depthM: number;
  /** The level its door or garage door stands on. */
  zeroM: number;
  arch?: boolean;
}

const meetsFoot = (o: Opening): boolean => o.lowM <= FOOT;

/** The faces round the space of an opening, wound out of that space; the open front is not one. */
function spaceFaces(o: Opening, wallV: number, backV: number, tone: number): FlatFace[] {
  const [back, front] = [Math.max(wallV - o.depthM, backV), wallV];
  const floors = { zeroM: o.zeroM, floorM: 0, topM: o.highM };
  const inside = wallLook(FRONT_KIND.recess, floors, tone);
  const kind = o.part === 'garage' ? FRONT_KIND.garage : FRONT_KIND.door;
  const upright = (u0: number, v0: number, u1: number, v1: number, look: Look): FlatFace => ({
    ring: [
      [u0, v0, o.highM],
      [u1, v1, o.highM],
      [u1, v1, o.lowM],
      [u0, v0, o.lowM]
    ],
    look
  });
  const level = (z: number): Place[] => [
    [o.from, back, z],
    [o.from, front, z],
    [o.to, front, z],
    [o.to, back, z]
  ];
  return [
    upright(o.from, back, o.from, front, inside),
    upright(o.to, front, o.to, back, inside),
    { ring: level(o.highM).reverse(), look: inside },
    ...(meetsFoot(o) ? [] : [{ ring: level(o.lowM), look: lookOf({ tone }) }]),
    ...(wallV - o.depthM < backV
      ? []
      : [
          upright(
            o.to,
            back,
            o.from,
            back,
            wallLook(kind, floors, tone, { flags: o.arch ? FRONT_FLAG.arch : 0 })
          )
        ])
  ];
}

function openSpace(o: Opening, wallV: number, tone: number): KitSolid {
  const back = wallV - o.depthM;
  const faces = spaceFaces(o, wallV, back, tone);
  if (meetsFoot(o))
    faces.push({
      ring: [
        [o.from, back, o.lowM],
        [o.from, wallV, o.lowM],
        [o.to, wallV, o.lowM],
        [o.to, back, o.lowM]
      ],
      look: lookOf()
    });
  faces.push({
    ring: [
      [o.from, wallV, o.highM],
      [o.to, wallV, o.highM],
      [o.to, wallV, o.lowM],
      [o.from, wallV, o.lowM]
    ],
    look: lookOf()
  });
  return solidOf(faces);
}

/** The space of a doorway set into the wall, to cut away. Its faces are seen from inside it. */
export const recess = (o: Opening, wallV: number, tone: number): KitSolid =>
  openSpace({ ...o, part: 'recess' }, wallV, tone);
/** The space of an entry that runs through the wall into the body. */
export const tunnel = (o: Opening, wallV: number, tone: number): KitSolid =>
  openSpace({ ...o, part: 'tunnel' }, wallV, tone);
/** The space before a garage door. */
export const garageRecess = (o: Opening, wallV: number, tone: number): KitSolid =>
  openSpace({ ...o, part: 'garage' }, wallV, tone);

/** A rectangle of the main wall and what it holds; the panels cover the wall between them. */
export interface Panel {
  from: number;
  to: number;
  lowM: number;
  highM: number;
  look: Look;
}

/**
 * A rectangle at `v`, facing the street, with the openings that come in over its low or high edge.
 */
function notched(p: Omit<Panel, 'look'>, v: number, openings: readonly Opening[]): Place[] {
  const over: Place[] = [];
  const under: Place[] = [];
  const inOrder = openings
    .filter((o) => o.from < p.to && o.to > p.from && o.lowM < p.highM && o.highM > p.lowM)
    .sort((a, b) => a.from - b.from);
  for (const o of inOrder) {
    if (o.from < p.from || o.to > p.to)
      throw new Error('front kit: an opening passes the side of its panel');
    if (o.lowM > p.lowM && o.highM >= p.highM)
      over.push([o.from, v, p.highM], [o.from, v, o.lowM], [o.to, v, o.lowM], [o.to, v, p.highM]);
    else if (o.lowM <= p.lowM && o.highM < p.highM)
      under.unshift(
        [o.to, v, p.lowM],
        [o.to, v, o.highM],
        [o.from, v, o.highM],
        [o.from, v, p.lowM]
      );
    else throw new Error('front kit: an opening must cross one edge of its panel');
  }
  return [
    [p.from, v, p.highM],
    ...over,
    [p.to, v, p.highM],
    [p.to, v, p.lowM],
    ...under,
    [p.from, v, p.lowM]
  ];
}

/** The front's wall from the foot to the roof edge, with its openings in it. */
export function mainWall(w: {
  /** Its left end, where it is not the front's. */
  fromM?: number;
  widthM: number;
  wallV: number;
  topM: number;
  /** Its own thickness, for a wall that stands further from the body than the main one. */
  thickM?: number;
  panels: readonly Panel[];
  openings: readonly Opening[];
  tone: number;
}): KitSolid {
  const { fromM = 0, wallV, topM } = w;
  const toM = fromM + w.widthM;
  const thickM = w.thickM ?? FRONT_KIT.wall.thickM;
  const back = wallV - thickM;
  const through = w.openings.filter((o) => o.depthM > thickM);
  // a hole in the back is cut in two, so that each half is a notch
  const raised = through.find((o) => !meetsFoot(o));
  const halves = raised ? [(raised.lowM + raised.highM) / 2] : [];
  const backLevels = [FOOT, ...halves, topM];
  // the underside: a piece between each two openings that come through at the foot
  const cuts = through.filter(meetsFoot).sort((a, b) => a.from - b.from);
  const pockets = w.openings
    .filter((o) => meetsFoot(o) && !through.includes(o))
    .sort((a, b) => a.from - b.from);
  const undersides = [...cuts, null].map((cut, k): Place[] => {
    const [from, to] = [k === 0 ? fromM : cuts[k - 1].to, cut?.from ?? toM];
    return [
      [from, back, FOOT],
      [from, wallV, FOOT],
      ...pockets
        .filter((o) => o.from > from && o.to < to)
        .flatMap((o): Place[] => [
          [o.from, wallV, FOOT],
          [o.from, wallV - o.depthM, FOOT],
          [o.to, wallV - o.depthM, FOOT],
          [o.to, wallV, FOOT]
        ]),
      [to, wallV, FOOT],
      [to, back, FOOT]
    ];
  });
  const end = (u: number): Place[] => [
    [u, back, topM],
    [u, wallV, topM],
    [u, wallV, FOOT],
    [u, back, FOOT]
  ];
  return solidOf([
    ...w.panels.map((p): FlatFace => ({ ring: notched(p, wallV, w.openings), look: p.look })),
    ...w.openings.flatMap((o) =>
      spaceFaces(o, wallV, back, w.tone).map(({ ring, look }) => ({
        ring: [...ring].reverse(),
        look
      }))
    ),
    ...backLevels.slice(1).map((highM, k): FlatFace => {
      const half = { from: fromM, to: toM, lowM: backLevels[k], highM };
      return { ring: notched(half, back, through).reverse(), look: lookOf() };
    }),
    ...undersides.map((ring): FlatFace => ({ ring, look: lookOf() })),
    { ring: end(fromM), look: lookOf() },
    { ring: end(toM).reverse(), look: lookOf() },
    {
      ring: [
        [fromM, back, topM],
        [toM, back, topM],
        [toM, wallV, topM],
        [fromM, wallV, topM]
      ],
      look: lookOf()
    }
  ]);
}

/** A corner of a plan. */
export type Corner = readonly [u: number, v: number];

/** A bay's plan from its left corner at the wall to its right one. */
export function bayLine(b: Pick<BaySpec, 'form' | 'from' | 'to' | 'wallV' | 'outM'>): Corner[] {
  const { from, to, wallV, outM } = b;
  const widthM = to - from;
  const { sideM, sideShare, round } = FRONT_KIT.bay;
  const slant = Math.min(sideM, sideShare * widthM);
  const half: Corner[] =
    b.form === 'round'
      ? [[0, 0], ...round.map(([along, out]): Corner => [along * widthM, out * outM])]
      : [
          [0, 0],
          [b.form === 'angled' ? slant : 0, outM]
        ];
  return [
    ...half.map(([u, v]): Corner => [from + u, wallV + v]),
    ...[...half].reverse().map(([u, v]): Corner => [to - u, wallV + v])
  ];
}

/** Where the line through two corners is at depth v. */
const atDepth = ([u0, v0]: Corner, [u1, v1]: Corner, v: number): Corner => [
  u0 + ((u1 - u0) * (v - v0)) / (v1 - v0),
  v
];

/** The line with its two ends run on, or back, to depth v. */
const endingAt = (line: readonly Corner[], v: number): Corner[] => [
  atDepth(line[0], line[1], v),
  ...line.slice(1, -1),
  atDepth(line.at(-1)!, line.at(-2)!, v)
];

export interface BaySpec {
  form: BayForm;
  from: number;
  to: number;
  /** The wall it stands on, and how far out from it. */
  wallV: number;
  outM: number;
  lowM: number;
  /** The floors of the wall behind it, so that its windows line up; its own top. */
  floors: Floors;
  windowM: number;
  /** One window in its front, however wide that is. */
  isSingle?: boolean;
  tone: number;
  /** What its walls are: a bay's, or a plain box's with neither belts nor rails. */
  kind?: number;
  flags?: number;
  /** Its top is a small roof under the main one. */
  roofed?: boolean;
}

/** A bay: `angled`, `square`, `round` or, across the whole front, `full`. */
export function bay(b: BaySpec): KitSolid {
  const line = endingAt(bayLine(b), b.wallV - FRONT_KIT.sunkM);
  const middle = (line.length - 2) / 2;
  const plan = line.map((at, k): PlanCorner => {
    if (k === line.length - 1) return { at };
    const lengthM = Math.hypot(line[k + 1][0] - at[0], line[k + 1][1] - at[1]);
    let row: WindowRow = { columns: 0, windowM: 0 };
    if (k === middle)
      row =
        !b.isSingle && b.form !== 'round' && lengthM >= FRONT_KIT.bay.twoWindowsM
          ? windowRow(lengthM, b.windowM, { leastColumns: 2 })
          : windowRow(lengthM, b.windowM, { onBay: true });
    // the slanted sides of an angled bay have a narrow one each; a round bay's, which are short,
    // and a side square to the wall have none
    else if (b.form === 'angled')
      row = windowRow(lengthM, FRONT_KIT.windows.leastM, { onBay: true });
    return {
      at,
      look: wallLook(b.kind ?? FRONT_KIND.bay, b.floors, b.tone, { row, flags: b.flags })
    };
  });
  return prism(plan, b.lowM, b.floors.topM, {
    top: lookOf(b.roofed ? { kind: FRONT_KIND.roof } : {}),
    bottom: lookOf({ tone: b.tone })
  });
}

/** A band of a wall's front, from the one under it (or the wall's foot) up to `highM`. */
export interface Band {
  highM: number;
  look: Look;
}

/**
 * A part of the upper floors that stands forward of the wall, square, with windows in its front.
 */
export function projection(p: {
  from: number;
  to: number;
  wallV: number;
  outM: number;
  lowM: number;
  tone: number;
  /** Its front, from the bottom up; the last one's top is its own. */
  bands: readonly Band[];
}): KitSolid {
  const { from, to, lowM, bands } = p;
  const [back, front] = [p.wallV - FRONT_KIT.sunkM, p.wallV + p.outM];
  const highM = bands.at(-1)!.highM;
  const side = lookOf({ tone: p.tone });
  const upright = (a: Corner, b: Corner, low: number, high: number, look: Look): FlatFace => ({
    ring: [
      [...a, high],
      [...b, high],
      [...b, low],
      [...a, low]
    ],
    look
  });
  const level = (z: number): Place[] => [
    [from, back, z],
    [from, front, z],
    [to, front, z],
    [to, back, z]
  ];
  return solidOf([
    upright([from, back], [from, front], lowM, highM, side),
    ...bands.map((band, k) =>
      upright(
        [from, front],
        [to, front],
        k === 0 ? lowM : bands[k - 1].highM,
        band.highM,
        band.look
      )
    ),
    upright([to, front], [to, back], lowM, highM, side),
    upright([to, back], [from, back], lowM, highM, lookOf()),
    { ring: level(highM).reverse(), look: lookOf() },
    { ring: level(lowM), look: side }
  ]);
}

/** A balcony's floor, under one window; its rail is drawn on the wall behind it. */
export function balcony(b: {
  from: number;
  to: number;
  wallV: number;
  floorM: number;
  tone: number;
}): KitSolid {
  const { outM, thickM } = FRONT_KIT.balcony;
  const [back, front] = [b.wallV - FRONT_KIT.sunkM, b.wallV + outM];
  const look = lookOf({ kind: FRONT_KIND.trim, tone: b.tone });
  return prism(
    [
      { at: [b.from, back], look },
      { at: [b.from, front], look },
      { at: [b.to, front], look },
      { at: [b.to, back] }
    ],
    b.floorM - thickM,
    b.floorM
  );
}

/** A stair as one sloped block, its treads drawn: from its top at the door down to the pavement. */
export function stairWedge(s: {
  from: number;
  to: number;
  /** Where the slope ends at the pavement and where it begins; a landing runs on to `backV`. */
  footV: number;
  topV: number;
  backV: number;
  footM: number;
  topM: number;
  tone: number;
}): KitSolid {
  const outline: [v: number, z: number][] = [
    [s.backV, FOOT],
    [s.backV, s.topM],
    [s.topV, s.topM],
    [s.footV, s.footM],
    [s.footV, FOOT]
  ];
  const side = lookOf({ tone: s.tone });
  const at = (u: number): Place[] => outline.map(([v, z]) => [u, v, z]);
  const steps = wallLook(FRONT_KIND.steps, { zeroM: s.footM, floorM: 0, topM: s.topM }, s.tone);
  return solidOf([
    { ring: at(s.from), look: side },
    { ring: at(s.to).reverse(), look: side },
    ...outline.map(([v0, z0], k): FlatFace => {
      const [v1, z1] = outline[(k + 1) % outline.length];
      return {
        ring: [
          [s.from, v0, z0],
          [s.to, v0, z0],
          [s.to, v1, z1],
          [s.from, v1, z1]
        ],
        look: k === 2 ? steps : side
      };
    })
  ]);
}

/** A small flat roof over a raised door. */
export function porch(p: {
  from: number;
  to: number;
  wallV: number;
  lowM: number;
  outM?: number;
  tone: number;
}): KitSolid {
  const { outM = FRONT_KIT.porch.outM } = p;
  const { thickM } = FRONT_KIT.porch;
  const [back, front] = [p.wallV - FRONT_KIT.sunkM, p.wallV + outM];
  const look = lookOf({ kind: FRONT_KIND.trim, tone: p.tone });
  const under = lookOf({ tone: p.tone });
  return prism(
    [
      { at: [p.from, back], look },
      { at: [p.from, front], look },
      { at: [p.to, front], look },
      { at: [p.to, back] }
    ],
    p.lowM,
    p.lowM + thickM,
    { top: lookOf({ kind: FRONT_KIND.roof }), bottom: under }
  );
}

/** A porch across the front: its floor, the low wall along the street, and piers up to the roof. */
export function verandah(p: {
  from: number;
  to: number;
  wallV: number;
  frontV: number;
  floorM: number;
  /** It stands on the ground, not over a garage. */
  isOnGround: boolean;
  /** The roof over it; piers stand under that at both ends. Null for none. */
  roofM: number | null;
  tone: number;
}): KitSolid[] {
  const { thickM, railM, wallM, pierM } = FRONT_KIT.verandah;
  const { frontV, floorM } = p;
  const [back, topM] = [p.wallV - FRONT_KIT.sunkM, floorM + railM];
  const look = lookOf({ tone: p.tone });
  const lowM = p.isOnGround ? FOOT : floorM - thickM;
  // over a garage a front has no triangles left for the hollow behind the low wall
  const hollow: [v: number, z: number][] = p.isOnGround
    ? [
        [back, floorM],
        [frontV - wallM, floorM],
        [frontV - wallM, topM]
      ]
    : [[back, topM]];
  const outline: [v: number, z: number][] = [
    [back, lowM],
    ...hollow,
    [frontV, topM],
    [frontV, lowM]
  ];
  const at = (u: number): Place[] => outline.map(([v, z]) => [u, v, z]);
  const rail = solidOf([
    { ring: at(p.from), look },
    { ring: at(p.to).reverse(), look },
    ...outline.map(([v0, z0], k): FlatFace => {
      const [v1, z1] = outline[(k + 1) % outline.length];
      return {
        ring: [
          [p.from, v0, z0],
          [p.to, v0, z0],
          [p.to, v1, z1],
          [p.from, v1, z1]
        ],
        look
      };
    })
  ]);
  const { roofM } = p;
  if (roofM === null || roofM - topM < FRONT_KIT.leastM) return [rail];
  const [near, far] = [frontV - FRONT_KIT.sunkM, frontV - FRONT_KIT.sunkM - pierM];
  const pier = (u: number): KitSolid =>
    prism(
      [
        { at: [u, far], look },
        { at: [u, near], look },
        { at: [u + pierM, near], look },
        { at: [u + pierM, far], look }
      ],
      topM - FRONT_KIT.sunkM,
      roofM
    );
  return [rail, pier(p.from + FRONT_KIT.sunkM), pier(p.to - FRONT_KIT.sunkM - pierM)];
}

/** A shop's part of the lowest wall: glass, doorway and sign band, one a shopfront. */
export function shopBase(p: {
  from: number;
  to: number;
  highM: number;
  /** The pavement at the middle of a shopfront. */
  pavementOf(from: number, to: number): number;
  tone: number;
}): Panel[] {
  const { mostM, leastM, mostTallM, leastTallM, splitClimbM } = FRONT_KIT.shop;
  const climbM = Math.abs(p.pavementOf(p.from, p.from + 0.1) - p.pavementOf(p.to - 0.1, p.to));
  const count = Math.max(
    1,
    Math.min(
      Math.max(Math.ceil((p.to - p.from) / mostM - 1e-6), Math.ceil(climbM / splitClimbM - 1e-6)),
      Math.floor((p.to - p.from) / leastM + 1e-6)
    )
  );
  const width = (p.to - p.from) / count;
  return Array.from({ length: count }, (_, k): Panel => {
    const [from, to] = [p.from + k * width, p.from + (k + 1) * width];
    const zeroM = p.pavementOf(from, to);
    const topM = Math.min(p.highM, zeroM + mostTallM);
    // one with too little of its height over the pavement is a wall
    const kind = topM - zeroM < leastTallM ? FRONT_KIND.wall : FRONT_KIND.shop;
    const look = wallLook(kind, { zeroM: Math.min(zeroM, topM), floorM: 0, topM }, p.tone);
    return { from, to, lowM: FOOT, highM: p.highM, look };
  });
}

/** A shop's awning: a slope out from the wall down to its lip. */
export function awning(p: {
  from: number;
  to: number;
  wallV: number;
  topM: number;
  dropM?: number;
}): KitSolid {
  const { outM, lipM } = FRONT_KIT.awning;
  const { dropM = FRONT_KIT.awning.dropM } = p;
  const { from, to, topM } = p;
  const [back, front] = [p.wallV - FRONT_KIT.sunkM, p.wallV + outM];
  const look = lookOf({ kind: FRONT_KIND.awning });
  const outline: [v: number, z: number][] = [
    [back, topM - dropM - lipM],
    [back, topM],
    [front, topM - dropM],
    [front, topM - dropM - lipM]
  ];
  const at = (u: number): Place[] => outline.map(([v, z]) => [u, v, z]);
  return solidOf([
    { ring: at(from), look },
    { ring: at(to).reverse(), look },
    ...outline.map(([v0, z0], k): FlatFace => {
      const [v1, z1] = outline[(k + 1) % outline.length];
      return {
        ring: [
          [from, v0, z0],
          [to, v0, z0],
          [to, v1, z1],
          [from, v1, z1]
        ],
        look
      };
    })
  ]);
}
