import { describe, expect, it } from 'vitest';
import { STRUCTURES } from '../../../pipeline/structures';
import { BridgeBuilder } from './bridges/parts';
import type { ModelMesh } from './mesh/lot-control';
import { refPlace } from './mesh/model-frame';
import { modelToRef, placeInstance } from './mesh/models';
import { MODEL_STRUCTURE_BIT } from './mesh/sim-buildings';
import { laidOut, STRUCTURE_MODELS } from './structures';

/** The Golden Gate's origin and bearing. */
const AT: [lng: number, lat: number] = [-122.4785486, 37.8197541];
const INSTANCE = placeInstance(AT, { bearingDeg: 264.7053 }, MODEL_STRUCTURE_BIT, {
  baseM: 0,
  footM: 0
});
const lay = (mesh: ModelMesh) => laidOut(mesh, AT, INSTANCE);

const PATH = [
  [-1200, 0, 0],
  [-1190, 0, 0]
] as const;

describe('laying a model out', () => {
  it("moves a part's axis with it", () => {
    const b = new BridgeBuilder();
    b.part('cable', 'cable').tube(PATH, 0.462);
    const mesh = b.finish();
    const laid = lay(mesh);
    const { axis } = laid.thin!;
    // each end of the axis as a vertex of its own, before and after
    const ends = Float32Array.from(PATH.flat());
    const laidEnds = lay({ positions: ends, normals: ends, indices: new Uint16Array() }).positions;
    expect(Math.abs(laidEnds[0] - ends[0])).toBeGreaterThan(0.1);
    for (let i = 0; i < mesh.positions.length / 3; i++) {
      const end = mesh.positions[3 * i] < -1195 ? 0 : 3;
      for (const k of [0, 1, 2]) {
        const at = laid.positions[3 * i + k] - axis[4 * i + k];
        expect(Math.abs(at - laidEnds[end + k])).toBeLessThan(0.001);
      }
      expect(axis[4 * i + 3]).toBe(mesh.thin.axis[4 * i + 3]);
    }
    expect(laid.thin!.leastPx).toEqual(mesh.thin.leastPx);
    expect(laid.thin!.faintFrom).toBe(mesh.thin.faintFrom);
  });

  it('moves each vertex the same with thin parts as without', () => {
    const b = new BridgeBuilder();
    b.part('deck', 'solid').box([-1250, -1200], [-14, 14], [60, 70]);
    b.part('rope', 'rope').bar(
      [
        [900, -13.7, 70],
        [900, -13.7, 160]
      ],
      0.068,
      0.068
    );
    const { thin, ...plain } = b.finish();
    const laid = lay({ ...plain, thin });
    expect(laid.positions).toEqual(lay(plain).positions);
    // the solid part has no offsets to move
    const solid = laid.thin!.axis.subarray(0, 4 * 24);
    expect(solid.every((v) => v === 0)).toBe(true);
  });

  it('a mesh with no thin parts comes back with none', () => {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const laid = lay({ positions, normals: positions, indices: Uint16Array.from([0, 1, 2]) });
    expect(laid.thin).toBeUndefined();
  });
});

describe('the table of models', () => {
  it('every model is of a structure the pipeline knows', () => {
    const known = STRUCTURES.map((s) => s.id);
    expect(STRUCTURE_MODELS.map((m) => m.structure)).toEqual(['golden-gate-bridge']);
    for (const m of STRUCTURE_MODELS) expect(known).toContain(m.structure);
  });

  it("the Golden Gate's row loads its model", async () => {
    const mesh = await STRUCTURE_MODELS[0].load();
    expect(mesh.thin).toBeDefined();
    expect(mesh.indices.length).toBeGreaterThan(0);
    expect(mesh.indices.length / 3).toBeLessThan(40_000);
  });

  // worked out with PROJ from the frame of golden-gate.md; the last two catch a mirrored placing
  it.each([
    ['south tower', [-640.21, 0], [-122.4778777, 37.8140107]],
    ['north tower', [640.21, 0], [-122.4792196, 37.8254975]],
    ['west cable at mid-span', [0, 13.71], [-122.4787036, 37.8197427]],
    ["the south viaduct's curve", [-1262, -33.1], [-122.4768519, 37.80846]]
  ] as const)("the Golden Gate's %s is where it stands", (_, [u, v], [lng, lat]) => {
    const row = STRUCTURE_MODELS[0];
    const stand = { baseM: row.baseM, footM: row.baseM };
    const instance = placeInstance(row.at, row, MODEL_STRUCTURE_BIT, stand);
    // it stands at its own heights, over NAVD88 0
    expect(instance.baseM).toBe(0);
    expect(instance.zScale).toBe(1);
    const point = Float32Array.from([u, v, 0]);
    const mesh = { positions: point, normals: point, indices: new Uint16Array() };
    const [x, y] = laidOut(mesh, row.at, instance).positions;
    const got = modelToRef(instance, [x, y]);
    const want = refPlace(lng, lat);
    const offM = Math.hypot(got[0] - want[0], got[1] - want[1]) / instance.xyScale;
    expect(offM).toBeLessThan(0.05);
  });
});
