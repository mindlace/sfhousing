// GPU tests of a made bridge on the mesh layer's map, from as far off as it is mostly seen: its
// cables whole and narrow, and what is thin steady as the map moves by thirds of a pixel.
import { MercatorCoordinate } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { mountDecks, type DeckMap } from '../../decks/test/deck-map';
import { metersPerPixel } from '../../height/labels';
import { MODEL_REF_TILE, modelToRef, placeInstance } from '../../mesh/models';
import { MODEL_STRUCTURE_BIT } from '../../mesh/sim-buildings';
import { MAPLIBRE_EXTENT } from '../../mesh/types';
import { TOKENS } from '../../palette';
import { laidOut, placeStructures, type StructureModel } from '../../structures';
import { hillGrid, offset } from '../../test/hill-grid';
import {
  breaksPct,
  changedPx,
  coverage,
  meanPx,
  MOVES,
  shimmerPct,
  widestPx,
  type Drawn,
  type Frame
} from '../../test/steadiness';
import type { CameraFrame } from '../../types';
import type { BridgeMesh, Pair, PartKind, Point } from '../parts';
import { onlyParts } from './surface';

export interface SteadyBridge {
  row: StructureModel;
  mesh: BridgeMesh;
  cables: readonly { name: string; line: readonly Point[] }[];
  /** The place on the axis at the canvas's middle, and its height. */
  middle: { x: number; z: number };
  slantBearing: number;
  squareBearing: number;
}

const SIZE: [width: number, height: number] = [1280, 800];
export const WIDTH = SIZE[0];
const PITCH = 60;
const RADIAN = Math.PI / 180;

/** The most shimmer, per cent; more square on and far out, where the bridge is a few pixels. */
export const LIMITS = { cable: 18, rope: 20, truss: 20 };
function limitsAt(squareOn: boolean, zoom: number): typeof LIMITS {
  if (!squareOn || zoom > 13) return LIMITS;
  return zoom === 13 ? { ...LIMITS, truss: 25 } : { cable: 30, rope: 35, truss: 45 };
}
/** Far out, a part that changes fewer pixels is not judged. */
const JUDGED_PX = 40;
/** The zoom from which every kind is judged, however few its pixels. */
const ALL_JUDGED_FROM = 14;
/** The zoom from which each is in sight, and the fewest pixels it then changes: none is gone. */
const IN_SIGHT_FROM = { cable: 11, rope: 13, truss: 12 };
const IN_SIGHT_PX = 20;
/** Twice the least width of a cable; its own, at most 0.924 m, is less than that at zoom 16. */
const WIDEST_CABLE_PX = 3;
/** A cable held to 1.5 px is a six-sided tube, 1.3 across its flats. */
const MEAN_CABLE_PX = 1.3;

const KINDS = ['cable', 'rope', 'truss'] as const;
export const lacking = (mesh: BridgeMesh, kind: PartKind): BridgeMesh =>
  onlyParts(
    mesh,
    mesh.parts.filter((p) => p.kind !== kind).map((p) => p.name)
  );

/** East and north, that many metres along a bearing. */
const toward = (bearing: number, m: number): Pair => [
  m * Math.sin(bearing * RADIAN),
  m * Math.cos(bearing * RADIAN)
];
/** The bridge's `middle` at the canvas's, then the centre moved by pixels. */
function view(
  { row, middle }: SteadyBridge,
  bearing: number,
  zoom: number,
  [alongPx, upPx]: Pair = [0, 0]
): CameraFrame {
  const px = metersPerPixel(zoom);
  const parts = [
    toward(row.bearingDeg + 90, middle.x),
    toward(bearing, middle.z * Math.tan(PITCH * RADIAN) + (upPx * px) / Math.cos(PITCH * RADIAN)),
    toward(bearing + 90, alongPx * px)
  ];
  const [east, north] = [0, 1].map((k) => parts.reduce((sum, part) => sum + part[k], 0));
  return { center: offset(east, north, row.at), zoom, pitch: PITCH, bearing };
}

/** What the bridge stands over. */
const WATER = TOKENS.light.water;
const setGround = (m: DeckMap, colour: string) =>
  m.map.setPaintProperty('bg', 'background-color', colour);

interface Look {
  bridge: SteadyBridge;
  m: DeckMap;
  bearing: number;
  zoom: number;
}
export async function look(bridge: SteadyBridge, bearing: number, zoom: number): Promise<Look> {
  const m = await mountDecks({
    decks: [],
    grid: hillGrid(() => 0, { at: bridge.row.at }),
    camera: view(bridge, bearing, zoom),
    size: SIZE,
    antialias: true
  });
  const gl = m.map.getCanvas().getContext('webgl2')!;
  expect(gl.getParameter(gl.SAMPLES)).toBe(4);
  // a new ground colour shows in the next frame, not over the next 300 ms
  m.map.setPaintProperty('bg', 'background-color-transition', { duration: 0 });
  setGround(m, WATER);
  return { bridge, m, bearing, zoom };
}

/** What `read` gives with the map drawn at each of the moves. */
async function atMoves<T>(
  { bridge, m, bearing, zoom }: Look,
  read: () => T,
  moves = MOVES
): Promise<T[]> {
  const all: T[] = [];
  for (const move of moves) {
    m.map.jumpTo(view(bridge, bearing, zoom, move));
    await m.frame();
    all.push(read());
  }
  return all;
}
export const framesOf = (at: Look, moves = MOVES): Promise<Frame[]> =>
  atMoves(at, () => at.m.pixels(), moves);

/** What `act` gives with the mesh standing where the bridge does. */
export async function standing<T>(
  { bridge, m }: Look,
  mesh: BridgeMesh,
  act: () => Promise<T>
): Promise<T> {
  const undo = placeStructures({
    models: [{ ...bridge.row, load: async () => mesh }],
    structures: new Set([bridge.row.structure]),
    runtime: m.runtime,
    layer: m.layer!
  });
  await m.settle();
  expect(m.layer!.stats().structures).toBe(1);
  const result = await act();
  undo();
  return result;
}
/** At each move, one mesh against another that lacks a part of it. */
export async function compared(at: Look, whole: Frame[], less: BridgeMesh): Promise<Drawn[]> {
  const bare = await standing(at, less, () => framesOf(at));
  return whole.map((frame, i) => ({ with: frame, without: bare[i] }));
}

/** The middle of a cable on the canvas, px from its top left, as the map stands. */
function onScreen({ bridge: { row }, m }: Look, line: readonly Point[]): Pair[] {
  const nodes = Float32Array.from(line.flat());
  const instance = placeInstance(row.at, row, MODEL_STRUCTURE_BIT, { baseM: 0, footM: 0 });
  const mesh = { positions: nodes, normals: nodes, indices: new Uint16Array() };
  const { positions } = laidOut(mesh, row.at, instance);
  const tiles = 2 ** MODEL_REF_TILE.z;
  return line.map(([, , z], i) => {
    const [u, v] = modelToRef(instance, [positions[3 * i], positions[3 * i + 1]]);
    const { lng, lat } = new MercatorCoordinate(
      (MODEL_REF_TILE.x + u / MAPLIBRE_EXTENT) / tiles,
      (MODEL_REF_TILE.y + v / MAPLIBRE_EXTENT) / tiles
    ).toLngLat();
    return m.screen([lng, lat], z);
  });
}

/** The empty map at each move, and where the cables are to be. */
export const emptyMap = (at: Look, moves = MOVES) =>
  atMoves(
    at,
    () => ({ frame: at.m.pixels(), lines: at.bridge.cables.map(({ line }) => onScreen(at, line)) }),
    moves
  );

/**
 * Registers the tests of a bridge: cables whole and narrow, all of it steady. At zoom 11 it is
 * smallest, 13 is the first where every kind has to show, and 16 is the nearest it is judged at.
 */
export function steadinessTests(bridge: SteadyBridge): void {
  const { mesh, slantBearing, squareBearing } = bridge;
  describe.each([slantBearing, squareBearing])('looking to %i', (bearing) => {
    it.each([11, 13, 16])('zoom %i: cables whole and narrow, all of it steady', async (zoom) => {
      const at = await look(bridge, bearing, zoom);
      const empty = await emptyMap(at);
      const nothing = new Uint8Array(empty[0].frame.length);
      for (const [c, { name }] of bridge.cables.entries()) {
        const [overWater, overBlack] = await standing(at, onlyParts(mesh, [name]), async () => {
          const water = await framesOf(at);
          setGround(at.m, '#000');
          const black = await framesOf(at);
          setGround(at.m, WATER);
          return [water, black];
        });
        empty.forEach(({ frame, lines }, i) => {
          const breaks = breaksPct({ with: overWater[i], without: frame }, lines[c], WIDTH);
          expect(breaks, `${name}, move ${i}: breaks`).toBe(0);
          const covered = {
            with: coverage(overWater[i], overBlack[i], frame),
            without: nothing
          };
          const widest = widestPx(covered, lines[c], WIDTH, 255);
          expect(widest, `${name}, move ${i}: widest px`).toBeLessThanOrEqual(WIDEST_CABLE_PX);
          const mean = meanPx(covered, lines[c], WIDTH, 255);
          expect(mean, `${name}, move ${i}: mean px`).toBeGreaterThanOrEqual(MEAN_CABLE_PX);
        });
      }

      const whole = await standing(at, mesh, () => framesOf(at));
      for (const kind of KINDS) {
        if (zoom < IN_SIGHT_FROM[kind]) continue;
        const frames = await compared(at, whole, lacking(mesh, kind));
        const pixels = changedPx(frames);
        expect(pixels, `${kind}: pixels`).toBeGreaterThanOrEqual(IN_SIGHT_PX);
        if (zoom < ALL_JUDGED_FROM && pixels < JUDGED_PX) continue;
        expect(shimmerPct(frames, WIDTH), `${kind}: shimmer`).toBeLessThanOrEqual(
          limitsAt(bearing === squareBearing, zoom)[kind]
        );
      }
    });
  });
}
