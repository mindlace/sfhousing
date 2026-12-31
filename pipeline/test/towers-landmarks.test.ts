// The landmarks' shape files. Sutro Tower's is held to the shape the owner accepted, with the six
// arms past the top belt that the owner asked for since: the numbers and the hash are the file's own.
// Salesforce Tower
// and the Transamerica Pyramid are open to be modelled again, and are held only to where they stand.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { concatSolids } from '../lib/towers/join';
import { readShapeFiles, TOWERS_DIR, type ShapeFile } from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { openEdges, trianglesOf, volume } from '../lib/towers/surface';

const files = readShapeFiles(TOWERS_DIR);
const BUILDINGS: Record<string, string> = {
  'Sutro Tower': 'c5cbfced-fe3d-43ce-9d7a-63302127f0f9',
  'Salesforce Tower': '626a57f8-ccf3-497d-a764-266e91e9253d',
  'Transamerica Pyramid': 'f2170db5-bfaf-4473-8ff6-b7e858d2a1b5'
};
const fileOf = (name: string): ShapeFile => {
  const file = files.get(BUILDINGS[name]);
  if (!file) throw new Error(`no shape file for ${name}`);
  return file;
};

/** The least x, y and z, then the greatest, to the centimetre. */
function bounds({ positions }: LocalMesh): number[] {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => {
    out[i % 3] = Math.min(out[i % 3], v);
    out[3 + (i % 3)] = Math.max(out[3 + (i % 3)], v);
  });
  return out.map((v) => Math.round(v * 100) / 100 + 0);
}

/** sha256 of the mesh's corners to the millimetre, each once, sorted: moving one changes it. */
function cornersHash({ positions }: LocalMesh): string {
  const corners = Array.from({ length: positions.length / 3 }, (_, v) =>
    [...positions.subarray(3 * v, 3 * v + 3)].map((m) => Math.round(m * 1000) + 0).join()
  );
  return createHash('sha256')
    .update([...new Set(corners)].sort().join('\n'))
    .digest('hex');
}

describe('Sutro Tower', () => {
  const file = fileOf('Sutro Tower');

  it('is closed and the shape it was accepted at', () => {
    const mesh = concatSolids(solidMeshes(file.shape).map((s) => s.mesh));
    expect(openEdges(mesh)).toBe(0);
    expect(mesh.indices.length / 3).toBe(1482);
    expect(cornersHash(mesh)).toBe(
      'e3becc1d5ce3d723b6c59d9db2e69b793fed2c9659c7b0be1a647e24aa1cc41f'
    );
    expect(volume(mesh)).toBeCloseTo(23_220.3, 0);
    expect(bounds(mesh)).toEqual([-31.27, -44.6, 0, 62.5, 32.1, 297.8]);
  });

  it('stands on its lot where the LiDAR has it, drawn as it is', () => {
    expect(file).toMatchObject({
      lots: ['2724003'],
      frame: { crs: 'EPSG:7131', origin: [47750.75, 24581.105], angle: 0 },
      review: { verdict: 'draw', by: 'owner', date: '2026-12-22' },
      join: false
    });
  });

  it('has 107 solids, no two the same', () => {
    const meshes = solidMeshes(file.shape).map(({ mesh }) =>
      trianglesOf(mesh).map(String).sort().join(' ')
    );
    expect(meshes).toHaveLength(107);
    expect(new Set(meshes).size).toBe(107);
  });

  it('has two arms past each leg at the top, all six alike', () => {
    const ends = solidMeshes(file.shape)
      .filter(({ name }) => /^belt 5 .*, arm past the leg .*, end$/.test(name ?? ''))
      .map(({ mesh }) => {
        const [x0, y0, , x1, y1] = bounds(mesh);
        return Math.hypot((x0 + x1) / 2, (y0 + y1) / 2);
      });
    expect(ends).toHaveLength(6);
    expect(Math.max(...ends) - Math.min(...ends)).toBeLessThan(0.1);
    expect(Math.min(...ends)).toBeGreaterThan(27);
  });

  it("replaces its lot's low buildings, but not the one it has no shed for", () => {
    expect(file.replaces?.map(({ bid, alsoOn }) => [bid.slice(0, 8), alsoOn])).toEqual(
      [
        '85d92a75',
        'cf0b504e',
        '8ba71ba5',
        'c7c555c4',
        'a6df74b4',
        'f46dd505',
        'f13e7d30',
        '36325a43'
      ].map((bid) => [bid, undefined])
    );
  });
});

/** Metres an open landmark's axis and its top may move. */
const STANDS_WITHIN_M = 0.5;

/** The middle of what stands in the top twentieth, in EPSG:7131, and the top; metres. */
function topOf({ shape, frame }: ShapeFile): { place: [number, number]; heightM: number } {
  const { positions } = concatSolids(solidMeshes(shape).map((s) => s.mesh));
  const corners = Array.from({ length: positions.length / 3 }, (_, v) =>
    positions.subarray(3 * v, 3 * v + 3)
  );
  const heightM = corners.reduce((most, [, , z]) => Math.max(most, z), 0);
  const high = corners.filter(([, , z]) => z >= 0.95 * heightM);
  const [x, y] = [0, 1].map((k) => {
    const along = high.map((corner) => corner[k]);
    return (Math.min(...along) + Math.max(...along)) / 2;
  });
  const turn = (frame.angle * Math.PI) / 180;
  const [east, north] = frame.origin;
  return {
    place: [
      east + x * Math.cos(turn) - y * Math.sin(turn),
      north + x * Math.sin(turn) + y * Math.cos(turn)
    ],
    heightM
  };
}

// the owner wants more of their surface than the accepted shapes had, so only their place is held
it.each([
  { name: 'Salesforce Tower', place: [52675.968, 28415.904], heightM: 326.1 },
  { name: 'Transamerica Pyramid', place: [52159.331, 29013.947], heightM: 260.4 }
])('$name stands where the LiDAR has it, as tall as it was', ({ name, place, heightM }) => {
  const top = topOf(fileOf(name));
  const moved = Math.hypot(top.place[0] - place[0], top.place[1] - place[1]);
  expect(moved).toBeLessThanOrEqual(STANDS_WITHIN_M);
  expect(Math.abs(top.heightM - heightM)).toBeLessThanOrEqual(STANDS_WITHIN_M);
});
