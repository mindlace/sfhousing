import { describe, expect, it } from 'vitest';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { assemblePiecesCounting } from '../lib/solids/assemble';
import type { FrontsUnion } from '../lib/solids/cut';
import { fitRowFromBlobs, localFit, snapFit } from '../lib/solids/fitted';
import { gable } from './fit-faces';
import {
  fitRowOf,
  foldedNeedle,
  frontRow,
  gradientAt,
  halfGable,
  lotOver,
  roofNormalsZ,
  slivered,
  squareRows
} from './fit-rows';

const ROWS = squareRows('b1', 10, 8);

/**
 * For each triangle with a plan extent across it: cross(b − a, c − a) in the tile frame, and the
 * direction from the mesh's plan centre to the triangle's.
 */
function wallFacing(m: SolidMesh): { crossXY: number[]; outward: number[]; stored: number[] }[] {
  let [cx, cy] = [0, 0];
  for (let v = 0; v < m.x.length; v++) [cx, cy] = [cx + m.x[v], cy + m.y[v]];
  [cx, cy] = [cx / m.x.length, cy / m.x.length];
  const out = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    const u = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
    const w = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (cross[2] !== 0) continue;
    out.push({
      crossXY: [cross[0], cross[1]],
      outward: [(m.x[a] + m.x[b] + m.x[c]) / 3 - cx, (m.y[a] + m.y[b] + m.y[c]) / 3 - cy],
      stored: [m.normals[3 * a], m.normals[3 * a + 1]]
    });
  }
  return out;
}

describe('fitRowFromBlobs', () => {
  it("copies each blob out of the reader's shared bytes", () => {
    const row = fitRowOf('b1', gable());
    // as the reader hands blobs over: Buffers viewing one larger chunk, at odd offsets
    const chunk = Buffer.alloc(4096);
    let at = 1;
    const view = (a: ArrayBufferView): Buffer => {
      const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      chunk.set(bytes, at);
      const out = chunk.subarray(at, at + bytes.byteLength);
      at += bytes.byteLength + 3;
      return out;
    };
    const decoded = fitRowFromBlobs('b1', {
      lngLat: view(row.lngLat),
      zM: view(row.zM),
      indices: view(row.indices),
      surfaces: view(row.surfaces)
    });
    expect(decoded).toEqual(row);
  });
});

describe('fitted pieces', () => {
  it('snaps a fitted gable to a closed piece wound outward', () => {
    const m = snapFit(localFit(fitRowOf('b1', gable())));
    expect(solidEdgeUse(m).open).toBe(0);
    expect(roofNormalsZ(m).every((z) => z > 0)).toBe(true);
  });

  it('keeps a sliver rounding leaves on one line, so the piece stays closed', () => {
    const m = snapFit(slivered());
    expect(solidEdgeUse(m).open).toBe(0);
    expect(m.indices.length / 3).toBe(14);
    // the sliver: its rounded corners on one line, its normal from its unrounded corners, up
    const flat = [];
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
      const u = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
      const w = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
      const cross = [
        u[1] * w[2] - u[2] * w[1],
        u[2] * w[0] - u[0] * w[2],
        u[0] * w[1] - u[1] * w[0]
      ];
      if (cross.every((x) => x === 0)) flat.push([...m.normals.slice(3 * a, 3 * a + 3)]);
    }
    expect(flat).toEqual([[0, 0, 127]]);
    expect(roofNormalsZ(m).every((z) => z > 0)).toBe(true);
  });

  it('lights a needle the snap folds over as its unrounded face', () => {
    const m = snapFit(foldedNeedle());
    // the needle: the top triangle over x 0, 10, 20 at 6 m, its rounded corners facing down
    const needle = [];
    for (let t = 0; t < m.indices.length; t += 3) {
      const ids = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
      if (ids.some((v) => m.zDm[v] !== 60) || new Set(ids.map((v) => m.x[v])).size !== 3) continue;
      if (Math.max(...ids.map((v) => m.y[v])) - Math.min(...ids.map((v) => m.y[v])) !== 1) continue;
      needle.push({ normal: [...m.normals.slice(3 * ids[0], 3 * ids[0] + 3)] });
    }
    expect(needle).toHaveLength(1);
    // up, as the roof it belongs to: the unrounded normal, nearly (0, 0, 1)
    expect(needle[0].normal[2]).toBeGreaterThan(120);
    expect(solidEdgeUse(m).open).toBe(0);
  });

  it('winds every wall of a snapped gable outward, its stored normal with it', () => {
    const walls = wallFacing(snapFit(localFit(fitRowOf('b1', gable()))));
    const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1];
    expect(walls.length).toBe(10);
    expect(walls.every((w) => dot(w.crossXY, w.outward) > 0)).toBe(true);
    expect(walls.every((w) => dot(w.stored, w.outward) > 0)).toBe(true);
  });

  it('grades a gable end wall up to its peak and leaves roofs at 255', () => {
    const m = snapFit(localFit(fitRowOf('b1', gable())));
    expect(gradientAt(m, 0, 4, 90, true)).toBe(62); // wallGradient(9, 0, 9)
    expect(gradientAt(m, 0, 0, 60, true)).toBe(42); // wallGradient(6, 0, 9)
    expect(gradientAt(m, 5, 4, 90, false)).toBe(255);
  });

  it('draws the plain fit when its front strips cannot be joined', () => {
    const rows = [...ROWS, frontRow(ROWS[0])];
    const fits = new Map([['b1', fitRowOf('b1', gable())]]);
    const seen: number[] = [];
    const failing: FrontsUnion = (_, fronts) => {
      seen.push(fronts.length);
      return null;
    };
    const plain = assemblePiecesCounting(rows, lotOver(ROWS), undefined, 2, fits).pieces;
    const failed = assemblePiecesCounting(
      rows,
      lotOver(ROWS),
      undefined,
      2,
      fits,
      undefined,
      failing
    ).pieces;
    expect(seen).toEqual([1]);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ method: 'fitted', fitFallback: null });
    expect(failed[0].mesh).toEqual(plain[0].mesh);
  });

  it('draws a fitted building with one render piece from its fit', () => {
    const { pieces, counts } = assemblePiecesCounting(
      ROWS,
      lotOver(ROWS),
      undefined,
      2,
      new Map([['b1', fitRowOf('b1', gable())]])
    );
    expect(pieces[0]).toMatchObject({ method: 'fitted', fallback: null, fitFallback: null });
    expect([counts.fittedPieces, counts.fittedBuildings, counts.fitFellBack]).toEqual([1, 1, 0]);
  });

  it('falls back to stage 1 for that lot when the fitted piece fails coverage', () => {
    const stage1 = assemblePiecesCounting(ROWS, lotOver(ROWS), undefined, 2).pieces[0].mesh;
    const { pieces, counts } = assemblePiecesCounting(
      ROWS,
      lotOver(ROWS),
      undefined,
      2,
      new Map([['b1', fitRowOf('b1', halfGable())]])
    );
    expect(pieces[0]).toMatchObject({ method: 'fitted', fitFallback: 'coverage' });
    expect(pieces[0].mesh).toEqual(stage1);
    expect([counts.fittedPieces, counts.fitFellBack, counts.fitFallbacks.coverage]).toEqual([
      0, 1, 1
    ]);
  });

  it("keeps the piece boxes and stage 1's triangle count", () => {
    const plain = assemblePiecesCounting(ROWS, lotOver(ROWS), undefined, 2).pieces[0];
    const fitted = assemblePiecesCounting(
      ROWS,
      lotOver(ROWS),
      undefined,
      2,
      new Map([['b1', fitRowOf('b1', gable())]])
    ).pieces[0];
    expect(fitted.boxes).toEqual(plain.boxes);
    expect(fitted.stage1Triangles).toBe(plain.stage1Triangles);
  });

  it('leaves a building with two render pieces on stage 1 until the cut exists', () => {
    const two = [...squareRows('b2', 5, 8), ...squareRows('b2', 5, 8, [5, 0])];
    const { pieces } = assemblePiecesCounting(
      two,
      lotOver(two),
      undefined,
      2,
      new Map([['b2', fitRowOf('b2', gable())]])
    );
    expect(pieces.map((p) => p.method)).toEqual(['prisms', 'prisms']);
  });
});
