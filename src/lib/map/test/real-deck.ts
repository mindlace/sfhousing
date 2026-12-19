// Real deck harness for the GeneratedController browser specs: a MapLibre map with the mesh layer
// (which draws the generated buildings, meshed in its worker) and an interleaved MapLibreOverlay.
// Shared by generated-controller.svelte.spec.ts (C3) and generated-controller.perf.svelte.spec.ts
// (C5 frame budgets).
import type { Layer } from '@deck.gl/core';
import { SolidPolygonLayer } from '@deck.gl/layers';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { GeneratedController, type ControllerDeps } from '../generated-controller';
import { MeshLotsLayer } from '../mesh/layer';
import { createLotRuntime, type LotRuntime } from '../mesh/lot-control';
import { FIXTURE_BUILDINGS } from '../mesh/test/gpu-map';

export interface HarnessOpts {
  reducedMotion?: () => boolean;
  /**
   * false: the mesh layer meshes, swaps and uploads the generated cells (and deck's layers under
   * the dev renderer switch reach deck with `visible: false`) but SwiftShader does not rasterise
   * them. Used only by the whole-city budget: headless software GL stalls the main thread for
   * seconds per frame on 150k extruded buildings, which spec §4.12 says CI cannot measure.
   */
  drawGenerated?: boolean;
}

export interface Harness {
  map: maplibregl.Map;
  overlay: MapLibreOverlay;
  deps: ControllerDeps;
  /** The lot state the controller's hides go to, and the SimBuildings the mesh layer draws. */
  runtime: LotRuntime;
  mesh: MeshLotsLayer;
  controller(theme?: 'light' | 'dark'): GeneratedController;
  done(): void;
}

export const BG_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#fff' } }]
};

export async function harness(
  style: maplibregl.StyleSpecification,
  opts: HarnessOpts = {}
): Promise<Harness> {
  const {
    reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    drawGenerated = true
  } = opts;
  const container = document.createElement('div');
  container.style.cssText = 'width:400px;height:300px';
  document.body.appendChild(container);
  const map = new maplibregl.Map({
    container,
    style,
    center: [-122.44, 37.76],
    zoom: 12,
    attributionControl: false
  });
  await new Promise<void>((r) => map.once('load', () => r()));
  const runtime = createLotRuntime();
  const mesh = new MeshLotsLayer({
    archiveUrl: FIXTURE_BUILDINGS,
    runtime,
    theme: 'light',
    coarse: false
  });
  map.addLayer(mesh);
  mesh.setSimVisible(drawGenerated);
  const overlay = new MapLibreOverlay({ interleaved: true, layers: [] });
  map.addControl(overlay);
  const hiddenClones = new WeakMap<Layer, Layer>();
  const forDeck = (l: Layer) => {
    if (drawGenerated || !/^(generated|rising)-/.test(l.id)) return l;
    let x = hiddenClones.get(l);
    if (!x) hiddenClones.set(l, (x = l.clone({ visible: false })));
    return x;
  };
  const controllers: GeneratedController[] = [];
  const deps: ControllerDeps = {
    setLayers: (layers) => overlay.setProps({ layers: layers.map(forDeck) }),
    setReplaced: (id) => runtime.control.sim.set(id, { view: 'cleared' }),
    clearReplaced: (id) => runtime.control.sim.reset(id),
    SolidPolygonLayer,
    raf: (cb) => requestAnimationFrame(cb),
    cancelRaf: (n) => cancelAnimationFrame(n),
    now: () => performance.now(),
    reducedMotion,
    onResyncNeeded: () => {},
    buildings: () => runtime.simBuildings
  };
  return {
    map,
    overlay,
    deps,
    runtime,
    mesh,
    controller(theme = 'light') {
      const c = new GeneratedController(deps, theme);
      controllers.push(c);
      return c;
    },
    done() {
      for (const c of controllers) c.destroy();
      mesh.dispose();
      overlay.finalize();
      map.remove();
      container.remove();
    }
  };
}

export const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));
export const idle = (map: maplibregl.Map) =>
  new Promise<void>((r) => {
    map.once('idle', () => r());
    map.triggerRepaint();
  });

// Same as SimMap's setupLibraries: Vite pre-bundles maplibre-gl away from its sibling worker,
// so MapLibre's default worker URL 404s ("Worker failed to load"). Point it at the asset URL.
maplibregl.setWorkerUrl(maplibreWorkerUrl);
