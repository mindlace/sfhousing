// GPU tests of the Golden Gate on the mesh layer's map, from as far off as it is mostly seen: its
// cables whole and narrow, and what is thin steady as the map moves by thirds of a pixel.
import { MercatorCoordinate } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { mountDecks, type DeckMap } from '../decks/test/deck-map';
import { metersPerPixel } from '../height/labels';
import { MODEL_REF_TILE, modelToRef, placeInstance } from '../mesh/models';
import { MODEL_STRUCTURE_BIT } from '../mesh/sim-buildings';
import { MAPLIBRE_EXTENT } from '../mesh/types';
import { TOKENS } from '../palette';
import { laidOut, placeStructures, STRUCTURE_MODELS } from '../structures';
import { hillGrid, offset } from '../test/hill-grid';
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
} from '../test/steadiness';
import type { CameraFrame } from '../types';
import { goldenGate } from './golden-gate';
import { cableLine } from './golden-gate-spans';
import type { BridgeMesh, Pair, PartKind } from './parts';
import { onlyParts } from './test/surface';

const SIZE: [width: number, height: number] = [1280, 800];
const WIDTH = SIZE[0];
const PITCH = 60;
const RADIAN = Math.PI / 180;

/** The most shimmer, per cent; more square on and far out, where the bridge is a few pixels. */
const LIMITS = { cable: 18, rope: 20, truss: 20 };
function limitsAt(bearing: number, zoom: number): typeof LIMITS {
  if (bearing !== 265 || zoom > 13) return LIMITS;
  return zoom === 13 ? { ...LIMITS, truss: 25 } : { cable: 30, rope: 35, truss: 45 };
}
/** A part that changes fewer pixels is not judged. */
const JUDGED_PX = 40;
/** The zoom from which each is in sight, and the fewest pixels it then changes: none is gone. */
const IN_SIGHT_FROM = { cable: 11, rope: 13, truss: 12 };
const IN_SIGHT_PX = 20;
/** Twice the least width of a cable; its own 0.924 m is less than that at every zoom here. */
const WIDEST_CABLE_PX = 3;
/** A cable held to 1.5 px is a six-sided tube, 1.3 across its flats. */
const MEAN_CABLE_PX = 1.3;

const ROW = STRUCTURE_MODELS.find((m) => m.structure === 'golden-gate-bridge')!;
const WHOLE = goldenGate();
const without = (kind: PartKind) =>
  onlyParts(
    WHOLE,
    WHOLE.parts.filter((p) => p.kind !== kind).map((p) => p.name)
  );
const WITHOUT = { cable: without('cable'), rope: without('rope'), truss: without('truss') };
const KINDS = ['cable', 'rope', 'truss'] as const;
const CABLES = [
  { name: 'west cable', side: 1 },
  { name: 'east cable', side: -1 }
] as const;
const ALONE = CABLES.map(({ name }) => onlyParts(WHOLE, [name]));

/** East and north, that many metres along a bearing. */
const toward = (bearing: number, m: number): Pair => [
  m * Math.sin(bearing * RADIAN),
  m * Math.cos(bearing * RADIAN)
];
/** The bridge's u -400, v 0, z 60 at the canvas's middle, then the centre moved by pixels. */
function view(bearing: number, zoom: number, [alongPx, upPx]: Pair = [0, 0]): CameraFrame {
  const px = metersPerPixel(zoom);
  const parts = [
    toward(ROW.bearingDeg + 90, -400),
    toward(bearing, 60 * Math.tan(PITCH * RADIAN) + (upPx * px) / Math.cos(PITCH * RADIAN)),
    toward(bearing + 90, alongPx * px)
  ];
  const [east, north] = [0, 1].map((k) => parts.reduce((sum, part) => sum + part[k], 0));
  return { center: offset(east, north, ROW.at), zoom, pitch: PITCH, bearing };
}

/** What the bridge stands over. */
const WATER = TOKENS.light.water;
const setGround = (m: DeckMap, colour: string) =>
  m.map.setPaintProperty('bg', 'background-color', colour);

interface Look {
  m: DeckMap;
  bearing: number;
  zoom: number;
}
async function look(bearing: number, zoom: number): Promise<Look> {
  const m = await mountDecks({
    decks: [],
    grid: hillGrid(() => 0, { at: ROW.at }),
    camera: view(bearing, zoom),
    size: SIZE,
    antialias: true
  });
  const gl = m.map.getCanvas().getContext('webgl2')!;
  expect(gl.getParameter(gl.SAMPLES)).toBe(4);
  // a new ground colour shows in the next frame, not over the next 300 ms
  m.map.setPaintProperty('bg', 'background-color-transition', { duration: 0 });
  setGround(m, WATER);
  return { m, bearing, zoom };
}

/** What `read` gives with the map drawn at each of the moves. */
async function atMoves<T>({ m, bearing, zoom }: Look, read: () => T, moves = MOVES): Promise<T[]> {
  const all: T[] = [];
  for (const move of moves) {
    m.map.jumpTo(view(bearing, zoom, move));
    await m.frame();
    all.push(read());
  }
  return all;
}
const framesOf = (at: Look, moves = MOVES): Promise<Frame[]> =>
  atMoves(at, () => at.m.pixels(), moves);

/** What `act` gives with the mesh standing where the bridge does. */
async function standing<T>({ m }: Look, mesh: BridgeMesh, act: () => Promise<T>): Promise<T> {
  const undo = placeStructures({
    models: [{ ...ROW, load: async () => mesh }],
    structures: new Set([ROW.structure]),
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
async function compared(at: Look, whole: Frame[], lacking: BridgeMesh): Promise<Drawn[]> {
  const bare = await standing(at, lacking, () => framesOf(at));
  return whole.map((frame, i) => ({ with: frame, without: bare[i] }));
}

/** The middle of a cable on the canvas, px from its top left, as the map stands. */
function onScreen(m: DeckMap, side: 1 | -1): Pair[] {
  const line = cableLine(side);
  const nodes = Float32Array.from(line.flat());
  const instance = placeInstance(ROW.at, ROW, MODEL_STRUCTURE_BIT, { baseM: 0, footM: 0 });
  const mesh = { positions: nodes, normals: nodes, indices: new Uint16Array() };
  const { positions } = laidOut(mesh, ROW.at, instance);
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
const emptyMap = (at: Look, moves = MOVES) =>
  atMoves(
    at,
    () => ({ frame: at.m.pixels(), lines: CABLES.map(({ side }) => onScreen(at.m, side)) }),
    moves
  );

describe.each([300, 265])('looking to %i', (bearing) => {
  it.each([11, 12, 13, 14, 15, 16])(
    'zoom %i: cables whole and narrow, all of it steady',
    async (zoom) => {
      const at = await look(bearing, zoom);
      const empty = await emptyMap(at);
      const nothing = new Uint8Array(empty[0].frame.length);
      for (const [c, { name }] of CABLES.entries()) {
        const [overWater, overBlack] = await standing(at, ALONE[c], async () => {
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

      const whole = await standing(at, WHOLE, () => framesOf(at));
      for (const kind of KINDS) {
        if (zoom < IN_SIGHT_FROM[kind]) continue;
        const frames = await compared(at, whole, WITHOUT[kind]);
        const pixels = changedPx(frames);
        expect(pixels, `${kind}: pixels`).toBeGreaterThanOrEqual(IN_SIGHT_PX);
        if (pixels < JUDGED_PX) continue;
        expect(shimmerPct(frames, WIDTH), `${kind}: shimmer`).toBeLessThanOrEqual(
          limitsAt(bearing, zoom)[kind]
        );
      }
    }
  );
});

it('at true thickness the measure fails', async () => {
  const at = await look(300, 13);
  const asThin = (mesh: BridgeMesh): BridgeMesh => {
    const leastPx = mesh.thin.leastPx.slice();
    for (const { kind, from, count } of mesh.parts)
      if (kind === 'cable')
        for (const v of mesh.indices.subarray(from, from + count)) leastPx[v] = 0;
    return { ...mesh, thin: { ...mesh.thin, leastPx } };
  };
  const [{ frame, lines }] = await emptyMap(at, [MOVES[0]]);
  const [alone] = await standing(at, asThin(ALONE[0]), () => framesOf(at, [MOVES[0]]));
  expect(breaksPct({ with: alone, without: frame }, lines[0], WIDTH)).toBeGreaterThan(0);
  const whole = await standing(at, asThin(WHOLE), () => framesOf(at));
  const frames = await compared(at, whole, WITHOUT.cable);
  expect(shimmerPct(frames, WIDTH)).toBeGreaterThan(LIMITS.cable);
});
