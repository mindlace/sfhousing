// Test only: a ground grid as MapLibre terrain, its raster tiles made in the page.
import * as maplibregl from 'maplibre-gl';
import type { RasterDEMSourceSpecification } from 'maplibre-gl';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';

const TILE_PX = 256;

/** One terrarium tile of the grid, as a PNG. */
async function terrariumTile(g: GroundGrid, z: number, x: number, y: number): Promise<ArrayBuffer> {
  const canvas = new OffscreenCanvas(TILE_PX, TILE_PX);
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(TILE_PX, TILE_PX);
  const n = 2 ** z * TILE_PX;
  for (let j = 0; j < TILE_PX; j++) {
    const lat =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * TILE_PX + j + 0.5)) / n))) * 180) / Math.PI;
    for (let i = 0; i < TILE_PX; i++) {
      const lng = ((x * TILE_PX + i + 0.5) / n) * 360 - 180;
      const steps = Math.round((groundAt(g, lng, lat) + 32768) * 256);
      image.data.set([steps >> 16, (steps >> 8) & 255, steps & 255, 255], (j * TILE_PX + i) * 4);
    }
  }
  context.putImageData(image, 0, 0);
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

let sources = 0;

/** A terrain source over the grid, held at its edges past them, as the page's own is set. */
export function terrainSourceOf(g: GroundGrid): RasterDEMSourceSpecification {
  const protocol = `ground-grid-${sources++}`;
  maplibregl.addProtocol(protocol, async ({ url }) => {
    const [z, x, y] = url.split('://')[1].split('/').map(Number);
    return { data: await terrariumTile(g, z, x, y) };
  });
  return {
    type: 'raster-dem',
    tiles: [`${protocol}://{z}/{x}/{y}`],
    encoding: 'terrarium',
    tileSize: TILE_PX,
    minzoom: 10,
    maxzoom: 15
  };
}
