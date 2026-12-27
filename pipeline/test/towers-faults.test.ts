// The faults `scripts/assay try` names, on meshes and pieces spoiled one way each.
import { describe, expect, it } from 'vitest';
import { GRID_EXTENT, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import type { SolidMesh } from '../../src/lib/solids/piece';
import type { LocalFit } from '../lib/solids/fitted';
import { countOf, fewOf, solidFaults } from '../lib/towers/check';
import { cleaningFaults, pieceFaults } from '../lib/towers/faults';
import { modelFit, snapModel, type ModelledBuilding } from '../lib/towers/pieces';
import type { ShapeSolid } from '../lib/towers/shape';
import { solidMeshes, type LocalMesh, type NamedMesh } from '../lib/towers/solids';

const BLOCK: ShapeSolid = { name: 'block', box: [0, 0, 0, 10, 10, 30] };
const [SOLID] = solidMeshes({ solids: [BLOCK] });

describe('fewOf', () => {
  it('writes four lines and counts the rest, without working those out', () => {
    const made: number[] = [];
    const faults = fewOf([1, 2, 3, 4, 5, 6], (n) => {
      made.push(n);
      return `fault ${n}`;
    });
    expect(made).toEqual([1, 2, 3, 4]);
    expect(faults.map((f) => f.line)).toEqual([
      'fault 1',
      'fault 2',
      'fault 3',
      'fault 4',
      '2 more like the last'
    ]);
    expect(countOf(faults)).toBe(6);
    expect(countOf(fewOf([1, 2, 3, 4], String))).toBe(4);
  });
});

describe('the faults of the solids', () => {
  it('shortens each kind apart, and counts every one', () => {
    const opened = (name: string): NamedMesh => ({
      name,
      mesh: { ...SOLID.mesh, indices: SOLID.mesh.indices.slice(3) }
    });
    const slivers = solidMeshes({
      solids: Array.from({ length: 6 }, (_, i) => ({
        name: `sliver ${i}`,
        box: [i, 0, 0, i + 0.1, 0.1, 0.5]
      }))
    });
    const faults = solidFaults([
      ...slivers.slice(0, 5),
      ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(opened),
      slivers[5],
      SOLID
    ]);
    expect(faults.map((f) => f.line.replace(/:.*/, ''))).toEqual([
      ...['a', 'b', 'c', 'd'],
      '3 more like the last',
      ...['sliver 0', 'sliver 1', 'sliver 2', 'sliver 3'],
      '2 more like the last'
    ]);
    expect(countOf(faults)).toBe(13);
  });
});

/** The block's mesh with its corners moved. */
const moved = (move: (x: number, y: number, z: number) => number[]): LocalMesh => {
  const { positions, ...rest } = SOLID.mesh;
  const corners = Array.from({ length: positions.length / 3 }, (_, v) =>
    move(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2])
  );
  return { ...rest, positions: Float64Array.from(corners.flat()) };
};

/** The block with the roof cut from a corner that stands `along` m along its first edge. */
function withRoofCorner(along: number, out = 0): LocalMesh {
  const { positions, indices, groups } = SOLID.mesh;
  const at = (v: number) => [...positions.subarray(3 * v, 3 * v + 3)];
  const triangles = Array.from({ length: indices.length / 3 }, (_, t) => [
    ...indices.subarray(3 * t, 3 * t + 3)
  ]);
  const isTop = (v: number) => at(v)[2] === 30;
  const roof = triangles.find((t) => t.every(isTop))!;
  const [a, b] = roof;
  const length = Math.hypot(at(b)[0] - at(a)[0], at(b)[1] - at(a)[1]);
  const middle = positions.length / 3;
  const point = at(a).map((v, k) => v + ((at(b)[k] - v) * along) / length);
  point[2] += out;
  const cut = triangles.flatMap((t) => {
    const side = [0, 1, 2].find((k) => {
      const ends = [t[k], t[(k + 1) % 3]];
      return ends.includes(a) && ends.includes(b);
    });
    if (side === undefined) return [t];
    const [p, q, r] = [0, 1, 2].map((k) => t[(side + k) % 3]);
    return [
      [p, middle, r],
      [middle, q, r]
    ];
  });
  return {
    positions: Float64Array.from([...positions, ...point]),
    indices: Uint32Array.from(cut.flat()),
    groups: new Uint32Array(cut.length).fill(groups[0])
  };
}

describe('the faults of cleaning', () => {
  const faultsOf = async (cleaned: LocalMesh) =>
    (await cleaningFaults([SOLID], SOLID.mesh, cleaned)).map((f) => f.line);

  it('are none where nothing moved', async () => {
    expect(await faultsOf(SOLID.mesh)).toEqual([]);
    // 4 mm is within what cleaning may do
    expect(await faultsOf(moved((x, y, z) => [x, y, z === 30 ? 30.004 : 0]))).toEqual([]);
  });

  it.each<[string, LocalMesh, RegExp]>([
    [
      'the volume',
      moved((x, y, z) => [x, y, z && 30.02]),
      /^cleaning changes the volume by 0\.067%, 0\.05% at most$/
    ],
    [
      'the surface',
      moved((x, y, z) => [x, y, z && 29.988]),
      /^cleaning moves the surface by over 5 mm at x \d+\.\d\d, y \d+\.\d\d, z 29\.\d\d \(block\)$/
    ],
    [
      'a corner off the surface',
      withRoofCorner(5, 0.03),
      /^cleaning moves a corner 0\.030 m off the surface, 0\.02 at most, at x .* z 30\.03 \(block\)$/
    ],
    [
      'two corners in one place',
      withRoofCorner(0.0004),
      /^two corners 0\.00040 m apart at x .* z 30\.00 \(block\)$/
    ],
    [
      'a triangle turned from every face',
      withRoofCorner(5, 0.3),
      /^cleaning turns \d+\.\d\d m2 away from every face at x .* \(block\)$/
    ],
    [
      'a face that gains',
      moved((x, y, z) => [x && 10.02, y, z]),
      /^cleaning adds \d+\.\d\d m2 to the face at x .* \(block\)$/
    ]
  ])('names %s', async (_, cleaned, line) => {
    expect(await faultsOf(cleaned)).toContainEqual(expect.stringMatching(line));
  });
});

describe('the faults of the pieces', () => {
  /** A place downtown on the grid. */
  const [X0, Y0] = [42_950_000, 103_750_000];
  const UNIT = tileUnitMetres(15, Math.floor(Y0 / GRID_EXTENT), GRID_EXTENT);
  const n = SOLID.mesh.positions.length / 3;
  const at = (v: number, k: number) => SOLID.mesh.positions[3 * v + k];
  const whole: LocalFit = {
    x0: X0,
    y0: Y0,
    x: Float64Array.from({ length: n }, (_, v) => Math.round(at(v, 0) / UNIT)),
    y: Float64Array.from({ length: n }, (_, v) => Math.round(-at(v, 1) / UNIT)),
    zDm: Float64Array.from({ length: n }, (_, v) => at(v, 2) * 10),
    indices: SOLID.mesh.indices,
    surfaces: modelFit(SOLID.mesh, new Float64Array(2 * n).fill(37)).surfaces
  };
  const sound = snapModel(whole);
  const built = (piece: SolidMesh): ModelledBuilding => ({
    pieces: new Map([['0001', piece]]),
    leftOut: [],
    pastFootprintM: 0,
    overlaps: []
  });
  const faultsOf = (piece: SolidMesh, lots = ['0001']) =>
    pieceFaults(lots, [SOLID], SOLID.mesh, { built: built(piece), cuts: [whole], whole }).map(
      (f) => f.line
    );
  const corner = (t: number, k: number) => sound.indices[3 * t + k];
  const triangles = Array.from({ length: sound.indices.length / 3 }, (_, t) => t);
  const roof = triangles.find((t) => sound.normals[3 * corner(t, 0) + 2] > 95)!;

  it('are none on the block', () => {
    expect(faultsOf(sound)).toEqual([]);
  });

  it("names lots that are not the file's", () => {
    expect(faultsOf(sound, ['0001', '0002'])).toEqual([
      'the building is on lots 0001, the file says 0001, 0002'
    ]);
  });

  it.each<[string, () => SolidMesh, RegExp]>([
    [
      'open',
      () => ({ ...sound, indices: sound.indices.slice(3) }),
      /^the piece on lot 0001 has 3 open edges$/
    ],
    [
      'inside out',
      () => ({ ...sound, indices: sound.indices.toReversed() }),
      /^the piece on lot 0001 is inside out$/
    ],
    [
      'with a triangle of no area',
      () => ({
        ...sound,
        indices: Uint32Array.from([...sound.indices, corner(0, 0), corner(0, 1), corner(0, 1)])
      }),
      /^the piece on lot 0001 has 1 triangles with no area$/
    ],
    [
      'with a roof lit as a wall',
      () => {
        const gradient = sound.gradient.slice();
        for (const k of [0, 1, 2]) gradient[corner(roof, k)] = 0;
        return { ...sound, gradient };
      },
      /^the piece on lot 0001 has [12] level triangles lit as walls$/
    ],
    [
      'folded over',
      () => {
        // the roof's first triangle wound the other way
        const indices = sound.indices.slice();
        indices.set([corner(roof, 1), corner(roof, 0)], 3 * roof);
        return { ...sound, indices };
      },
      /^a triangle 7\.\d\d m wide folded over at x .* z 30\.00 \(block\)$/
    ],
    [
      'folded over in all',
      () => {
        const indices = sound.indices.slice();
        indices.set([corner(roof, 1), corner(roof, 0)], 3 * roof);
        return { ...sound, indices };
      },
      /^3\.58% of the surface folded over, 0\.1% at most$/
    ]
  ])('names a piece %s', (_, spoiled, line) => {
    expect(faultsOf(spoiled())).toContainEqual(expect.stringMatching(line));
  });
});
