// The three landmarks' shape files against the models in code they were taken from.
import proj4 from 'proj4';
import { describe, expect, it } from 'vitest';
import { LANDMARKS } from '../../src/lib/map/landmarks/index';
import type { ModelMesh } from '../../src/lib/map/mesh/lot-control';
import { concatSolids } from '../lib/towers/join';
import { readShapeFiles, TOWERS_DIR, type ShapeFile } from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { distanceToSurface, openEdges, trianglesOf, volume } from './tower-meshes';

const EPSG_7131 =
  '+proj=tmerc +lat_0=37.75 +lon_0=-122.45 +k=1.000007 +x_0=48000 +y_0=24000 +ellps=GRS80 +units=m +no_defs';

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

const localMesh = (m: ModelMesh): LocalMesh => ({
  positions: Float64Array.from(m.positions),
  indices: Uint32Array.from(m.indices),
  groups: new Uint32Array(m.indices.length / 3)
});

/** The least and the greatest x, y and z. */
function bounds({ positions }: LocalMesh): number[] {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => {
    out[i % 3] = Math.min(out[i % 3], v);
    out[3 + (i % 3)] = Math.max(out[3 + (i % 3)], v);
  });
  return out;
}

/** The furthest any corner of one mesh stands from the surface of the other. */
function furthestCorner(from: LocalMesh, to: LocalMesh): number {
  const surface = trianglesOf(to);
  const corners = new Map(
    trianglesOf(from)
      .flat()
      .map((c) => [c.join(), c])
  );
  return Math.max(...[...corners.values()].map((c) => distanceToSurface(c, surface)));
}

describe.each(LANDMARKS.map((l) => [l.name, l] as const))('%s', (name, landmark) => {
  it('matches the coded model', () => {
    const own = concatSolids(solidMeshes(fileOf(name).plain).map((s) => s.mesh));
    const coded = localMesh(landmark.model());
    expect(openEdges(own)).toBe(0);
    expect(Math.abs(volume(own) / volume(coded) - 1)).toBeLessThan(0.001);
    const codedBounds = bounds(coded);
    const boundsDifferences = bounds(own).map((v, i) => Math.abs(v - codedBounds[i]));
    expect(Math.max(...boundsDifferences)).toBeLessThan(0.01);
    expect(furthestCorner(own, coded)).toBeLessThan(0.02);
    expect(furthestCorner(coded, own)).toBeLessThan(0.02);
    expect(own.indices.length).toBeLessThanOrEqual(coded.indices.length);
  });

  it('stands where the coded model does, turned as it is', () => {
    const { lots, frame } = fileOf(name);
    const { anchor, bearingDeg = 0 } = landmark.placement;
    const [x, y] = proj4('EPSG:4326', EPSG_7131, anchor);
    expect(Math.hypot(frame.origin[0] - x, frame.origin[1] - y)).toBeLessThan(0.1);
    // a bearing runs clockwise, a frame's angle anticlockwise
    expect(frame.angle).toBeCloseTo(-bearingDeg, 9);
    expect(lots).toEqual([landmark.parcelId]);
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
