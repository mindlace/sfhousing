// The three landmarks' shape files, held to the shapes the owner accepted. The numbers and hashes
// are the files' own. They were checked against the models in code before those went: every corner
// of a file is one of its model's, within 0.7 mm on Sutro Tower's beams and to the millimetre on
// everything else. The models had more corners, which change no surface: one in the middle of each
// flat end, and on Sutro Tower's legs a ring over the foot, which the pipeline now makes.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { concatSolids } from '../lib/towers/join';
import { readShapeFiles, TOWERS_DIR, type ShapeFile } from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { openEdges, trianglesOf, volume } from './tower-meshes';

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

const ACCEPTED = [
  {
    name: 'Sutro Tower',
    lot: '2724003',
    triangles: 1206,
    corners: 'a7c7c499d5073cd3c85c9bf469669e7b31ca3ce922cef0ad1c7cf25f37b082ef',
    volumeM3: 22_882.4,
    least: [-28.13, -44.6, 0],
    greatest: [62.5, 32.1, 297.8],
    origin: [47750.75, 24581.105],
    angle: 0
  },
  {
    name: 'Salesforce Tower',
    lot: '3720009',
    triangles: 1436,
    corners: '4a46c2722c9009ac41d1e2d245378746a0dd8f6c6e5bacd9a884cf4e0ef3de35',
    volumeM3: 720_400.5,
    least: [-31.6, -31.6, 0],
    greatest: [31.6, 31.6, 326.1],
    origin: [52675.968, 28415.904],
    angle: 0
  },
  {
    name: 'Transamerica Pyramid',
    lot: '0207032',
    triangles: 944,
    corners: 'de348566bddc4c20682b772b1088877c018f5e482d70170bd6f761f8cb41d67e',
    volumeM3: 228_126.8,
    least: [-27.54, -27.54, 0],
    greatest: [37.3, 27.54, 260.4],
    origin: [52159.331, 29013.947],
    angle: 9.1
  }
];

describe.each(ACCEPTED)('$name', (accepted) => {
  const { name, lot, triangles, corners, volumeM3, least, greatest, ...at } = accepted;
  it('is closed and the shape it was accepted at', () => {
    const mesh = concatSolids(solidMeshes(fileOf(name).plain).map((s) => s.mesh));
    expect(openEdges(mesh)).toBe(0);
    expect(mesh.indices.length / 3).toBe(triangles);
    expect(cornersHash(mesh)).toBe(corners);
    expect(volume(mesh)).toBeCloseTo(volumeM3, 0);
    expect(bounds(mesh)).toEqual([...least, ...greatest]);
  });

  it('stands on its lot where the LiDAR has it', () => {
    const { lots, frame } = fileOf(name);
    expect(lots).toEqual([lot]);
    expect(frame).toEqual({ crs: 'EPSG:7131', ...at });
  });

  it('is an accepted landmark, drawn as it is and the same near and far', () => {
    const { accepted, join, detailed } = fileOf(name);
    expect({ accepted, join, detailed }).toEqual({
      accepted: 'owner, 2026-12-22',
      join: false,
      detailed: null
    });
  });
});

it.each([
  ['Sutro Tower', 84],
  ['Salesforce Tower', 1],
  ['Transamerica Pyramid', 76]
])('%s has %i solids, no two the same', (name, count) => {
  const meshes = solidMeshes(fileOf(name).plain).map(({ mesh }) =>
    trianglesOf(mesh).map(String).sort().join(' ')
  );
  expect(meshes).toHaveLength(count);
  expect(new Set(meshes).size).toBe(count);
});

describe('what the landmarks replace', () => {
  const replaced = (name: string) =>
    (fileOf(name).replaces ?? []).map(({ bid, alsoOn }) => [bid.slice(0, 8), alsoOn]);

  it("Sutro Tower: its lot's low buildings, but not the one it has no shed for", () => {
    expect(replaced('Sutro Tower')).toEqual(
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

  it('Salesforce Tower: nothing, so the transit centre stays', () => {
    expect(fileOf('Salesforce Tower').replaces).toBeUndefined();
  });

  it('Transamerica Pyramid: the low wing', () => {
    expect(replaced('Transamerica Pyramid')).toEqual([['a2b3c8ac', undefined]]);
  });
});

it("Salesforce Tower's wall is one curved surface, its roof flat", () => {
  const [{ mesh }] = solidMeshes(fileOf('Salesforce Tower').plain);
  const isLevel = trianglesOf(mesh).map(([a, b, c]) => a[2] === b[2] && b[2] === c[2]);
  expect([...mesh.groups]).toEqual(isLevel.map((level) => (level ? 0 : 1)));
});
