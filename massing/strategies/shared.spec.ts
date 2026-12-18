import { describe, expect, it } from 'vitest';
import { staircaseRuns } from '../geom/clean';
import type { Pt, Ring } from '../geom/frame';
import { STORY_M, type Column } from '../geom/massing';
import { area, boundsOf, union } from '../geom/rings';
import { homesWanted } from '../judge/fitted';
import { foldsFor } from '../judge/run';
import { cornerLot, lotOf, rect, skewLot, syntheticPopulation } from '../test/fixtures';
import {
  cornerSideOf,
  extentsOf,
  nearestLibrary,
  settleFloors,
  warpColumns,
  warpRing,
  WARP_KEEP_M
} from './shared';

const library = foldsFor(syntheticPopulation())[0].library;

/** The trial's warp on one axis, as the brief gives it. */
const warpAxis = (x: number, from: number, to: number, keep: number): number => {
  const k = Math.min(keep, from * 0.45, to * 0.45);
  if (x <= k) return x;
  if (x >= from - k) return to - (from - x);
  return k + ((x - k) * (to - 2 * k)) / (from - 2 * k);
};

/** Distance from p to the polyline through the ring's points, closed. */
const offRing = (p: Pt, ring: Ring): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = Math.max(
      0,
      Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))
    );
    best = Math.min(best, Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]));
  }
  return best;
};

const column = (ring: Ring, stories: number): Column => ({
  rings: [ring],
  topM: stories * STORY_M
});
const storiesOf = (columns: Column[]) => columns.map((c) => Math.round(c.topM / STORY_M));
const floorOf = (columns: Column[]) =>
  columns.reduce((s, c) => s + (area(c.rings) * c.topM) / STORY_M, 0);

describe('warpRing', () => {
  it('keeps straight edges straight', () => {
    // a diagonal crossing every break line, and a rectangle wholly in the middle
    const diagonal: Ring = [
      [0, 0],
      [100, 60],
      [0, 60]
    ];
    const warped = warpRing(diagonal, [100, 60], [140, 50], 20);
    // every point of every original edge lands on the warped outline: its pieces are straight
    for (let i = 0; i < diagonal.length; i++) {
      const a = diagonal[i];
      const b = diagonal[(i + 1) % diagonal.length];
      for (let s = 0; s <= 100; s++) {
        const p: Pt = [a[0] + ((b[0] - a[0]) * s) / 100, a[1] + ((b[1] - a[1]) * s) / 100];
        const image: Pt = [warpAxis(p[0], 100, 140, 20), warpAxis(p[1], 60, 50, 20)];
        expect(offRing(image, warped)).toBeLessThan(1e-9);
      }
    }
    // the break lines x 20 and 80, y 20 and 40 cross the diagonal at (20, 12), (33.3, 20),
    // (66.7, 40) and (80, 48), the top at x 80 and 20, the left side at y 40 and 20: 3 corners
    // and 8 breaks
    expect(warped).toHaveLength(11);
    const middle = warpRing(rect(30, 25, 70, 35), [100, 60], [140, 50], 20);
    // x 30 to 70 goes to 20 + 10 x 100 / 60 to 20 + 50 x 100 / 60; y 25 to 35 to 22.5 to 27.5
    expect(middle).toHaveLength(4);
    expect(boundsOf([middle]).minX).toBeCloseTo(20 + 1000 / 60, 9);
    expect(boundsOf([middle]).maxX).toBeCloseTo(20 + 5000 / 60, 9);
    expect(boundsOf([middle]).minY).toBeCloseTo(22.5, 9);
    expect(boundsOf([middle]).maxY).toBeCloseTo(27.5, 9);
    expect(staircaseRuns(warped)).toBe(0);
  });

  it('keeps 20 m from each edge true and stretches the middle', () => {
    expect(WARP_KEEP_M).toBe(20);
    // 100 x 60 onto 140 x 50: x keeps 20 m each side, the middle 60 m becomes 100 m; y keeps
    // 20 m each side, the middle 20 m becomes 10 m
    const ring: Ring = [
      [10, 10],
      [90, 10],
      [90, 50],
      [50, 30],
      [10, 50]
    ];
    const out = warpRing(ring, [100, 60], [140, 50], WARP_KEEP_M);
    const expected: Pt[] = [
      [10, 10],
      [130, 10],
      [130, 40],
      [70, 25],
      [10, 40]
    ];
    for (const p of expected)
      expect(Math.min(...out.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))).toBeLessThan(1e-9);
  });

  it('keeps 45% of the shorter length from each edge on a lot under 40 m, as the trial did', () => {
    // 30 m onto 10 m: 0.45 x 10 = 4.5 m stays true each side, the middle 21 m becomes 1 m
    const out = warpRing(rect(3, 3, 28, 15), [30, 30], [10, 30], WARP_KEEP_M);
    const box = boundsOf([out]);
    expect(box.minX).toBeCloseTo(3, 9);
    expect(box.maxX).toBeCloseTo(8, 9);
    // y is the same length both sides: unchanged
    expect(box.minY).toBeCloseTo(3, 9);
    expect(box.maxY).toBeCloseTo(15, 9);
    // x 15 is in the middle: 4.5 + 10.5 / 21 = 5
    expect(
      warpRing(
        [
          [15, 3],
          [20, 3],
          [15, 9]
        ],
        [30, 30],
        [10, 30],
        20
      )[0][0]
    ).toBeCloseTo(5, 9);
  });
});

describe('warpColumns', () => {
  it('keeps courts and separate buildings through the warp and the lot', () => {
    const source = lotOf(cornerLot());
    const target = lotOf({
      ...cornerLot(),
      outer: rect(0, 0, 70, 80),
      rings: [rect(0, 0, 70, 80)]
    });
    // a perimeter block round a 20 x 30 court, and a separate shed
    const block: Column = {
      rings: [rect(0, 0, 40, 50), [...rect(10, 10, 30, 40)].reverse()],
      topM: 15.5
    };
    const shed = column(rect(44, 52, 50, 60), 1);
    const out = warpColumns([block, shed], source, target, WARP_KEEP_M, false);
    expect(out).toHaveLength(2);
    const warpedBlock = out.find((c) => c.topM === 15.5)!;
    // x: 20 m kept each side, the middle 10 m of 50 becomes 30 m of 70, so 0 to 40 goes to 0 to
    // 60 and the court's 10 to 30 to 10 to 50; y: the middle 20 m of 60 becomes 40 m of 80, so
    // 0 to 50 goes to 0 to 70 and 10 to 40 to 10 to 60. 60 x 70 less 40 x 50 is 2,200 m².
    expect(warpedBlock.rings).toHaveLength(2);
    expect(area(warpedBlock.rings)).toBeCloseTo(2200, 6);
    expect(boundsOf([warpedBlock.rings[1]])).toEqual({ minX: 10, minY: 10, maxX: 50, maxY: 60 });
    // the shed, 44 to 50 by 52 to 60, goes to 64 to 70 by 72 to 80
    const warpedShed = out.find((c) => c.topM === STORY_M)!;
    expect(boundsOf(warpedShed.rings)).toEqual({ minX: 64, minY: 72, maxX: 70, maxY: 80 });
    // the shed stays its own piece, apart from the block
    expect(union(...out.map((c) => c.rings)).filter((r) => area([r]) > 0)).toHaveLength(2);
    // the source's frozen rings are left as they were
    expect(block.rings[0]).toEqual(rect(0, 0, 40, 50));
  });

  it('mirrors across the lot when asked, outers still counter-clockwise', () => {
    const lot = lotOf(cornerLot());
    const out = warpColumns([column(rect(0, 0, 10, 20), 3)], lot, lot, WARP_KEEP_M, true);
    expect(boundsOf(out[0].rings)).toEqual({ minX: 40, minY: 0, maxX: 50, maxY: 20 });
    expect(area(out[0].rings)).toBeCloseTo(200, 6);
  });
});

describe('settleFloors', () => {
  const a = column(rect(0, 0, 20, 10), 3); // 200 m² at 3 stories: 600 m²
  const b = column(rect(20, 0, 30, 10), 6); // 100 m² at 6 stories: 600 m²

  it('settles floors to within 4% of the floor wanted or one level of it', () => {
    // 1,200 to 2,000: scaled by 5/3, 3 → 5 and 6 → 10, exactly 2,000
    expect(storiesOf(settleFloors([a, b], 2000))).toEqual([5, 10]);
    // 1,200 to 1,500: scaled by 1.25, 3.75 → 4 and 7.5 → 8 (1,600); scaling again by 15/16
    // changes nothing, so the level whose area fits the 100 m² gap (the 100 m² one) loses a floor
    expect(storiesOf(settleFloors([a, b], 1500))).toEqual([4, 7]);
    // and across wants from half to three times the floor
    for (let want = 600; want <= 3600; want += 37) {
      const out = settleFloors([a, b], want);
      const gap = Math.abs(floorOf(out) - want);
      const largestLevel = Math.max(...out.map((c) => area(c.rings)));
      expect(gap <= 0.04 * want || gap <= largestLevel).toBe(true);
    }
  });

  it('works on whole floors of 3.1 m and leaves out columns under a story', () => {
    const low = { rings: [rect(0, 10, 5, 15)], topM: 2 };
    const out = settleFloors([{ ...a, topM: 9.7 }, low], 600);
    expect(out).toHaveLength(1);
    expect(out[0].topM).toBeCloseTo(9.3, 9);
  });

  it('never flattens a stepped building: its roof levels stay apart and in order', () => {
    // 2, 3 and 4 stories, 100 m² each (900 m²), asked for 360: rounding 0.8, 1.2 and 1.6 would
    // make 1, 1 and 2; the levels stay 1, 2 and 3, and no step lands on another
    const steps = [2, 3, 4].map((s, i) => column(rect(10 * i, 0, 10 * i + 10, 10), s));
    expect(storiesOf(settleFloors(steps, 360))).toEqual([1, 2, 3]);
  });

  it('never makes a tall thin column a spike: each level moves one floor past the scale', () => {
    // 300 m² at 3 stories and a 5 m² column at 20 (1,000 m²) asked for 1,040: scaled by 1.04,
    // 3 stays 3 and 20 → 21 (1,005); the 35 m² gap fits only the thin column, which takes one
    // more floor and no more (the trial's loop would take it to 28)
    const base = column(rect(0, 0, 30, 10), 3);
    const thin = column(rect(30, 0, 32.5, 2), 20);
    expect(storiesOf(settleFloors([base, thin], 1040))).toEqual([3, 22]);
  });

  it('never rises past the peak: ground the warp crushed is not made up in height', () => {
    // 20 m² at 2 stories asked for 600 m²: scaling would make it 30 stories; at a peak of 3 it
    // stops at 3, and no floor is added past it
    expect(storiesOf(settleFloors([column(rect(0, 0, 10, 2), 2)], 600, 3))).toEqual([3]);
    // levels under a peak keep apart below it: 2 and 4 stories scaled by 3 at a peak of 5
    const two = column(rect(0, 0, 10, 10), 2);
    const four = column(rect(10, 0, 20, 10), 4);
    expect(storiesOf(settleFloors([two, four], 3 * 600, 5))).toEqual([4, 5]);
  });
});

describe('settleFloors under a peak lower than the roof levels', () => {
  it('merges the levels closest in height until they fit under the peak', () => {
    // 2 stories on 100 m², 3 on 20, 5 on 60 and 6 on 30: four levels under a peak of 3. The
    // closest are 2 and 3 (one story apart; 5 and 6 tie, the lower pair goes first), merged
    // into the one with more ground, 2. Then 2, 5 and 6 under a peak of 3: 1, 2 and 3 stories,
    // 120 + 120 + 90 = 330 m², exactly the floor wanted
    const steps = [
      column(rect(0, 0, 10, 10), 2),
      column(rect(10, 0, 12, 10), 3),
      column(rect(12, 0, 18, 10), 5),
      column(rect(18, 0, 21, 10), 6)
    ];
    const out = settleFloors(steps, 330, 3);
    expect(storiesOf(out)).toEqual([1, 1, 2, 3]);
    expect(floorOf(out)).toBeCloseTo(330, 6);
    // without the merge the four levels would be kept apart past the peak, to 4 stories
    expect(Math.max(...storiesOf(settleFloors(steps, 3300, 3)))).toBe(3);
  });
});

describe('nearestLibrary', () => {
  const featuresOf = (lot: ReturnType<typeof lotOf>, homes: number) => {
    const e = extentsOf(lot);
    return {
      homes,
      area: lot.areaM2,
      aspect: e.width / e.depth,
      corner: cornerSideOf(lot) !== null
    };
  };
  const score = (x: ReturnType<typeof featuresOf>, y: ReturnType<typeof featuresOf>) =>
    Math.abs(Math.log(x.homes / x.area) - Math.log(y.homes / y.area)) * 1.3 +
    Math.abs(Math.log(x.area / y.area)) +
    0.6 * Math.abs(Math.log(x.aspect / y.aspect)) +
    (x.corner === y.corner ? 0 : 0.35);

  it("ranks the library by the trial's likeness of lot and homes", () => {
    for (const [lot, homes] of [
      [lotOf(skewLot()), 30],
      [lotOf(cornerLot()), 40]
    ] as const) {
      const near = nearestLibrary(library, lot, homes, 15);
      expect(near).toHaveLength(15);
      const want = featuresOf(lot, homes);
      const all = library.buildings
        .map((b) => score(want, featuresOf(b.lot, homesWanted(b, library.floorPerHome))))
        .sort((p, q) => p - q);
      const got = near.map((b) =>
        score(want, featuresOf(b.lot, homesWanted(b, library.floorPerHome)))
      );
      for (let i = 0; i < 15; i++) expect(got[i]).toBeCloseTo(all[i], 9);
    }
  });

  it('puts a library building first for its own lot and homes', () => {
    const own = library.buildings[7];
    const homes = homesWanted(own, library.floorPerHome);
    const [first] = nearestLibrary(library, own.lot, homes, 5);
    const firstHomes = homesWanted(first, library.floorPerHome);
    expect(score(featuresOf(first.lot, firstHomes), featuresOf(own.lot, homes))).toBe(0);
  });
});

describe('cornerSideOf', () => {
  it('finds the second street on the left, the right or neither', () => {
    expect(cornerSideOf(lotOf(cornerLot()))).toBe('left');
    expect(cornerSideOf(lotOf({ ...cornerLot(), streetSides: [true, true, false, false] }))).toBe(
      'right'
    );
    expect(cornerSideOf(lotOf(skewLot()))).toBeNull();
    // front and back streets make a through lot, not a corner
    expect(
      cornerSideOf(lotOf({ ...cornerLot(), streetSides: [true, false, true, false] }))
    ).toBeNull();
    expect(cornerSideOf(lotOf({ ...cornerLot(), streetSides: [true, true, true, true] }))).toBe(
      'both'
    );
  });
});

describe('extentsOf', () => {
  it("is the lot's bounding box in its frame", () => {
    expect(extentsOf(lotOf(skewLot()))).toEqual({
      minX: 0,
      minY: 0,
      width: 40 + 35 * Math.tan((27 * Math.PI) / 180),
      depth: 35
    });
  });
});
