// Client test harness: a MapLibre map (256×256 unless told) over a background in the theme's land
// colour, with the mesh layer on the fixture's buildings.pmtiles (the real module worker) and, if asked, the
// reference fill-extrusion layer on the same archive through the pmtiles protocol.
import * as maplibregl from 'maplibre-gl';
import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MapLibreMap,
  StyleSpecification
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import type { GroundGrid } from '$lib/data/ground-codec';
import { TOKENS } from '../../palette';
import type { CameraFrame, Theme } from '../../types';
import { MeshLotsLayer, type MeshGroundOptions, type MeshLayerOptions } from '../layer';
import { createLotRuntime, type LotRuntime } from '../lot-control';
import { MAPLIBRE_EXTENT } from '../types';
import { REFERENCE_SOURCE, referenceFillExtrusion } from './reference-fill-extrusion';
import { terrainSourceOf } from './terrain-tiles';

export const FIXTURE_BUILDINGS = '/e2e/fixtures/data/fixture-0/buildings.pmtiles';
export const FIXTURE_MESH_TILES = '/e2e/fixtures/data/fixture-0/mesh-tiles.pmtiles';
export const MAP_PX = 256;

export interface MeshMap {
  map: MapLibreMap;
  layer: MeshLotsLayer | null;
  runtime: LotRuntime;
  /** Map idle, no mesh tile pending, two more frames. */
  settle(): Promise<void>;
  /** RGB at the canvas point of a lng/lat `zM` metres above the ground. */
  pixelAt(lngLat: [number, number], zM?: number): [number, number, number];
  /** CSS px on the canvas (top-left origin) of a lng/lat `zM` metres above the ground. */
  screen(lngLat: [number, number], zM?: number): [number, number];
  /** Forces a repaint and waits for it to be drawn. */
  frame(): Promise<void>;
  /** Clip w of a lng/lat at zM metres. */
  clipW(lngLat: [number, number], zM?: number): number;
  /** A lng/lat at zM metres as clip w over the camera-to-centre distance (the fog's unit). */
  centreMultiple(lngLat: [number, number], zM?: number): number;
  /** The whole canvas, RGBA, bottom row first. */
  pixels(): Uint8Array;
  destroy(): void;
}

let protocol: Protocol | null = null;

/** Records the last frame's projection so points can be placed on the canvas at a height. */
class ProbeLayer implements CustomLayerInterface {
  readonly id = 'gpu-map-probe';
  readonly type = 'custom';
  readonly renderingMode = '3d';
  input: CustomRenderMethodInput | null = null;
  render(_gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    this.input = input;
  }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function mountMeshMap(o: {
  theme?: Theme;
  fog?: boolean;
  camera: CameraFrame;
  withMesh?: boolean;
  withReference?: boolean;
  runtime?: LotRuntime;
  /** Multisampled, as the page draws below a device pixel ratio of 2. */
  antialias?: boolean;
  /** Device pixels a CSS pixel; default 1. */
  pixelRatio?: number;
  /** Draws the map over this ground. */
  terrain?: GroundGrid;
  /** The canvas, CSS px; default MAP_PX square. */
  size?: [width: number, height: number];
  /** The map answers the pointer. */
  interactive?: boolean;
  /** More layer options (onSimProgramError, ...). */
  layerOptions?: Partial<MeshLayerOptions> & MeshGroundOptions;
}): Promise<MeshMap> {
  const theme = o.theme ?? 'light';
  const runtime = o.runtime ?? createLotRuntime();
  const archive = new URL(FIXTURE_BUILDINGS, location.href).href;
  maplibregl.setWorkerUrl(workerUrl);
  if (o.withReference && !protocol) {
    protocol = new Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
  }

  const host = document.createElement('div');
  const [width, height] = o.size ?? [MAP_PX, MAP_PX];
  host.style.cssText = `width:${width}px;height:${height}px`;
  document.body.appendChild(host);

  const style: StyleSpecification = {
    version: 8,
    sources: {
      ...(o.withReference
        ? { [REFERENCE_SOURCE]: { type: 'vector', url: `pmtiles://${archive}` } }
        : {}),
      ...(o.terrain ? { terrain: terrainSourceOf(o.terrain) } : {})
    },
    ...(o.terrain ? { terrain: { source: 'terrain', exaggeration: 1 } } : {}),
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': TOKENS[theme].land } },
      ...(o.withReference ? [referenceFillExtrusion(theme)] : [])
    ]
  };
  const map = new maplibregl.Map({
    container: host,
    style,
    center: o.camera.center,
    zoom: o.camera.zoom,
    pitch: o.camera.pitch,
    bearing: o.camera.bearing,
    maxPitch: 85,
    pixelRatio: o.pixelRatio ?? 1,
    interactive: o.interactive ?? false,
    // A drag ends where it is let go. The glide after it is as long as the frames were quick, and
    // is off only while the page asks for reduced motion, which an earlier spec may have changed.
    dragPan: { maxSpeed: 0 },
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true, antialias: o.antialias ?? false }
  });
  await new Promise<void>((r) => map.once('load', () => r()));

  const layer =
    o.withMesh === false
      ? null
      : new MeshLotsLayer({
          archiveUrl: FIXTURE_BUILDINGS,
          runtime,
          theme,
          coarse: false,
          fog: o.fog,
          // Tiles ahead arrive after `settle`, and would move the counts a test compares.
          ahead: false,
          ...o.layerOptions
        });
  if (layer) map.addLayer(layer);
  const probe = new ProbeLayer();
  map.addLayer(probe);
  // Custom layers do not survive a context loss in MapLibre: the probe adds itself back.
  map.on('webglcontextrestored', () => {
    const add = () => {
      if (!map.getLayer(probe.id)) map.addLayer(probe);
    };
    if (map.isStyleLoaded()) add();
    else map.once('style.load', add);
  });

  const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;

  const idle = () =>
    new Promise<void>((r) => {
      map.once('idle', () => r());
      map.triggerRepaint();
    });

  function pixels(): Uint8Array {
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }

  /** Canvas px (top-left origin) of a lng/lat at zM metres, through a z15 tile's matrix. */
  function clipOf(lngLat: [number, number], zM: number): number[] {
    const input = probe.input;
    if (!input) throw new Error('gpu-map: no frame drawn yet');
    const z = 15;
    const n = 2 ** z;
    const mx = ((lngLat[0] + 180) / 360) * n;
    const r = (lngLat[1] * Math.PI) / 180;
    const my = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
    const tx = Math.floor(mx);
    const ty = Math.floor(my);
    const m = input.getProjectionData({ tileID: { wrap: 0, canonical: { z, x: tx, y: ty } } })
      .mainMatrix as ArrayLike<number>;
    const x = (mx - tx) * MAPLIBRE_EXTENT;
    const y = (my - ty) * MAPLIBRE_EXTENT;
    return [0, 1, 2, 3].map((i) => m[i] * x + m[4 + i] * y + m[8 + i] * zM + m[12 + i]);
  }

  function project(lngLat: [number, number], zM: number): [number, number] {
    const clip = clipOf(lngLat, zM);
    return [
      ((clip[0] / clip[3] + 1) / 2) * gl.drawingBufferWidth,
      ((1 - clip[1] / clip[3]) / 2) * gl.drawingBufferHeight
    ];
  }

  return {
    map,
    layer,
    runtime,
    async settle() {
      let loaded = false;
      for (let i = 0; i < 400 && !loaded; i++) {
        await idle();
        loaded = (layer?.stats().pending ?? 0) === 0;
        if (!loaded) await sleep(10);
      }
      if (!loaded)
        throw new Error(`gpu-map: tiles still pending ${JSON.stringify(layer?.stats())}`);
      await idle();
      await nextFrame();
      await nextFrame();
    },
    pixelAt(lngLat, zM = 0) {
      const [px, py] = project(lngLat, zM);
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const x = Math.floor(px);
      const y = Math.floor(py);
      if (!(x >= 0 && x < w && y >= 0 && y < h)) {
        throw new Error(`gpu-map: (${px.toFixed(1)}, ${py.toFixed(1)}) is off the canvas`);
      }
      const buf = new Uint8Array(4);
      gl.readPixels(x, h - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      return [buf[0], buf[1], buf[2]];
    },
    screen(lngLat, zM = 0) {
      const [px, py] = project(lngLat, zM);
      const dpr = gl.drawingBufferWidth / map.getCanvas().clientWidth;
      return [px / dpr, py / dpr];
    },
    async frame() {
      const drawn = new Promise<void>((r) => map.once('render', () => r()));
      map.triggerRepaint();
      await drawn;
    },
    clipW: (lngLat, zM = 0) => clipOf(lngLat, zM)[3],
    centreMultiple(lngLat, zM = 0) {
      const c = map.getCenter();
      return clipOf(lngLat, zM)[3] / clipOf([c.lng, c.lat], 0)[3];
    },
    pixels,
    destroy() {
      map.remove();
      host.remove();
    }
  };
}

/** Loses the map's context, and gives it back. */
export async function loseContext(m: MeshMap): Promise<void> {
  const lose = m.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
  const event = (name: 'webglcontextlost' | 'webglcontextrestored') =>
    new Promise<void>((r) => m.map.once(name, () => r()));
  const lost = event('webglcontextlost');
  lose.loseContext();
  await lost;
  const restored = event('webglcontextrestored');
  // Chromium restores a lost context only once the loss has run its course: a frame later.
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  lose.restoreContext();
  await restored;
  await m.settle();
}
