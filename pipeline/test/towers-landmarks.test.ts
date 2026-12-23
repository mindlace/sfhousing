// The three landmarks' shape files, held to the numbers the owner accepted them at.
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

const ACCEPTED = [
  {
    name: 'Sutro Tower',
    lot: '2724003',
    triangles: 1206,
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
    volumeM3: 228_126.8,
    least: [-27.54, -27.54, 0],
    greatest: [37.3, 27.54, 260.4],
    origin: [52159.331, 29013.947],
    angle: 9.1
  }
];

describe.each(ACCEPTED)('$name', ({ name, lot, triangles, volumeM3, least, greatest, ...at }) => {
  it('is closed and has the triangles, the volume and the extent it was accepted at', () => {
    const mesh = concatSolids(solidMeshes(fileOf(name).plain).map((s) => s.mesh));
    expect(openEdges(mesh)).toBe(0);
    expect(mesh.indices.length / 3).toBe(triangles);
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
