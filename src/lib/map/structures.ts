// The bridges with a made model, which joins the bridge's generated decks or stands in for them.
import type { MeshLotsLayer } from './mesh/layer';
import type { LotRuntime, ModelId, ModelMesh } from './mesh/lot-control';
import { refPlace } from './mesh/model-frame';
import { placeInstance, type ModelInstance } from './mesh/models';
import { MODEL_STRUCTURE_BIT } from './mesh/sim-buildings';

export interface StructureModel {
  structure: string; // a Deck's `structure`
  load: () => Promise<ModelMesh>;
  /** Whether its generated decks are drawn with it ('keep') or give way to it ('replace'). */
  generatedDecks: 'keep' | 'replace';
  at: Place; // the model's origin
  baseM: number; // the height its z = 0 stands at, NAVD88
  bearingDeg: number;
  scale: number;
}
type Place = [lng: number, lat: number];

// Read by the bench: in dev and e2e builds only, as the generated controller's.
const MEASURE = import.meta.env.DEV || import.meta.env.VITE_E2E === '1';

function measured<T>(name: string, work: () => T): T {
  if (!MEASURE) return work();
  const start = performance.now();
  const result = work();
  performance.measure(name, { start, end: performance.now() });
  return result;
}

/** Bridges with a made model. */
export const STRUCTURE_MODELS: readonly StructureModel[] = [
  {
    structure: 'golden-gate-bridge',
    load: async () => {
      const { goldenGate } = await import('./bridges/golden-gate');
      return measured('sfh-bridge-build:golden-gate-bridge', goldenGate);
    },
    generatedDecks: 'keep',
    // mid-span; the model's x runs north along the bridge, to 354.7053, its y to the west
    at: [-122.4785486, 37.8197541],
    baseM: 0,
    bearingDeg: 264.7053,
    scale: 1
  },
  {
    structure: 'bay-bridge-west',
    load: async () => {
      const { bayBridgeWest } = await import('./bridges/bay-bridge-west');
      return measured('sfh-bridge-build:bay-bridge-west', bayBridgeWest);
    },
    generatedDecks: 'keep',
    // the central anchorage; the model's x runs to Yerba Buena, to 40.3652, its y to the north-west
    at: [-122.3778393, 37.7981885],
    baseM: 0,
    bearingDeg: 310.3652,
    scale: 1
  }
];

/** WGS84: the equator's radius, metres, and the ellipsoid's eccentricity squared. */
const EQUATOR_M = 6_378_137;
const ECCENTRICITY_SQUARED = 0.00669437999014;
const DEGREE = Math.PI / 180;

/** The Earth's radii at a latitude: along the meridian, and across it. */
function radiiM(latRad: number): { alongM: number; acrossM: number } {
  const w = 1 - ECCENTRICITY_SQUARED * Math.sin(latRad) ** 2;
  const acrossM = EQUATOR_M / Math.sqrt(w);
  return { alongM: (acrossM * (1 - ECCENTRICITY_SQUARED)) / w, acrossM };
}

/** The place that many true metres east and north of `at`; to a millimetre over 3 km. */
function placeFrom([lng, lat]: Place, eastM: number, northM: number): Place {
  const from = lat * DEGREE;
  const { alongM, acrossM } = radiiM(from);
  // due east leaves the parallel, which bends to the north
  const upM = northM - (eastM ** 2 * Math.tan(from)) / (2 * acrossM);
  const to = from + upM / radiiM(from + upM / alongM / 2).alongM;
  const eastRad = eastM / (radiiM(to).acrossM * Math.cos(to));
  return [lng + eastRad / DEGREE, to / DEGREE];
}

/** Metres in which a point is moved as the last one was: the move differs by under 0.01 mm there. */
const SAME_POINT_M = 0.001;

/**
 * The mesh with each vertex moved level so that `instance` draws it where its metres lie on the
 * Earth. Unmoved, they are a sphere's, all at the origin's scale: 6 m short 2 km to the north. A
 * thin part's axis is moved as its vertices are.
 */
export function laidOut(mesh: ModelMesh, at: Place, instance: ModelInstance): ModelMesh {
  const { u, v, bearingRad, xyScale, zScale } = instance;
  const [cos, sin] = [Math.cos(bearingRad), Math.sin(bearingRad)];
  /** How far a point is moved; many in a row are one point's, so the last answer is kept. */
  const mover = () => {
    let [lastX, lastY] = [NaN, NaN];
    let moved: [x: number, y: number] = [0, 0];
    return (x: number, y: number): [x: number, y: number] => {
      if (Math.abs(x - lastX) < SAME_POINT_M && Math.abs(y - lastY) < SAME_POINT_M) return moved;
      [lastX, lastY] = [x, y];
      // as modelToRef turns it, and back
      const [eastM, northM] = [zScale * (x * cos + y * sin), zScale * (y * cos - x * sin)];
      const [toU, toV] = refPlace(...placeFrom(at, eastM, northM));
      const [east, north] = [(toU - u) / xyScale, (v - toV) / xyScale];
      moved = [east * cos - north * sin - x, east * sin + north * cos - y];
      return moved;
    };
  };
  const [moveVertex, moveAxis] = [mover(), mover()];
  const positions = mesh.positions.slice();
  const thin = mesh.thin && { ...mesh.thin, axis: mesh.thin.axis.slice() };
  for (let i = 0, a = 0; i < positions.length; i += 3, a += 4) {
    const [x, y] = [positions[i], positions[i + 1]];
    const [movedX, movedY] = moveVertex(x, y);
    positions[i] = x + movedX;
    positions[i + 1] = y + movedY;
    if (!thin || thin.axis[a + 3] === 0) continue;
    const [axisX, axisY] = moveAxis(x - thin.axis[a], y - thin.axis[a + 1]);
    thin.axis[a] += movedX - axisX;
    thin.axis[a + 1] += movedY - axisY;
  }
  return { ...mesh, positions, thin };
}

/**
 * Loads each model the dataset has decks for, one after another with room for the page between, and
 * draws each as it is in, hiding the decks it replaces. One that cannot be loaded or drawn leaves
 * its decks and warns. Returns the undo.
 */
export function placeStructures(o: {
  models: readonly StructureModel[];
  /** The structures the dataset has decks of; a model of another is not asked for. */
  structures: ReadonlySet<string>;
  runtime: LotRuntime;
  layer: MeshLotsLayer;
}): () => void {
  const { control, models } = o.runtime;
  const placed: ModelId[] = [];
  const replaced = new Set<string>();
  let undone = false;

  async function place(m: StructureModel): Promise<void> {
    try {
      const mesh = await m.load();
      if (undone) return;
      // first, so that a model whose programs fail is never registered
      if (mesh.thin) measured(`sfh-bridge-programs:${m.structure}`, () => o.layer.prepareThin());
      measured(`sfh-bridge-place:${m.structure}`, () => {
        const stand = { baseM: m.baseM, footM: m.baseM };
        const instance = placeInstance(m.at, m, MODEL_STRUCTURE_BIT, stand);
        const model = control.registerModel(laidOut(mesh, m.at, instance));
        placed.push(model);
        models.put(model, `s:${m.structure}`, instance);
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (!undone) console.warn(`map structures: ${m.structure}: ${why}; its decks stay`);
      return;
    }
    if (m.generatedDecks === 'keep') return;
    replaced.add(m.structure);
    o.layer.replaceDecks(new Set(replaced));
  }

  /** In the table's order; a bridge's build is tens of milliseconds, so each has a task of its own. */
  async function placeAll(): Promise<void> {
    const wanted = o.models.filter((m) => o.structures.has(m.structure));
    for (const [i, m] of wanted.entries()) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve));
      if (undone) return;
      await place(m);
    }
  }
  void placeAll();

  return () => {
    undone = true;
    for (const model of placed.splice(0)) control.unregisterModel(model);
    o.layer.replaceDecks(new Set());
  };
}
