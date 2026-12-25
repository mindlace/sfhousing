// The kit of house front parts: every size of the parts and of the types' layouts
// (docs/superpowers/specs/2026-12-24-house-fronts-design.html). Metres unless the name says
// otherwise.

import { FRONT_DRAWN } from '../src/lib/data/front-faces.js';

export const FRONT_KIT = {
  /** How far below the building's base everything runs that meets the ground. */
  footM: 40,
  /** The least room between two faces that look apart: the zoom 15 grid is 0.12 m. */
  leastM: 0.25,
  /** The most triangles the kit aims for; `join.mostTriangles` is the limit on the joined house. */
  triangles: 150,
  /**
   * About the most that joining a front to a body adds to its parts' own triangles, fitted to
   * 36,000 fronts joined to a box: for a stair (a tunnel with it is counted in), a solid cornice
   * without one and with one, a tunnel without one, and each balcony. One with none of these loses
   * some. Of 40,000 other fronts two came out at 152.
   */
  joiningTriangles: { stair: 20, cornice: 10, corniceWithStair: 2, tunnel: 8, balcony: 9 },
  /** Narrower or lower than this there is no room for a door or a window: a blank wall. */
  blankUnderM: { width: 2.4, height: 2.4 },
  /** A floor's least and most height, as FRONTS.floorM: the records' floors were fitted to it. */
  floorM: [2.4, 4.5],
  /** How far the main wall stands behind the front line. */
  setbackM: { FCB: 0.75, AP: 0.85, MR: 0.5 },
  wall: {
    /** The main wall's own thickness, and how much of it lies inside the body. */
    thickM: 0.6,
    inBodyM: 0.35
  },
  /** How deep what stands on the wall is sunk into it, so that the two overlap. */
  sunkM: 0.05,
  levels: {
    /** The height of a floor of rooms, by which the lowest level gets what is left over. */
    roomsM: 3.05,
    /** The lowest level with a garage, an entry or a shop in it. */
    baseM: [2.4, 3.1],
    /**
     * With rooms on the lowest floor: the plinth under them, and an apartment house's. Under the
     * least where the floors would be too low otherwise.
     */
    roomsOnPlinthM: 3.3,
    plinthM: [0.3, 1.7],
    apartmentPlinthMaxM: 0.9,
    /** A floor may lie this far under the pavement and still have windows. */
    sunkFloorM: 0.3
  },
  windows: {
    leastM: 0.7,
    mostM: 2.4,
    /** The least wall between two windows of one wall. */
    betweenM: 0.6,
    /** The least wall beside a lone window, as on a bay's slanted side. */
    besideM: 0.15,
    /** The wall each window has to itself, about: a wide wall has more windows, not wider ones. */
    pitchM: 3,
    /** A broad window has at least this much more wall than its own width. */
    pitchBesideM: 1.4,
    /** Where pavement hides a floor, a wall is split at about every such climb. */
    splitClimbM: 1
  },
  bay: {
    /** An angled bay's slanted sides, along the wall: the lesser of these two. */
    sideM: 0.85,
    sideShare: 0.23,
    /** A round bay's corners, each a share of the width and of the depth: one broad front. */
    round: [
      [0.04, 0.55],
      [0.2, 1]
    ],
    /** Narrower than this the front of an angled one has no room for a window. */
    leastM: 1.9,
    /** Wall left at the ends of the front and between two bays. */
    endM: 0.35,
    betweenM: 0.9,
    /** How far under the first floor it covers a bay begins. */
    underM: 0.15,
    /** One that has a roof of its own ends this far under the main one. */
    underRoofM: 0.3,
    /** Wide enough for two windows across its front. */
    twoWindowsM: 2.9
  },
  /** It stands out, from under the roof edge to over it: leastM in all. */
  cornice: { outM: 0.22, belowM: FRONT_DRAWN.corniceM, aboveM: 0.08, sunkM: 0.3 },
  stair: {
    /** Down for 1 out. */
    slope: 0.8,
    /** The most it stands out from the wall, and runs into the house. */
    outM: 3,
    inM: 3.2,
    /** Wider than its opening by this at each side. */
    besideM: 0.15,
    /** Less of a climb than this is no stair. */
    leastRiseM: 0.35
  },
  entry: {
    widthM: 1.3,
    tallM: 2.4,
    /** The front an entry takes up where nothing may stand before it. */
    stretchM: 1.9,
    /** With a stair before it, which is broader: `leastM` is clear of the stair on both sides. */
    raisedStretchM: 2.2,
    /** The middle of an entry at one side, from that end. */
    fromEndM: 1,
    depthM: { recessed: 0.35, porch: 0.35, flush: 0.3, tunnel: 1.5 }
  },
  garage: {
    widthM: 2.4,
    leastM: 2,
    doubleM: 4.3,
    leastDoubleM: 3.6,
    tallM: 2.2,
    leastTallM: 1.7,
    depthM: 0.3,
    /** A stretch of the lowest wall this long with no garage or door in it has windows. */
    bareM: 2.8,
    bareWindowM: 1.2
  },
  /** The most the space of an entry may take of the body, short of its back. */
  bodyLeftM: 1,
  balcony: {
    outM: 0.45,
    thickM: 0.25,
    /** Past its window at each side, as the rail drawn over it. */
    pastM: FRONT_DRAWN.railPastM,
    overFloorM: 0.08,
    /** Its underside is at least this far over the pavement. */
    clearM: 1.7,
    /** The most a front has, one a window: a wall with more windows than are left has none. */
    most: 2
  },
  /** Per cent of the wall's lightness. */
  tonePct: { light: 5, mid: -9, dark: -24 },
  /** A lone bay's most and least, and its share of the front between them. */
  FCB: {
    bayM: 4.4,
    narrowBayM: 2.4,
    bayShare: 0.54,
    wallWindowM: 1.1,
    bayWindowM: 1.6,
    doorBayM: 3.4
  },
  AP: { bayM: 3.1, leastBayM: 2.8, windowM: 1.2 },
  MR: {
    /** The narrower half, over the door. */
    doorHalf: 0.4,
    doorWindowM: 0.95,
    railWindowM: 2.2,
    /** How far its angled or round bay stands out from the wall. */
    bayOutM: 0.75
  },
  corner: { windowM: 1.1 },
  /** How far around a front to look for a neighbour's building, and the step of the look. */
  room: { mostM: 10, stepM: 0.25, reachM: 1 },
  /** Joining a front to today's shape of its house (`join.ts`, `house.ts`). */
  join: {
    /** Under or over these a house keeps today's shape: no room for a front, or no straight one. */
    narrowUnderM: 3,
    lowUnderM: 2.4,
    bentOverM: 2,
    /** The most triangles the joined fronts may add to a house; the kit alone aims for `triangles`. */
    mostTriangles: 250,
    /** The most square metres of a front, outside its own footprint, in a neighbour's building. */
    inNeighbourM2: 0.1,
    /** The body may pass an end of the front by less than this, from rounding: it is cut too. */
    pastEndM: 0.3,
    /**
     * Edges that move the shape by less than this are taken out of the joined solid: where the kit's
     * straight walls meet a body rounded to the grid they are a dozen or two a house.
     */
    simplifyM: 0.02,
    /**
     * A lot with less of the front metre than this along the front gets none of the front. Many
     * houses pass their lot line by a hand's breadth, and a cut there costs triangles for a sliver.
     */
    leastLotM: 0.3,
    /**
     * The block between a front and a wall that lies further back: how far it goes into the house, how
     * far under the roof edge it ends, and how much two roof edges under one block may differ.
     */
    fill: { inBodyM: 0.25, underRoofM: 0.1, levelM: 0.3 },
    /**
     * A front with no wall of its house within `bentOverM` behind it, and a grid step for rounding,
     * over more than this share of its width is no front of one house.
     */
    mostOpenShare: 0.2,
    gridStepM: 0.12,
    /**
     * How far a front runs on past its line's end to the house's own side. Where another street side
     * of the house begins within `cornerM` of the end, the wall there may step or slant by `slantM` at
     * most: more is a cut corner, which the front must not fill. Elsewhere it may slant, as a bay's
     * cheek does, when the side behind it is straight within `slantM` from `sideFromM` to `sideToM`.
     */
    runOn: { mostM: 1, slantM: 0.2, cornerM: 3, sideFromM: 2, sideToM: 4 },
    /**
     * A corner side's front ends where the house's own wall does: an end over `pastEndM` long with no
     * wall within this behind the line is taken off. The corner wall stands 0.5 to 0.85 m behind the
     * line, so that what is nearer needs no block behind it.
     */
    cornerBackM: 1,
    /** The most a front is shortened at an end that would stand in a neighbour's building. */
    shortenM: 1.5,
    /** How far before the front line the cut goes on. */
    beforeM: 0.25,
    /** Where to look for the house's own wall and its roof edge: past `bentOverM`. */
    edgeReachM: 2.5,
    edgeStepM: 0.5
  }
} as const;
