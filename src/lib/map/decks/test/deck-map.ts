// Test only: bridge decks on a map, the worker's own core run in the page.
import { afterEach, expect } from 'vitest';
import type { Deck } from '$lib/data/decks-codec';
import type { GroundGrid } from '$lib/data/ground-codec';
import { WALL_NORMAL_Z } from '$lib/data/mesh-tile';
import { WALL_LIGHT } from '$lib/solids/wall-light';
import { createMapGround, type MapGroundOwner } from '../../ground/map-ground';
import { createLotRuntime } from '../../mesh/lot-control';
import { lightUniform, tokenRgb, type Vec3 } from '../../mesh/look';
import { coreWorker, type Building } from '../../mesh/test/core-worker';
import { mountMeshMap, type MeshMap } from '../../mesh/test/gpu-map';
import { groundBody } from '../../mesh/test/ground-vertices';
import type { FromWorker } from '../../mesh/types';
import type { TokenName } from '../../palette';
import { decksBody } from '../../test/decks';
import { hillGrid } from '../../test/hill-grid';
import type { CameraFrame, Theme } from '../../types';

/** Where the scenes are: in the tile whose frame decks are drawn in. */
export const AT: [lng: number, lat: number] = [-122.4179679, 37.7601348];
export const LEVEL = hillGrid(() => 0, { at: AT });

export type Rgb = [number, number, number];

export const UP: Vec3 = [0, 0, 1];
/** fill-extrusion's light on a token's colour; a wall as dark as any under about 100 m tall. */
export function lit(name: TokenName, n: Vec3, { theme = 'light' as Theme, bearing = 0 } = {}): Rgb {
  const rgb = tokenRgb(theme, name);
  const { dir, intensity } = lightUniform(undefined, bearing);
  const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const facing = Math.min(1, Math.max(0, -n[0] * dir[0] - n[1] * dir[1] + n[2] * dir[2]));
  const darkest = 1 - intensity;
  let light = darkest + (Math.max(1 - luminance + intensity, 1) - darkest) * facing;
  if (Math.abs(n[2]) < WALL_NORMAL_Z)
    light *= WALL_LIGHT.strongest + (WALL_LIGHT.weakest - WALL_LIGHT.strongest) * darkest;
  return rgb.map((v) => Math.round(255 * Math.min(1, (v + 0.03) * light))) as Rgb;
}

export interface Scene {
  decks: Deck[];
  camera: CameraFrame;
  /** The canvas, CSS px. */
  size?: [width: number, height: number];
  antialias?: boolean;
  /** Device pixels a CSS pixel; default 1. */
  pixelRatio?: number;
  theme?: Theme;
  /** What the buildings and decks stand on; default level at 0. */
  grid?: GroundGrid;
  /** The ground as drawn; default none is. */
  terrain?: GroundGrid;
  buildings?: Building[];
  fog?: boolean;
  /** Before the layer is added. */
  before?: (ground: MapGroundOwner) => void;
  /** Keeps the worker's decks until `giveDecks`. */
  keepDecks?: boolean;
  onDecksFailed?: (message: string) => void;
}
export type DeckMap = MeshMap & { ground: MapGroundOwner; giveDecks(): Promise<void> };

let undo: (() => void)[] = [];
/** Done when the test ends, the last asked first. */
export function afterTest(f: () => void): void {
  undo.unshift(f);
}
afterEach(() => {
  for (const f of undo) f();
  undo = [];
});

function served(body: BlobPart): string {
  const url = URL.createObjectURL(new Blob([body]));
  afterTest(() => URL.revokeObjectURL(url));
  return url;
}

/** The scene on a map, its decks in; taken down after the test. */
export async function mountDecks(o: Scene): Promise<DeckMap> {
  const ground = createMapGround({ terrain: 't', ground: 'g' });
  o.before?.(ground);
  let decksIn = false;
  let deliverDecks: (() => void) | null = null;
  const makeWorker = coreWorker(o.buildings ?? []);
  const m = await mountMeshMap({
    theme: o.theme,
    fog: o.fog ?? false,
    camera: o.camera,
    size: o.size,
    antialias: o.antialias,
    pixelRatio: o.pixelRatio,
    terrain: o.terrain,
    runtime: createLotRuntime({ ground }),
    layerOptions: {
      meshArchiveUrl: 'mesh',
      ground,
      groundUrl: served(await groundBody(o.grid ?? LEVEL)),
      decksUrl: served(await decksBody(o.decks)),
      onDecks: () => (decksIn = true),
      onDecksFailed: o.onDecksFailed,
      createWorker: () => {
        const core = makeWorker();
        let tell: Worker['onmessage'] = null;
        const worker = {
          postMessage: core.postMessage.bind(core),
          terminate: () => core.terminate(),
          set onmessage(f: Worker['onmessage']) {
            tell = f;
          }
        } as unknown as Worker;
        core.onmessage = (e: MessageEvent<FromWorker>) => {
          const deliver = () => tell?.call(worker, e);
          if (e.data.type === 'decks' && o.keepDecks) deliverDecks = deliver;
          else deliver();
        };
        return worker;
      }
    }
  });
  afterTest(() => m.destroy());
  const arrived = async () => {
    await expect.poll(() => decksIn).toBe(true);
    await m.settle();
  };
  if (!o.keepDecks) await arrived();
  else await m.settle();
  const giveDecks = async () => {
    await expect.poll(() => deliverDecks !== null).toBe(true);
    deliverDecks!();
    await arrived();
  };
  return Object.assign(m, { ground, giveDecks });
}
