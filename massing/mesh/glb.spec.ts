import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readGlb } from '../../src/lib/map/mesh/glb';
import type { Lot } from '../population/types';
import { writeGlb } from './glb';
import { meshOfPrisms } from './make';
import { writeModels } from './models';
import type { ModelMesh } from './types';

const box = (): ModelMesh =>
  meshOfPrisms([
    {
      rings: [
        [
          [0, 0],
          [6, 0],
          [6, 4],
          [0, 4]
        ]
      ],
      bottomM: 0,
      topM: 9.3,
      partIndex: 0
    }
  ]);

const arrayBufferOf = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

describe('writeGlb', () => {
  it('writes a file readGlb gives back, positions within 1e-5 and indices equal', () => {
    const mesh = box();
    const back = readGlb(arrayBufferOf(writeGlb(mesh)));
    expect(back.positions.length).toBe(mesh.positions.length);
    for (let k = 0; k < mesh.positions.length; k++)
      expect(Math.abs(back.positions[k] - mesh.positions[k])).toBeLessThan(1e-5);
    for (let k = 0; k < mesh.normals.length; k++)
      expect(Math.abs(back.normals[k] - mesh.normals[k])).toBeLessThan(1e-5);
    expect(Array.from(back.indices)).toEqual(Array.from(mesh.indices));
  });

  it('keeps 32-bit indices and an index count that is not a multiple of four bytes', () => {
    const mesh: ModelMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2])
    };
    const bytes = writeGlb(mesh);
    expect(bytes.byteLength % 4).toBe(0);
    const back = readGlb(arrayBufferOf(bytes));
    expect(Array.from(back.indices)).toEqual([0, 1, 2]);
    const short: ModelMesh = { ...mesh, indices: new Uint16Array([0, 1, 2]) };
    const shortBytes = writeGlb(short);
    expect(shortBytes.byteLength % 4).toBe(0);
    expect(Array.from(readGlb(arrayBufferOf(shortBytes)).indices)).toEqual([0, 1, 2]);
  });
});

describe('writeModels', () => {
  it('writes one file a lot, models.json, a camera line and a paste line a lot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-models-'));
    try {
      const lot = { id: '0123001', labelLngLat: [-122.41, 37.77] } as unknown as Lot;
      const other = { id: '0123002', labelLngLat: [-122.42, 37.78] } as unknown as Lot;
      const mesh = box();
      const { entries, paste } = writeModels(dir, '/massing-models/copy', [
        { lot, mesh },
        { lot: other, mesh }
      ]);
      expect(entries.map((e) => e.lotId)).toEqual(['0123001', '0123002']);
      expect(entries[0]).toEqual({
        lotId: '0123001',
        file: resolve(dir, '0123001.glb'),
        anchor: [-122.41, 37.77],
        triangles: mesh.indices.length / 3
      });
      const back = readGlb(arrayBufferOf(new Uint8Array(readFileSync(entries[0].file))));
      expect(Array.from(back.indices)).toEqual(Array.from(mesh.indices));
      expect(JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8'))).toEqual(entries);
      expect(paste[0]).toBe(
        '__sfhMap.map.jumpTo({ center: [-122.41, 37.77], zoom: 18, pitch: 60 })'
      );
      expect(paste[1]).toBe(
        "__sfhMap.models.assign('0123001', '/massing-models/copy/0123001.glb', " +
          '{ anchor: [-122.41, 37.77], bearingDeg: 0, scale: 1 })'
      );
      expect(paste.length).toBe(3);
      expect(paste.join('\n')).not.toContain('/@fs');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
