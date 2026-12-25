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
   * 5,600 fronts of every type joined to a box: for a stair, one that runs on into the
   * house (a tunnel is counted in), a solid cornice without one and with one, a tunnel without one,
   * each balcony, what stands on the roof edge (less where a bay reaches that), an entry's low
   * wing, a porch and the roof over it, a garage beyond the first, and windows beside a garage. One
   * with none of these loses some.
   */
  joiningTriangles: {
    stair: 4,
    stairInside: 20,
    cornice: 10,
    corniceWithStair: 2,
    tunnel: 8,
    balcony: 9,
    roof: 14,
    roofOverBay: 2,
    wing: 18,
    verandah: 2,
    porchRoof: 8,
    secondGarage: 2,
    groundWindows: 2
  },
  /** Narrower or lower than this there is no room for a door or a window: a blank wall. */
  blankUnderM: { width: 2.4, height: 2.4 },
  /** A floor's least and most height, as FRONTS.floorM: the records' floors were fitted to it. */
  floorM: [2.4, 4.5],
  /** How far the main wall stands behind the front line. */
  setbackM: {
    GB: 0.9,
    CT: 0.5,
    FC: 0.45,
    FCB: 0.75,
    SH: 0.7,
    DH: 0.5,
    MR: 0.5,
    SS: 0.45,
    OG: 0.5,
    PB: 0.5,
    MB: 0.6,
    AP: 0.85,
    CO: 0.3,
    CR: 1
  },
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
    /** One with a shop is higher. */
    shopM: [3.1, 3.9],
    /**
     * With rooms on the lowest floor: the plinth under them, and an apartment house's. Under the
     * least where the floors would be too low otherwise.
     */
    roomsOnPlinthM: 3.3,
    plinthM: [0.3, 1.7],
    /** The least plinth under a door up a stair, as far as its floors can spare it. */
    stairPlinthM: 0.55,
    /**
     * Under one floor of a cottage's or a Craftsman's rooms that has no room for a whole floor
     * below it: a low basement, from which a stair goes up.
     */
    basementM: [1.6, 2],
    /** The least floor where the wall ends at the eaves of a gable, under the roof edge. */
    underEavesM: 2,
    apartmentPlinthMaxM: 0.9,
    /**
     * Upper floors this high look like a missing row of windows, as where the record has few floors
     * for its height: they are drawn as more of them, none under the second.
     */
    tallM: 4,
    leastPartedM: 2.6,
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
    inM: 3.9,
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
  /** A small flat roof over a raised door: past the opening at each side, out from the wall. */
  porch: { besideM: 0.2, outM: 0.9, thickM: 0.25, overDoorM: 0.05, underRoofM: 0.3 },
  /** A porch across the front, on two piers: its floor and the low wall before it. */
  verandah: { thickM: 0.3, railM: 0.8, wallM: 0.3, pierM: 0.4 },
  /** Shop glass: the longest shopfront with one door, the least; its most and least height. */
  shop: { mostM: 7.5, leastM: 2.2, mostTallM: 3.9, leastTallM: 2, splitClimbM: 0.6 },
  /** Out from the wall, from under the next floor down to its lip, over a share of the shop. */
  awning: {
    outM: 1,
    dropM: 0.5,
    leastDropM: 0.3,
    lipM: 0.25,
    clearM: 2.05,
    overShopM: 3.15,
    share: 0.8,
    mostM: 9
  },
  roof: {
    /** What stands on the roof edge: how far out over the wall, into the roof, and its own eave. */
    outM: 0.25,
    sunkM: 0.1,
    eaveM: 0.15,
    /** A gable's or a hip's least and most rise, and the least that is one over a flat roof. */
    riseM: [1, 3.4],
    /** The most a roof runs back. */
    backM: 6,
    /** Today's roof may fall this far under its edge below a part that stands on it. */
    levelM: 0.4,
    /** The body's sides may close in by this over that way. */
    insetM: 0.5,
    /** Today's roof this near a part's ridge, or over it, already is that roof. */
    nearRidgeM: 0.5,
    /** Today's roof is a gable to the street from this much of a rise at its middle. */
    pitchedM: 0.8,
    /** A slope from the wall to today's roof behind the cut is worth it between these. */
    leanM: [0.25, 1.6],
    /** A window under a ridge this high over the eaves and up. */
    windowRiseM: 2.2,
    /** A ridge along the front: how far back it stands, and its roof ends. */
    slope: { riseM: 1.1, ridgeM: 1.7, backM: 2.9 },
    hip: { riseM: 1.4, inset: 0.42, backM: 4.5 },
    tile: { riseM: 0.4, ridgeM: 0.45, backM: 0.75 },
    /** A shaped parapet's outline, shares of the front and of its rise. */
    shaped: {
      riseM: 0.9,
      thickM: 0.45,
      outM: 0.15,
      outline: [
        [0, 0.35],
        [0.24, 0.35],
        [0.36, 1],
        [0.64, 1],
        [0.76, 0.35],
        [1, 0.35]
      ]
    }
  },
  /** A gable's rise as a share of its width, by type; the rest take `other`. */
  gableRise: { GB: 0.42, CT: 0.32, DH: 0.34, MR: 0.32, OG: 0.28, SS: 0.2, other: 0.24 },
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
  GB: { bayM: 4, narrowBayM: 2.2, bayShare: 0.47, wallWindowM: 1.1, broadWindowM: 1.7 },
  CT: { bayM: 3.6, narrowBayM: 2.2, bayShare: 0.45, wallWindowM: 1.1, broadWindowM: 1.8 },
  DH: { bayM: 3.8, narrowBayM: 2.2, bayShare: 0.4, wallWindowM: 1.1, broadWindowM: 1.6 },
  SH: { bayM: 3.4, windowM: 1.35, flatSetbackM: 0.3 },
  FC: {
    /** The door's side of the front, and its window; the other side's one wide window. */
    doorShare: 0.3,
    doorWindowM: 0.9,
    windowM: 2.4,
    /** A small bay on one floor. */
    oriel: { outM: 0.45, overFloorM: 0.45, underM: 0.35, leastTallM: 1.4 }
  },
  SS: { doorShare: 0.36, doorWindowM: 0.9, windowM: 2.4, bayWindowM: 2, bayOutM: 0.45 },
  OG: {
    doorShare: 0.3,
    doorWindowM: 0.9,
    windowM: 2.4,
    /**
     * The entry's low wing: its share of the front and its width, how far it stands behind the
     * garage, how far it is low behind its wall, and its top over the first floor.
     */
    wing: { share: 0.24, widthM: [1.9, 2.5], behindM: 0.25, deepM: 1.25, overFloorM: 0.6 },
    /** None on a house shallower than this, nor where less would be left beside or over it. */
    leastDepthM: 3.5,
    leastUpperM: 2.8,
    leastOverM: 1.2,
    backWindowM: 0.9
  },
  PB: { doorShare: 0.46, doorWindowM: 1.5, windowM: 1.95 },
  MB: { windowM: 2.4, bayM: 3.4, flatSetbackM: 0.45 },
  CO: { windowM: 2 },
  CR: {
    windowM: 1.8,
    /** Its roof, as `roof.slope`. */
    slope: { riseM: 2.5, ridgeM: 4, backM: 6.5 },
    dormer: { widthM: 2.4, wallM: 0.95, riseM: 0.5, windowM: 0.9, backM: 1.1, leastFrontM: 4.5 },
    /** The least porch beside the stair, and how far its roof stands over the porch. */
    leastPorchM: 1.5,
    overPorchM: 0.1,
    /** The most of it that the pavement may hide. */
    mostSunkM: 0.3
  },
  corner: {
    setbackM: 0.5,
    windowM: 1.1,
    pitchM: 4.2,
    sameRoofM: 0.5,
    /**
     * Its lowest floor, with a garage behind it, has a window under about every second column. The
     * wall counts them from this far over the pavement, so that a sill is a metre over it, and has
     * none with less than `leastTallM` from there to the next floor.
     */
    ground: { overPavementM: 0.15, leastTallM: 2.2 }
  },
  /** How far around a front to look for a neighbour's building, and the step of the look. */
  room: { mostM: 10, stepM: 0.25, reachM: 1 },
  /**
   * The clean body behind a front: flat runs from front to back over the footprint, its outline
   * without jogs under `jogM`. The LiDAR's heights are read in rows `rowM` deep, at most `mostRows`
   * of them. A run more must bring the mean height error down by `worthM`, be `leastRunM` deep and
   * differ from the next by `leastStepM`.
   */
  cleanBody: {
    jogM: 0.35,
    /** A corner this near the line of its neighbours goes, one that adds ground much nearer. */
    straightM: 0.05,
    straightOutM: 0.01,
    rowM: 0.25,
    mostRows: 80,
    mostRuns: 3,
    worthM: 0.1,
    leastRunM: 1.5,
    leastStepM: 0.5,
    /** How far a lower run goes on under a higher one, so that no slit is left between them. */
    underM: 0.5,
    /** Under so many measured cells, or so much of the footprint in them, today's body stays. */
    leastCells: 40,
    leastSeenShare: 0.25,
    /** And where its roof edge at the street would be more than this under today's. */
    lowFrontM: 2,
    /**
     * A street wall of today's that stands so much over the clean one stays, where the LiDAR has it
     * to within `nearM` in the first `lookM` behind the wall. It is as deep as a false front of the
     * building boxes, and no deeper than what the main front takes off.
     */
    falseFront: { leastM: 0.3, mostM: 2, deepM: 0.5, lookM: 0.8, nearM: 0.5, highShare: 0.9 }
  },
  /**
   * What the outline has before the front line: over `leastM2` of it more than `outM` out, and no
   * further past the front's ends than `pastEndM`. It is a stair, a landing or a porch where
   * `share` of the LiDAR's cells there, `seenShare` of all at least, are under `lowM` and under
   * `houseShare` of the house's height behind the line. The body then gives its ground up, and
   * `besideM` around it, to the kit's own stair and door. Not where it is a room: the middle half
   * of its cells within `room.flatM` of one height, and that over `room.overM`.
   */
  before: {
    fromM: 0.3,
    outM: 0.6,
    leastM2: 1.5,
    pastEndM: 1,
    lowM: 3,
    share: 0.5,
    houseShare: 0.5,
    seenShare: 0.4,
    besideM: 0.3,
    room: { flatM: 0.5, overM: 2 },
    /** Where the house's height is read, behind the line. */
    houseM: [0.7, 3]
  },
  /** Joining a front to today's shape of its house (`join.ts`, `house.ts`). */
  join: {
    /** Under or over these a house keeps today's shape: no room for a front, or no straight one. */
    narrowUnderM: 3,
    lowUnderM: 2.4,
    bentOverM: 2,
    /**
     * The most triangles the joined fronts may add to a house; the kit alone aims for `triangles`.
     */
    mostTriangles: 250,
    /**
     * What stands of a front over `tallM` above the base, its stairs apart, is within `mostM` of
     * its house's body: the front is up to 1.25 m deep there and a bay about 1 m more. Further off
     * it is a wall with no house behind it, as the builder and V46 both ask.
     */
    bare: { tallM: 3.5, mostM: 2.5 },
    /** The most square metres of a front, outside its own footprint, in a neighbour's building. */
    inNeighbourM2: 0.1,
    /**
     * The same is asked again of the front on the grid, this many steps inside the neighbour's
     * outline, by the builder and by V46: rounding moves a corner by up to half a step each way,
     * which along a party wall is a sliver of tenths of a square metre a finger wide.
     */
    roundingSteps: 1,
    /** The body may pass an end of the front by less than this, from rounding: it is cut too. */
    pastEndM: 0.3,
    /**
     * Edges that move the shape by less than this are taken out of the joined solid: where the
     * kit's straight walls meet a body rounded to the grid they are a dozen or two a house.
     */
    simplifyM: 0.02,
    /** A corner of the joined shape this far under the base goes down to the foot. */
    deepUnderM: 5,
    /**
     * A lot with less of the front metre than this along the front gets none of the front. Many
     * houses pass their lot line by a hand's breadth, and a cut there costs triangles for a sliver.
     */
    leastLotM: 0.3,
    /**
     * The block between a front and a wall that lies further back: how far it goes into the house,
     * how far under the roof edge it ends, and how much two roof edges under one block may differ.
     */
    fill: { inBodyM: 0.25, underRoofM: 0.1, levelM: 0.3 },
    /**
     * A front with no wall of its house within `bentOverM` behind it, and a grid step for rounding,
     * over more than this share of its width is no front of one house.
     */
    mostOpenShare: 0.2,
    gridStepM: 0.12,
    /**
     * How far a front runs on past its line's end to the house's own side. Where another street
     * side of the house begins within `cornerM` of the end, the wall there may step or slant by
     * `slantM` at most: more is a cut corner, which the front must not fill. Elsewhere it may
     * slant, as a bay's cheek does, when the side behind it is straight within `slantM` from
     * `sideFromM` to `sideToM`.
     */
    runOn: { mostM: 1, slantM: 0.2, cornerM: 3, sideFromM: 2, sideToM: 4 },
    /**
     * A corner side's front ends where the house's own wall does: an end over `pastEndM` long with
     * no wall within this behind the line is taken off. The corner wall stands 0.5 m behind the
     * line and goes on into the house, so that what is nearer needs no block behind it.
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
