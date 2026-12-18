import { describe, expect, it } from 'vitest';
import { checkSolids, staircaseRuns } from '../geom/clean';
import { floorAreaM2, solidsToMassing, STORY_M, type Massing, type Solid } from '../geom/massing';
import { area, boundsOf, difference, intersect, region, union } from '../geom/rings';
import { fitFloorPerHome } from '../judge/fitted';
import { freezeBuildings, type Library } from '../judge/library';
import { foldsFor } from '../judge/run';
import type { Ring } from '../geom/frame';
import type { RealBuilding } from '../population/types';
import {
  buildingOn,
  cornerLot,
  lotOf,
  rect,
  skewLot,
  syntheticPopulation,
  wedgeLot
} from '../test/fixtures';
import {
  areaInBox,
  cellsOf,
  mergeRoofs,
  distancesIn,
  joinSmall,
  layPieces,
  pieces,
  piecesOf,
  scorePiece,
  type SpotReading
} from './pieces';
import { STRATEGIES } from './registry';
import { nearestLibrary } from './shared';

const library = foldsFor(syntheticPopulation())[0].library;
const sum = (a: number, b: number) => a + b;

/** Just what the growth reads: the buildings, and a floor-per-home fit on them. */
const tiny = (buildings: RealBuilding[]) =>
  ({ buildings, floorPerHome: fitFloorPerHome(buildings) }) as unknown as Library;

/** A 30 x 60 m lot built whole at three stories (9.3 m), 54 homes: 100 m² a home, 5,400 m². */
const wholeLot = (id: string, streetSides = [true, false, false, false]) =>
  buildingOn(
    lotOf({
      id,
      outer: rect(0, 0, 30, 60),
      rings: [rect(0, 0, 30, 60)],
      areaM2: 1800,
      streetSides
    }),
    { columns: [{ rings: [rect(0, 0, 30, 60)], topM: 3 * STORY_M }] },
    54
  );

const groundOf = (solids: Solid[]) => union(...solids.map((s) => region([s.ring])));

describe('pieces', () => {
  it('is in the registry after the refit', () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(['today', 'refit', 'pieces', 'parts']);
  });

  describe('cuts pieces only from library buildings', () => {
    // a 30 x 30 m lot, the street on the front, a 20 x 10 m block of three stories at its front
    // left corner
    const source = buildingOn(
      lotOf({
        id: 'cut',
        outer: rect(0, 0, 30, 30),
        rings: [rect(0, 0, 30, 30)],
        areaM2: 900,
        streetSides: [true, false, false, false]
      }),
      { columns: [{ rings: [rect(0, 0, 20, 10)], topM: 3 * STORY_M }] }
    );
    freezeBuildings([source]);
    const cut = piecesOf(source, 15, 3);
    const at = (x: number, y: number) => cut.find((p) => p.at[0] === x && p.at[1] === y)!;

    it('every 3 m up to two steps short of the far side, 15 m squares', () => {
      // origins 0, 3, ..., 24 each way (30 − 2 × 3): 9 × 9
      expect(cut).toHaveLength(81);
      expect(new Set(cut.map((p) => p.buildingId))).toEqual(new Set(['cut']));
      for (const p of cut)
        for (const c of p.columns) {
          const b = boundsOf(c.rings);
          expect(b.minX).toBeGreaterThanOrEqual(-1e-9);
          expect(b.minY).toBeGreaterThanOrEqual(-1e-9);
          expect(b.maxX).toBeLessThanOrEqual(15 + 1e-9);
          expect(b.maxY).toBeLessThanOrEqual(15 + 1e-9);
        }
    });

    it('clips the columns to the square, in its own metres, with its own numbers', () => {
      const corner = at(0, 0);
      // x 0 to 15 of the 20 m block, its whole 10 m depth
      expect(corner.columns).toHaveLength(1);
      expect(area(corner.columns[0].rings)).toBeCloseTo(150, 6);
      expect(corner.columns[0].topM).toBeCloseTo(3 * STORY_M, 9);
      // the square's middle (7.5, 7.5): 7.5 m from the front and from the left side
      expect(corner.toStreetM).toBeCloseTo(7.5, 9);
      expect(corner.toSideM).toBeCloseTo(7.5, 9);
      // all 225 m² of the square in the lot, 150 m² of it three stories
      const cornerCells = cellsOf(corner);
      expect(cornerCells.inLotM2.reduce(sum, 0)).toBeCloseTo(225, 9);
      expect(cornerCells.floorM2.reduce(sum, 0)).toBeCloseTo(450, 9);
      expect(corner.topStories).toBe(3);

      const inner = at(12, 3);
      // x 12 to 20 by y 3 to 10, moved to the square's corner: x 0 to 8, y 0 to 7
      expect(inner.columns).toHaveLength(1);
      const b = boundsOf(inner.columns[0].rings);
      expect([b.minX, b.minY, b.maxX, b.maxY].map((v) => Number(v.toFixed(6)))).toEqual([
        0, 0, 8, 7
      ]);
      // middle (19.5, 10.5): 10.5 from the front, 10.5 from the right side
      expect(inner.toStreetM).toBeCloseTo(10.5, 9);
      expect(inner.toSideM).toBeCloseTo(10.5, 9);

      const far = at(24, 24);
      // x and y 24 to 39 on a 30 m lot: 6 x 6 of the square in the lot, nothing built
      expect(far.columns).toEqual([]);
      expect(cellsOf(far).inLotM2.reduce(sum, 0)).toBeCloseTo(36, 9);
      // middle (31.5, 31.5), outside: 1.5 and 31.5 from the front's end at (30, 0), and 1.5
      // each way from the back right corner
      expect(far.toStreetM).toBeCloseTo(Math.hypot(1.5, 31.5), 9);
      expect(far.toSideM).toBeCloseTo(Math.hypot(1.5, 1.5), 9);
    });

    it('reads its distances over the part of its square a spot has in its lot', () => {
      // x 0 to 7.6 of the corner square: its middle (3.8, 7.5) is 7.5 from the front and 3.8
      // from the left side
      const part = distancesIn(at(0, 0), { minX: 0, minY: 0, maxX: 7.6, maxY: 15 });
      expect(part.toStreetM).toBeCloseTo(7.5, 9);
      expect(part.toSideM).toBeCloseTo(3.8, 9);
      // and its cells: x 24 to 39 of the far square holds the lot's 6 m in its first two
      // columns and rows of cells, nothing built
      const far = cellsOf(at(24, 24));
      expect(far.inLotM2.map((v) => Math.round(v))).toEqual(
        Array.from({ length: 25 }, (_, k) => (k % 5 < 2 && k < 10 ? 9 : 0))
      );
      expect(far.floorM2.every((v) => v === 0)).toBe(true);
    });

    it('draws only on the 18 nearest and names those it lays, whatever stands next door', () => {
      const lot = lotOf(skewLot());
      const plain = pieces.run({ lot, homes: 30, seed: 5, library })!;
      expect(plain.sources.length).toBeGreaterThan(0);
      const nearest = new Set(nearestLibrary(library, lot, 30, 18).map((b) => b.id));
      for (const id of plain.sources) {
        expect(library.ids.has(id)).toBe(true);
        expect(nearest.has(id)).toBe(true);
      }
      expect(new Set(plain.sources).size).toBe(plain.sources.length);
      // a tower next door is never a shape: the building is the same with or without it
      const tower: Massing = { columns: [{ rings: [rect(-30, 0, 0, 35)], topM: 120 }] };
      const beside = pieces.run({
        lot: { ...lot, neighbours: tower },
        homes: 30,
        seed: 5,
        library
      });
      expect(beside).toEqual(plain);
    });
  });

  it('measures rings in a box, concave or holed', () => {
    // an L of 64 m² in the box x and y 2 to 8: 6 x 2 along its foot and 2 x 4 up its leg
    const ell: Ring = [
      [0, 0],
      [10, 0],
      [10, 4],
      [4, 4],
      [4, 10],
      [0, 10]
    ];
    const box = { minX: 2, minY: 2, maxX: 8, maxY: 8 };
    expect(areaInBox([ell], box)).toBeCloseTo(12 + 8, 9);
    // a 10 m square less a hole x and y 3 to 6, in the box 0 to 5: 25 less the hole's 2 x 2
    const holed = [rect(0, 0, 10, 10), [...rect(3, 3, 6, 6)].reverse()];
    expect(areaInBox(holed, { minX: 0, minY: 0, maxX: 5, maxY: 5 })).toBeCloseTo(21, 9);
  });

  describe('scores height cell by cell against what is laid, as the trial did', () => {
    // three 30 x 30 m mid-block lots of three stories: built from x 6 on, built only in the far
    // corner (x and y 20 to 30), built whole. Their (0, 0) squares: open on the left 6 m and
    // built on the rest; open; built
    const onLot = (id: string, built: Ring) =>
      buildingOn(
        lotOf({
          id,
          outer: rect(0, 0, 30, 30),
          rings: [rect(0, 0, 30, 30)],
          areaM2: 900,
          streetSides: [true, false, false, false]
        }),
        { columns: [{ rings: [built], topM: 3 * STORY_M }] }
      );
    const first = (b: RealBuilding) =>
      piecesOf(b, 15, 3).find((p) => p.at[0] === 0 && p.at[1] === 0)!;
    const leftOpen = first(onLot('left-open', rect(6, 0, 30, 30)));
    const open = first(onLot('open', rect(20, 20, 30, 30)));
    const whole = first(onLot('whole', rect(0, 0, 30, 30)));
    // a spot whose square is all in its lot, 7.5 m from the street and the side as the pieces
    // are, with its left two columns of cells (x 0 to 6) laid open
    const laidM2 = Array.from({ length: 25 }, (_, k) => (k % 5 < 2 ? 9 : 0));
    const spot: SpotReading = {
      inLotM2: Array(25).fill(9),
      laidM2,
      laidFloorM2: Array(25).fill(0),
      part: { minX: 0, minY: 0, maxX: 15, maxY: 15 },
      whole: true,
      toStreetM: 7.5,
      toSideM: 7.5
    };

    it('cuts each piece into 3 m cells of ground and floor', () => {
      const cells = cellsOf(leftOpen);
      expect(cells.inLotM2.every((v) => Math.abs(v - 9) < 1e-9)).toBe(true);
      // x 0 to 6 open, 6 to 15 three stories of 9 m² a cell
      expect(cells.floorM2.map((v) => Math.round(v))).toEqual(
        Array.from({ length: 25 }, (_, k) => (k % 5 < 2 ? 0 : 27))
      );
    });

    it('takes a piece open where the laid ground is open, built where nothing is laid', () => {
      // the left-open piece agrees with every laid cell, as the open one does: no height cost,
      // and the distances agree, so neither costs anything
      expect(scorePiece(leftOpen, spot)).toBeCloseTo(0, 9);
      expect(scorePiece(open, spot)).toBeCloseTo(0, 9);
      // the whole piece is three stories over the 10 laid open cells: 1.6 x min(1.5, 3 / 2)
      // each, 90 of 225 m²: 0.96
      expect(scorePiece(whole, spot)).toBeCloseTo((90 * 1.6 * 1.5) / 225, 9);
    });
  });

  describe('lays pieces from the street inward until the floor wanted is reached', () => {
    // every library building is a 30 x 60 m lot built whole at three stories, 100 m² a home in
    // whole stories, so the floor wanted is homes x 100 and every piece inside its lot is built
    const lib = tiny([wholeLot('A'), wholeLot('B'), wholeLot('C')]);
    const target = lotOf({
      id: 'target',
      outer: rect(0, 0, 30, 60),
      rings: [rect(0, 0, 30, 60)],
      areaM2: 1800,
      streetSides: [true, false, false, false]
    });

    it('stops in the first row of squares when it holds the floor', () => {
      // 10 homes want 1,000 m². The first row of spots (y 0 to 15) lays at most 30 x 15 at
      // three stories, 1,350 m², before the next row (y 9) is reached: nothing is built behind
      // y 15
      const out = pieces.run({ lot: target, homes: 10, seed: 1, library: lib })!;
      const ground = groundOf(out.solids);
      expect(boundsOf(ground).maxY).toBeLessThanOrEqual(15 + 1e-6);
      expect(boundsOf(ground).minY).toBeCloseTo(0, 6);
      const floor = floorAreaM2(solidsToMassing(out.solids));
      // whole floors only: three stories over at least 1,000 / 3 m² of ground
      expect(floor).toBeGreaterThanOrEqual(1000 - 0.5);
      expect(floor).toBeLessThanOrEqual(1350 + 0.5);
    });

    it('goes deeper for more homes, the front built first', () => {
      // 25 homes want 2,500 m²: the first row holds at most 1,350 and the second (y 15 to 24)
      // at most 810 more, so the third row (from y 18) is begun and nothing lies behind y 33
      const out = pieces.run({ lot: target, homes: 25, seed: 1, library: lib })!;
      const ground = groundOf(out.solids);
      expect(boundsOf(ground).maxY).toBeGreaterThan(15);
      expect(boundsOf(ground).maxY).toBeLessThanOrEqual(33 + 1e-6);
      const front = area(intersect(ground, region([rect(0, 0, 30, 15)])));
      const back = area(intersect(ground, region([rect(0, 15, 30, 33)])));
      expect(front).toBeGreaterThan(back);
      const floor = floorAreaM2(solidsToMassing(out.solids));
      expect(Math.abs(floor - 2500)).toBeLessThanOrEqual(Math.max(0.04 * 2500, area(ground)));
    });

    it('starts along the front from the corner side', () => {
      // the second street on the right: spots go from the right; the right column of spots is
      // within 9 m of a street all the way back, so it is laid before the inner front spots
      const corner = lotOf({
        id: 'corner-right',
        outer: rect(0, 0, 30, 60),
        rings: [rect(0, 0, 30, 60)],
        areaM2: 1800,
        streetSides: [true, true, false, false]
      });
      const cornerLib = tiny([
        wholeLot('A', [true, true, false, false]),
        wholeLot('B', [true, true, false, false]),
        wholeLot('C', [true, true, false, false])
      ]);
      const out = pieces.run({ lot: corner, homes: 4, seed: 1, library: cornerLib })!;
      // 400 m² is reached in the right-hand squares (x 27 to 30 and 18 to 27 at the front)
      // before the left of the front: nothing is built left of x 18
      const ground = groundOf(out.solids);
      expect(boundsOf(ground).minX).toBeGreaterThanOrEqual(18 - 1e-6);
      expect(boundsOf(ground).maxX).toBeCloseTo(30, 6);
    });

    it('scores a piece on the part of the square in the lot, as the trial counted cells', () => {
      // A row lot 7.6 m wide: each spot's square has only x 0 to 7.6 in the lot. Row buildings
      // 7.6 x 30 m built whole are inside their lot over that part, and match its distances
      // exactly at the right depth. Wide corner lots, open on their first 10 m, are inside over
      // the whole square, but their left street puts that part 3.8 m from a street, not 7.5
      // (score 0.19 or more), and further in they lie 19 m or more from a side (0.3). Scored on
      // the whole square, a row piece would pay 1.2 x (1 − 7.6 / 15) = 0.59 for the share past
      // its lot, and the open wide pieces would be laid instead.
      const row = (id: string) =>
        buildingOn(
          lotOf({
            id,
            outer: rect(0, 0, 7.6, 30),
            rings: [rect(0, 0, 7.6, 30)],
            areaM2: 228,
            streetSides: [true, false, false, false]
          }),
          { columns: [{ rings: [rect(0, 0, 7.6, 30)], topM: 3 * STORY_M }] },
          7
        );
      const wide = (id: string) =>
        buildingOn(
          lotOf({
            id,
            outer: rect(0, 0, 30, 30),
            rings: [rect(0, 0, 30, 30)],
            areaM2: 900,
            streetSides: [true, false, false, true]
          }),
          { columns: [{ rings: [rect(10, 0, 30, 30)], topM: 3 * STORY_M }] },
          18
        );
      const lib = tiny([row('R1'), row('R2'), row('R3'), wide('W1'), wide('W2'), wide('W3')]);
      const target = lotOf({
        id: 'row-target',
        outer: rect(0, 0, 7.6, 30),
        rings: [rect(0, 0, 7.6, 30)],
        areaM2: 228,
        streetSides: [true, false, false, false]
      });
      const out = pieces.run({ lot: target, homes: 6, seed: 1, library: lib })!;
      expect(out).not.toBeNull();
      for (const id of out.sources) expect(['R1', 'R2', 'R3']).toContain(id);
      // the front is built across the lot
      const front = area(intersect(groundOf(out.solids), region([rect(0, 0, 7.6, 15)])));
      expect(front).toBeGreaterThan(0.95 * 7.6 * 15);
    });
  });

  it('returns clean solids on the skew, wedge and corner lots', () => {
    for (const fixture of [skewLot(), wedgeLot(), cornerLot()])
      for (const angle of [0, 27, 133]) {
        const lot = lotOf(fixture, angle);
        const out = pieces.run({ lot, homes: 40, seed: 3, library })!;
        expect(out.solids.length).toBeGreaterThan(0);
        expect(out.sources.length).toBeGreaterThan(0);
        expect(out.solids.map((s) => staircaseRuns(s.ring)).reduce(sum, 0)).toBe(0);
        expect(checkSolids(out.solids, lot.rings)).toEqual({
          outsideLot: 0,
          overlapping: 0,
          unsupported: 0
        });
      }
  });

  describe('joins patches under 45 m² to the neighbour sharing the most edge', () => {
    const lot20 = lotOf({
      id: 'join',
      outer: rect(0, 0, 20, 10),
      rings: [rect(0, 0, 20, 10)],
      areaM2: 200,
      streetSides: [true, false, false, false]
    });
    const laid = (rings: Ring[], stories: number) => ({ rings, stories, bounds: boundsOf(rings) });
    const summary = (patches: { rings: Ring[]; stories: number }[]) =>
      patches
        .map((p) => [p.stories, Number(area(p.rings).toFixed(3))])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

    it('leaves a small built patch open when open ground holds more of its edge', () => {
      // a 10 x 10 block of three stories and a 4 x 8 block of five beside it (32 m²): the block
      // shares 8 m with the three stories and 12 m with the open ground (its right 8 m and its
      // top 4 m), so it goes to the open ground: 100 m² built, 100 m² open
      const patches = joinSmall(
        [laid([rect(0, 0, 10, 10)], 3), laid([rect(10, 0, 14, 8)], 5)],
        lot20
      );
      expect(summary(patches)).toEqual([
        [0, 100],
        [3, 100]
      ]);
    });

    it('builds over a small court, at the height of the side it shares most with', () => {
      // a 3 x 4 court (x 9 to 12, y 3 to 7, 12 m²) between three stories on the left (96 m²)
      // and five on the right (92 m²): 6 m of its edge is on the left, 8 m on the right, so it
      // takes five stories: 96 and 104 m², nothing open
      const left: Ring = [
        [0, 0],
        [10, 0],
        [10, 3],
        [9, 3],
        [9, 7],
        [10, 7],
        [10, 10],
        [0, 10]
      ];
      const right: Ring = [
        [10, 0],
        [20, 0],
        [20, 10],
        [10, 10],
        [10, 7],
        [12, 7],
        [12, 3],
        [10, 3]
      ];
      const patches = joinSmall([laid([left], 3), laid([right], 5)], lot20);
      expect(summary(patches)).toEqual([
        [3, 96],
        [5, 104]
      ]);
    });
  });

  it('lays a square’s open ground with its built ground, so no later piece fills it', () => {
    // one library building on a 24 x 15 m lot, built at three stories but for an open court
    // x 9 to 15, y 3 to 12 (54 m²): 9 homes, 102 m² a home. 2 homes want 204 m², which the
    // first square's 171 m² at three stories (513 m²) holds, so one square is laid: its whole
    // 15 x 15 m of ground, the court as open ground, whichever of the two exact pieces (from
    // the left or from the right) is taken
    const courtLot = (id: string) =>
      lotOf({
        id,
        outer: rect(0, 0, 24, 15),
        rings: [rect(0, 0, 24, 15)],
        areaM2: 360,
        streetSides: [true, false, false, false]
      });
    const source = buildingOn(
      courtLot('court-source'),
      {
        columns: [
          { rings: [rect(0, 0, 24, 15), [...rect(9, 3, 15, 12)].reverse()], topM: 3 * STORY_M }
        ]
      },
      9
    );
    const lib = tiny([source]);
    const grown = layPieces(
      { lot: courtLot('court-target'), homes: 2, seed: 1, library: lib },
      204
    )!;
    const built = union(...grown.built.map((b) => b.rings));
    expect(area(built)).toBeCloseTo(171, 3);
    expect(area(grown.laid)).toBeCloseTo(225, 3);
    expect(area(difference(grown.laid, built))).toBeCloseTo(54, 3);
  });

  describe('merges roofs within a story', () => {
    it('maps each roof to the highest of its run, a new run past one story and 13%', () => {
      // from the top: 20; 18 is 2 under, within 13% of 20 (2.6): 20. 17 is 3 under: a new
      // run. 9 is far under: new; 8 is one under, not more than max(1, 1.17): 9. 7 is 2 under
      // 9: new. 3: new; 2 one under: 3
      const merged = mergeRoofs([2, 3, 7, 8, 9, 17, 18, 20]);
      expect(Object.fromEntries(merged)).toEqual({
        20: 20,
        18: 20,
        17: 17,
        9: 9,
        8: 9,
        7: 7,
        3: 3,
        2: 3
      });
    });

    it('leaves one roof where the pieces stand a story apart', () => {
      // library buildings of five stories at the front and six at the back, each half the lot:
      // every piece is five, six or both, and the two are within a story, so one roof
      const split = (id: string) =>
        buildingOn(
          lotOf({
            id,
            outer: rect(0, 0, 30, 60),
            rings: [rect(0, 0, 30, 60)],
            areaM2: 1800,
            streetSides: [true, false, false, false]
          }),
          {
            columns: [
              { rings: [rect(0, 0, 30, 30)], topM: 5 * STORY_M },
              { rings: [rect(0, 30, 30, 60)], topM: 6 * STORY_M }
            ]
          },
          99
        );
      const lib = tiny([split('S1'), split('S2'), split('S3')]);
      const target = lotOf({
        id: 'target',
        outer: rect(0, 0, 30, 60),
        rings: [rect(0, 0, 30, 60)],
        areaM2: 1800,
        streetSides: [true, false, false, false]
      });
      const out = pieces.run({ lot: target, homes: 40, seed: 2, library: lib })!;
      expect(new Set(out.solids.map((s) => s.topM)).size).toBe(1);
    });
  });

  it('gives the same building for the same inputs', () => {
    const lot = lotOf(wedgeLot(), 12);
    const first = pieces.run({ lot, homes: 40, seed: 9, library });
    expect(first).not.toBeNull();
    // another lot run between makes no difference
    pieces.run({ lot: lotOf(skewLot()), homes: 25, seed: 4, library });
    expect(pieces.run({ lot, homes: 40, seed: 9, library })).toEqual(first);
    // and the seed changes it
    const other = new Set<string>();
    for (let seed = 0; seed < 4; seed++)
      other.add(JSON.stringify(pieces.run({ lot, homes: 40, seed, library })!.solids));
    expect(other.size).toBeGreaterThan(1);
  });
});
