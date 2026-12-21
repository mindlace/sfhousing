import { describe, expect, it } from 'vitest';
import {
  acceptFit,
  fillFit,
  fitStructure,
  mergeCoplanar,
  triangulateFaces,
  type DecodedFit
} from '../lib/roofs/fit-solid';
import { REPAIR_WALL_NORMAL_Z, openLoops } from '../lib/solids/repair';
import { WALL_NORMAL_Z } from '../../src/lib/data/mesh-tile';
import {
  ctx,
  err,
  flatBox,
  gable,
  gableWithGap,
  gableWithSplitWall,
  lShapeWithDormer,
  manyPlanes,
  moved,
  signedVolume
} from './fit-faces';

const closed = (f: DecodedFit) => openLoops(fitStructure(triangulateFaces(f.faces)));

describe('fit meshes', () => {
  it('triangulates a closed gable into a closed mesh wound outward', () => {
    expect(closed(gable())).toEqual([]);
    expect(signedVolume(triangulateFaces(gable().faces))).toBeCloseTo(600, 3);
  });

  it('merges a wall split in two by a roof line into one face', () => {
    expect(mergeCoplanar(gableWithSplitWall().faces, 1, 0.02)).toHaveLength(gable().faces.length);
  });

  it('keeps a corner another face has on the merged edge, so no T-junction opens', () => {
    const merged = mergeCoplanar(lShapeWithDormer().faces, 1, 0.02);
    expect(merged).toHaveLength(lShapeWithDormer().faces.length - 1);
    expect(openLoops(fitStructure(triangulateFaces(merged)))).toEqual([]);
  });

  it('surfaces a filled patch by its normal', () => {
    const { mesh, filled } = fillFit(triangulateFaces(gableWithGap(0.5).faces), {
      maxEdges: 8,
      maxAreaM2: 1
    });
    expect(filled).toBe(1);
    expect(mesh.surfaces[mesh.surfaces.length - 1]).toBe(1);
  });

  it('classes walls by the tile shader threshold', () => {
    expect(REPAIR_WALL_NORMAL_Z).toBe(WALL_NORMAL_Z);
  });
});

describe('the fit ladder', () => {
  it('fills a small roof hole and keeps the fit at rung filled', () => {
    expect(acceptFit({ detailed: gableWithGap(0.5), simpler: null }, ctx())).toMatchObject({
      status: 'fitted',
      rung: 'filled'
    });
  });

  it('refuses a hole over the fill limit as not closed', () => {
    expect(acceptFit({ detailed: gableWithGap(2), simpler: null }, ctx())).toMatchObject({
      status: 'fallback',
      reason: 'not_closed'
    });
  });

  it('asks for fewer planes before trying LoD 1.3', () => {
    expect(acceptFit({ detailed: manyPlanes(2000), simpler: flatBox(10, 8, 7.5) }, ctx())).toEqual({
      status: 'fallback',
      reason: 'triangles',
      needsFewerPlanes: true
    });
  });

  it('takes the fewer-planes fit when it is within the budget', () => {
    expect(
      acceptFit(
        { detailed: manyPlanes(2000), fewerPlanes: gable(), simpler: flatBox(10, 8, 7.5) },
        ctx()
      )
    ).toMatchObject({ status: 'fitted', rung: 'fewer_planes' });
  });

  it('falls to LoD 1.3 when the fewer-planes fit is still over', () => {
    expect(
      acceptFit(
        {
          detailed: manyPlanes(2000),
          fewerPlanes: manyPlanes(1500),
          simpler: flatBox(10, 8, 7.5)
        },
        ctx()
      )
    ).toMatchObject({ status: 'fitted', rung: 'simpler' });
  });

  it('gives triangles with no fewer-planes request once both passes failed', () => {
    expect(
      acceptFit({ detailed: manyPlanes(2000), fewerPlanes: null, simpler: null }, ctx())
    ).toEqual({ status: 'fallback', reason: 'triangles', needsFewerPlanes: false });
  });

  it('refuses a fit worse than the boxes, and one over the error limit', () => {
    expect(
      acceptFit(
        { detailed: gable(), simpler: null },
        ctx({ roofError: () => err(0.95), boxesError: err(0.8) })
      )
    ).toMatchObject({ reason: 'worse_than_boxes' });
    expect(
      acceptFit(
        { detailed: gable(), simpler: null },
        ctx({ roofError: () => err(1.2, 0.8), boxesError: err(1.5) })
      )
    ).toMatchObject({ reason: 'roof_error' });
  });

  it('accepts a fit over the error limit when 90% of its cells are within 1 m and the boxes are as bad', () => {
    const fit = { detailed: gable(), simpler: null };
    expect(
      acceptFit(fit, ctx({ roofError: () => err(1.4, 0.95), boxesError: err(1.4) }))
    ).toMatchObject({
      status: 'fitted',
      accepted: 'within_1m'
    });
    expect(acceptFit(fit, ctx({ roofError: () => err(0.3), boxesError: err(0.9) }))).toMatchObject({
      status: 'fitted',
      accepted: 'rmse'
    });
  });

  it('refuses that fit as worse_than_boxes when the boxes are clearly better', () => {
    expect(
      acceptFit(
        { detailed: gable(), simpler: null },
        ctx({ roofError: () => err(1.4, 0.95), boxesError: err(0.6) })
      )
    ).toMatchObject({ status: 'fallback', reason: 'worse_than_boxes' });
  });

  it('refuses a fit over the error limit with 80% of its cells within 1 m as roof_error', () => {
    expect(
      acceptFit(
        { detailed: gable(), simpler: null },
        ctx({ roofError: () => err(1.4, 0.8), boxesError: err(1.6) })
      )
    ).toMatchObject({ status: 'fallback', reason: 'roof_error' });
  });

  it('refuses other roofer modes, a solid outside the footprint, and heights outside 2.5 to 340 m', () => {
    const r = (f: DecodedFit) => acceptFit({ detailed: f, simpler: null }, ctx());
    expect(r({ ...gable(), mode: 'lod11_fallback' })).toMatchObject({ reason: 'lod11' });
    expect(r({ ...gable(), mode: 'skip' })).toMatchObject({ reason: 'skip' });
    expect(r(moved(gable(), 1, 0))).toMatchObject({ reason: 'outside_footprint' });
    expect(r(gable({ ridgeM: 400 }))).toMatchObject({ reason: 'height' });
    expect(r(gable({ eaveM: 1, ridgeM: 2 }))).toMatchObject({ reason: 'height' });
  });

  it("refuses a fit whose highest roof point stands more than 5 m over its boxes' highest top", () => {
    const r = (f: DecodedFit) =>
      acceptFit({ detailed: f, simpler: null }, ctx({ boxesTopM: 5, aboveBoxesMaxM: 5 }));
    expect(r(flatBox(10, 8, 11))).toMatchObject({ status: 'fallback', reason: 'height' });
    expect(r(flatBox(10, 8, 9))).toMatchObject({ status: 'fitted' });
  });

  it('gives no_output for a building roofer did not write or wrote with no solid', () => {
    expect(acceptFit({ detailed: null, simpler: null }, ctx())).toMatchObject({
      reason: 'no_output'
    });
    expect(acceptFit({ detailed: { ...gable(), faces: [] }, simpler: null }, ctx())).toMatchObject({
      reason: 'no_output'
    });
  });
});
