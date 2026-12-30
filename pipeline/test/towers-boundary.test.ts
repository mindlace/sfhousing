// The space a building may stand in, its lots and its footprint, and the parts of a shape past it.
import { describe, expect, it } from 'vitest';
import { area, ringArea } from '../../src/lib/solids/rings';
import { boundaryFindings, partsOutside, pastFallback, spaceOf } from '../lib/towers/boundary';
import { pastFootprint, roofedCourts } from '../lib/towers/check';
import { parseShapeFile, type Point2, type ShapeFile, type ShapeSolid } from '../lib/towers/shape';
import type { TowerSite } from '../lib/towers/site';
import { solidMeshes } from '../lib/towers/solids';

const WHY = 'the mapped lot stops short of the wall';
const FRAME: ShapeFile['frame'] = { crs: 'EPSG:7131', origin: [52_815.284, 28_415.071], angle: 30 };
/** A rectangle in the frame. */
const rect = (x0: number, y0: number, x1: number, y1: number): Point2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];
/** The frame's rings as a site has them, in EPSG:7131. */
const world = (...rings: Point2[][]): Point2[][] => {
  const turn = (FRAME.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const [east, north] = FRAME.origin;
  return rings.map((ring) =>
    ring.map(([x, y]): Point2 => [east + x * cos - y * sin, north + x * sin + y * cos])
  );
};
const siteWith = (
  footprint: Point2[][],
  ...lots: Point2[][]
): Pick<TowerSite, 'footprint' | 'lots'> => ({
  footprint: world(...footprint),
  lots: lots.map((ring, i) => ({ id: `000${i + 1}`, rings: world(ring) }))
});

/** A footprint of 10 m square on a lot of 20 m square, their west sides on one line. */
const SITE = siteWith([rect(0, 5, 10, 15)], rect(0, 0, 20, 20));
const SPACE = spaceOf(SITE, FRAME);

type Sides = [x0: number, y0: number, x1: number, y1: number];
const block = (name: string, ...[x0, y0, x1, y1]: Sides): ShapeSolid => ({
  name,
  box: [x0, y0, 0, x1, y1, 9]
});
const outsideOf = (...solids: ShapeSolid[]) => partsOutside(solidMeshes({ solids }), SPACE);

const fileWith = (solids: ShapeSolid[], outside?: ShapeFile['outside']): ShapeFile => ({
  format: 'sfh-shape/2',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: FRAME,
  pastFootprintM: 0,
  ...(outside ? { outside } : {}),
  shape: { solids }
});
const found = (solids: ShapeSolid[], outside?: ShapeFile['outside'], space = SPACE) => {
  const { faults, notes } = boundaryFindings(
    fileWith(solids, outside),
    solidMeshes({ solids }),
    space
  );
  return {
    faults: faults.map((f) => f.line),
    count: faults.reduce((n, f) => n + f.count, 0),
    notes
  };
};
describe('the space', () => {
  it("is the lots and the footprint together, in the file's frame", () => {
    expect(SPACE).toHaveLength(1);
    expect(area(SPACE)).toBeCloseTo(400, 1);
    // a footprint over the lot's line widens it, a lot that is not touched is part of it too
    const over = spaceOf(
      siteWith([rect(-3, 5, 10, 15)], rect(0, 0, 20, 20), rect(40, 0, 50, 10)),
      FRAME
    );
    expect(over).toHaveLength(2);
    expect(area(over)).toBeCloseTo(400 + 30 + 100, 1);
  });

  it("has the footprint's own courts filled", () => {
    const whole = spaceOf(siteWith([rect(0, 0, 30, 30), rect(10, 10, 20, 20)]), FRAME);
    expect(area(whole)).toBeCloseTo(900, 1);
  });

  it('leaves the ground open that its lots run round, and that they enclose with the footprint', () => {
    const round = [
      rect(0, 0, 30, 10),
      rect(20, 10, 30, 30),
      rect(0, 20, 20, 30),
      rect(0, 10, 10, 20)
    ];
    for (const lots of [round, round.slice(1)]) {
      const ringed = spaceOf(siteWith([rect(0, 0, 30, 10)], ...lots), FRAME);
      expect(area(ringed)).toBeCloseTo(800, 1);
      // the hole is a ring of its own, wound clockwise
      expect(ringed.map((ring) => Math.sign(ringArea(ring))).sort()).toEqual([-1, 1]);
    }
  });
});

describe('a common lot that runs round a neighbour', () => {
  // the neighbour's lot is 40 m square, a hole in the common lot
  const common = [rect(0, 0, 60, 60), rect(10, 10, 50, 50)];
  const space = spaceOf(
    { footprint: world(rect(0, 0, 10, 10)), lots: [{ id: '0001', rings: world(...common) }] },
    FRAME
  );
  const named = [{ part: 'wing', why: WHY }];
  const [{ mesh: deep }] = solidMeshes({ solids: [block('wing', 28, 28, 32, 32)] });

  it('lets a part 2 m on to its lot, and faults one further in', () => {
    expect(found([block('wing', 5, 20, 11.9, 25)], undefined, space).faults).toEqual([]);
    expect(found([block('wing', 5, 20, 12.5, 25)], undefined, space).faults).toEqual([
      expect.stringMatching(/^wing: 4 corner.*the furthest 2\.50 m past its lots and footprint/)
    ]);
  });

  it('faults a part in the middle of it, unnamed or named past 8 m', () => {
    const wing = [block('wing', 28, 28, 32, 32)];
    for (const outside of [undefined, named])
      expect(found(wing, outside, space).faults).toEqual([
        expect.stringMatching(/^wing: 8 corner.*the furthest 18\.00 m past/)
      ]);
    expect(found([block('wing', 5, 20, 17.9, 25)], named, space).faults).toEqual([]);
  });

  it('holds the whole shape to the 8 m there too', () => {
    expect(pastFallback(deep, space)).toMatchObject({ fallback: 'past' });
  });
});

describe('the 8 m limit', () => {
  const pastBy = (metres: number) => [block('bay', 12, 5, 20 + metres, 8)];
  const named = [{ part: 'bay', why: WHY }];

  it('is one limit for check and for the score', () => {
    for (const metres of [7.9, 8.003, 8.1, 8.13, 8.3]) {
      const [{ mesh }] = solidMeshes({ solids: pastBy(metres) });
      const beyond = pastFallback(mesh, SPACE);
      expect(beyond === null).toBe(metres <= 8.12);
      expect(found(pastBy(metres), named).faults.length === 0).toBe(beyond === null);
    }
  });

  it('follows the edges, where no corner is past', () => {
    // a wall across a yard 40 m wide and 10 m deep, its ends on the lot
    const yard: Point2[] = [[0, 0], [60, 0], [60, 20], [50, 20], [50, 10], [10, 10], [10, 20], [0, 20]]; // prettier-ignore
    const space = spaceOf(siteWith([rect(0, 0, 60, 10)], yard), FRAME);
    const solids = [block('wall', 5, 19, 55, 20)];
    expect(found(solids, undefined, space).faults).toEqual([]);
    expect(pastFallback(solidMeshes({ solids })[0].mesh, space)?.why).toMatch(
      /^(9\.99|10\.0\d) m past its lots and footprint, 8 m at most$/
    );
  });
});

describe('courts ringed by footprint parts that only touch', () => {
  // four wings round a court of 10 by 10 m; no two share more than an edge
  const wings = [
    rect(0, 0, 30, 10),
    rect(20, 10, 30, 30),
    rect(0, 20, 20, 30),
    rect(0, 10, 10, 20)
  ];
  const [{ mesh }] = solidMeshes({ solids: [block('roof', 0, 0, 30, 30)] });

  it('are inside the footprint, whichever way the parts are wound', () => {
    expect(pastFootprint(mesh, wings)).toMatchObject({ corners: 0, furthestM: 0 });
    expect(
      pastFootprint(
        mesh,
        wings.map((ring) => ring.toReversed())
      ).furthestM
    ).toBe(0);
  });

  it('are asked about when a roof covers them', () => {
    const [court, ...more] = roofedCourts(mesh, wings);
    expect(more).toEqual([]);
    expect(court.areaM2).toBeCloseTo(100, 1);
    expect(Math.abs(court.furthestM - 5)).toBeLessThanOrEqual(0.02);
  });

  it('are inside it where the parts meet in no more than a corner, to a centimetre', () => {
    // St. Ignatius (d5c51b54): a school open on one side, and a wing across that side
    const school: Point2[] = [[0, 0], [30, 0], [30, 30], [0, 30], [0, 20], [20, 20], [20, 10], [0, 10]]; // prettier-ignore
    const wing = (off: number): Point2[] => [
      [-off, 10],
      [-off, 20],
      [-2, 19],
      [-2, 11]
    ];
    expect(pastFootprint(mesh, [school]).furthestM).toBeGreaterThan(4);
    for (const off of [0, 0.006]) {
      expect(pastFootprint(mesh, [school, wing(off)]).furthestM).toBeLessThanOrEqual(0.01);
      expect(roofedCourts(mesh, [school, wing(off)])[0].areaM2).toBeCloseTo(200, 0);
    }
    expect(pastFootprint(mesh, [school, wing(0.5)]).furthestM).toBeGreaterThan(4);
  });

  it('are still open where the parts leave a gap', () => {
    const gap = [...wings.slice(0, 3), rect(0, 13, 10, 20)];
    expect(pastFootprint(mesh, gap).furthestM).toBeGreaterThan(1);
    expect(roofedCourts(mesh, gap)).toEqual([]);
  });
});

describe('the parts outside', () => {
  it('allows a corner 2 m past the lot and faults one at 2.05 m, by its part', () => {
    expect(outsideOf(block('tower', 0, 5, 10, 15), block('bay', 12, 5, 22, 8))).toEqual([]);
    expect(outsideOf(block('tower', 0, 5, 10, 15), block('bay', 12, 5, 22.05, 8))).toEqual([
      {
        part: 'bay',
        corners: 4,
        furthestM: expect.closeTo(2.05, 2),
        at: [22.05, expect.any(Number), expect.any(Number)]
      }
    ]);
  });

  it('allows the whole lot, however far from the footprint', () => {
    expect(outsideOf(block('wing', 0, 0, 20, 20))).toEqual([]);
  });

  it('gives a name once, the furthest part first', () => {
    const parts = outsideOf(
      block('near', 0, 5, 23, 8),
      block('stair', 0, 5, 24, 8),
      block('stair', 0, 10, 26, 12)
    );
    expect(parts.map(({ part, corners }) => [part, corners])).toEqual([
      ['stair', 8],
      ['near', 4]
    ]);
    expect(parts[0].furthestM).toBeCloseTo(6, 2);
  });
});

describe('what check says of them', () => {
  it('faults a part past 2 m, and says what to do', () => {
    expect(found([block('bay', 12, 5, 22.05, 8)]).faults).toEqual([
      expect.stringMatching(
        /^bay: 4 corner\(s\) outside the building's space, the furthest 2\.05 m past its lots and footprint at x 22\.05, y [58]\.00, z [09]\.00 \(2 m is the most; name the part in "outside" and say why, up to 8 m\)$/
      )
    ]);
  });

  it('takes a named part up to 8 m past, and no further', () => {
    const outside = [{ part: 'bay', why: WHY }];
    expect(found([block('bay', 12, 5, 27.9, 8)], outside)).toEqual({
      faults: [],
      count: 0,
      notes: [`bay stands 7.90 m past the building's space: ${WHY}`]
    });
    const { faults, notes } = found([block('bay', 12, 5, 28.3, 8)], outside);
    expect(faults).toEqual([
      expect.stringMatching(/^bay: 4 corner.*the furthest 8\.30 m past.*\(8 m is the most/)
    ]);
    expect(notes).toEqual([]);
  });

  it('says when a named part does not stand outside, or is not in the shape', () => {
    const outside = [
      { part: 'tower', why: WHY },
      { part: 'spire', why: WHY }
    ];
    expect(found([block('tower', 0, 5, 10, 15)], outside)).toEqual({
      faults: [],
      count: 0,
      notes: [
        '"outside" names tower, which stands inside',
        '"outside" names spire, which the shape does not have'
      ]
    });
  });

  describe('of a group', () => {
    const balcony = {
      name: 'balcony',
      group: [block('slab', 12, 5, 21, 8), block('rail', 12, 5, 23, 8)]
    };
    const foundIn = (...named: [part: string, why: string][]) => {
      const file = {
        ...fileWith([]),
        format: 'sfh-shape/3',
        ...(named.length ? { outside: named.map(([part, why]) => ({ part, why })) } : {}),
        shape: { solids: [block('tower', 0, 5, 10, 15), balcony] }
      };
      const { shape, outside } = parseShapeFile(JSON.stringify(file), 'x.json');
      const { faults, notes } = boundaryFindings({ shape, outside }, solidMeshes(shape), SPACE);
      return { faults: faults.map((f) => f.line), notes };
    };

    it('names the part by its path', () => {
      expect(foundIn().faults).toEqual([
        expect.stringMatching(/^balcony \/ rail: 4 corner\(s\) outside the building's space/)
      ]);
    });

    it.each(['balcony', 'balcony / rail', 'rail'])('lets the rail stand past for %s', (part) => {
      expect(foundIn([part, WHY])).toEqual({
        faults: [],
        notes: [`balcony / rail stands 3.00 m past the building's space: ${WHY}`]
      });
    });

    it('gives the reason of the nearest item that is named', () => {
      const { notes } = foundIn(['balcony', WHY], ['balcony / rail', 'a wide rail']);
      expect(notes).toEqual([expect.stringMatching(/^balcony \/ rail .*: a wide rail$/)]);
    });

    it('says when a named item stands inside, or is not there', () => {
      const { faults, notes } = foundIn(['balcony / slab', WHY], ['balcony / post', WHY]);
      expect(faults).toHaveLength(1);
      expect(notes).toEqual([
        '"outside" names balcony / slab, which stands inside',
        '"outside" names balcony / post, which the shape does not have'
      ]);
    });
  });

  it.each([[false], [true]])('tells `a / b` from the b in group a, reversed %s', (reversed) => {
    const solids = [{ name: 'a', group: [block('b', 12, 5, 23, 8)] }, block('a / b', 12, 5, 24, 8)];
    const file = {
      ...fileWith([]),
      format: 'sfh-shape/3',
      outside: [{ part: 'a', why: WHY }],
      shape: { solids: reversed ? solids.toReversed() : solids }
    };
    const { shape, outside } = parseShapeFile(JSON.stringify(file), 'x.json');
    const { faults, notes } = boundaryFindings({ shape, outside }, solidMeshes(shape), SPACE);
    expect(faults.map((f) => f.line)).toEqual([
      expect.stringMatching(/^a \/ b: 4 corner.*the furthest 4\.00 m past/)
    ]);
    expect(notes).toEqual([`a / b stands 3.00 m past the building's space: ${WHY}`]);
  });

  it('gives four of each kind in full, then how many more', () => {
    const many = [1, 2, 3, 4, 5, 6].map((n) => block(`bay ${n}`, 12, 5, 22 + n / 2, 8));
    const unnamed = found(many);
    expect(unnamed.faults).toHaveLength(5);
    expect(unnamed.faults[0]).toMatch(/^bay 6: /);
    expect(unnamed.faults[4]).toBe('2 more like the last');
    expect(unnamed.count).toBe(6);
    const named = found(
      many,
      many.map(({ name }) => ({ part: name, why: WHY }))
    );
    expect(named.faults).toEqual([]);
    expect(named.notes).toHaveLength(5);
    expect(named.notes[4]).toBe("2 more stand past the building's space");
  });
});
