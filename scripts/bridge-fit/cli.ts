// `npx tsx scripts/bridge-fit/cli.ts <golden-gate|bay-bridge-west> [--dataset <dir>] [--json]`: a
// bridge's model against the laser scan, both ways, a line a check. The scan's points (400 to
// 600 MB) are fetched into scratch/bridge-fit/ on the first run and kept, and fetched again when
// the bridge asks for others (scan.ts): needs uv. With
// `--dataset`, a folder that `npm run data:local -- <version> --out <dir>` wrote, the drawn decks
// are held to the model too. Exit 0 when all is within its limit, 1 when something is not, 2 when
// it cannot run. What the numbers mean, and what each mask is, is in
// docs/superpowers/design/2026-12-29-bridge-models/: golden-gate.md, section 7, and
// bay-bridge-west.md. What is held where is in a record a bridge beside this file.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { uvRun } from '../../pipeline/lib/lidar/python';
import { decodeDecks } from '../../src/lib/data/decks-codec';
import type { BridgeMesh } from '../../src/lib/map/bridges/parts';
import { BRIDGES, type FittedBridge } from './bridge';
import {
  edgesOf,
  nearestFace,
  offReadings,
  placed,
  roadDecks,
  roadOff,
  type RoadEdges
} from './decks';
import { fit, passes, strays, takenOut, type PartResult } from './fit';
import { keptScan } from './scan';

type BridgeName = keyof typeof BRIDGES;
const NAMES = Object.keys(BRIDGES) as BridgeName[];
const USAGE = `usage: bridge-fit/cli.ts <${NAMES.join('|')}> [--dataset <dir>] [--json]`;
const HERE = dirname(fileURLToPath(import.meta.url));
const SCANS = join(HERE, '../../scratch/bridge-fit');
const EDGE_APART_M = 0.29;
const ROAD_STEP_M = 10;

interface RoadResult {
  offM: number;
  u: number;
  /** From the bridge's axis to its edges, where those have a range. */
  edges?: RoadEdges;
  /** The points of the scan it is off, where it is held to some. */
  offReadings?: ReturnType<typeof offReadings>;
}

interface DeckResult {
  /** By the roads' names. */
  roads: Record<string, RoadResult>;
  edge: ReturnType<typeof nearestFace>;
}

function parse(args: readonly string[]): {
  name: BridgeName;
  dataset: string | null;
  json: boolean;
} {
  const [bridge, ...rest] = args;
  const name = NAMES.find((known) => known === bridge);
  if (!name) throw new Error(USAGE);
  let dataset: string | null = null;
  let json = false;
  for (let i = 0; i < rest.length; i++)
    if (rest[i] === '--json') json = true;
    else if (rest[i] === '--dataset' && rest[i + 1]) dataset = resolve(rest[++i]);
    else throw new Error(USAGE);
  return { name, dataset, json };
}

async function scanOf(name: BridgeName): Promise<Float32Array> {
  const { frame, scan } = BRIDGES[name];
  const file = await keptScan(
    SCANS,
    name,
    JSON.stringify({ ...frame, ...scan }),
    async (request, out) => {
      const { code, stderr } = await uvRun(['python', '-I', join(HERE, 'points.py'), request, out]);
      if (code !== 0) throw new Error(`the scan could not be fetched: ${stderr}`);
    },
    // not stdout: `--json` is read from it
    console.error
  );
  const bytes = readFileSync(file);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

/** The drawn decks of a dataset kept in a folder, against the model. */
function decksOf(dataset: string, bridge: FittedBridge, mesh: BridgeMesh): DeckResult {
  const { structure, frame, roads, readings = [], trusses } = bridge;
  const decks = decodeDecks(inflateRawSync(readFileSync(join(dataset, 'decks.bin')))).filter(
    (deck) => deck.structure === structure
  );
  const inFrame = (own: typeof decks) => own.map((deck) => placed(deck, frame));
  const held = roads.map((road): [string, RoadResult] => {
    const own = inFrame(roadDecks(decks, road));
    const { name, z, range, edge } = road;
    const points = readings.filter((reading) => reading.road === name);
    return [
      name,
      {
        ...roadOff(own, z, range, ROAD_STEP_M),
        ...(edge && { edges: edgesOf(own, { edge, range }) }),
        ...(points.length && {
          offReadings: points.flatMap(({ at, offM }) => offReadings(own, at, offM))
        })
      }
    ];
  });
  return {
    roads: Object.fromEntries(held),
    edge: nearestFace(inFrame(decks.filter((deck) => deck.slab)), mesh, trusses)
  };
}

const decksFit = ({ roads, edge }: DeckResult, bridge: FittedBridge): boolean =>
  bridge.roads.every(({ name, offM }) => {
    const { offM: off, edges, offReadings: missed } = roads[name];
    return off <= offM && (!edges || edges.fits) && !missed?.length;
  }) &&
  edge !== null &&
  edge.apartM >= EDGE_APART_M;

const word = (ok: boolean): string => (ok ? 'ok  ' : 'MISS');
const percent = (share: number): string => (100 * share).toFixed(1).padStart(6);

function print(
  results: readonly PartResult[],
  outside: ReturnType<typeof strays>,
  masks: readonly { why: string; points: number }[],
  decks: DeckResult | null,
  bridge: FittedBridge
): void {
  console.log(`${' '.repeat(50)} limit  points  model   seen  least  cells of each`);
  for (const r of results)
    console.log(
      [
        word(passes(r)),
        r.name.padEnd(45),
        `${r.limitM} m`,
        percent(r.toModel),
        percent(r.toPoints),
        percent(r.seen),
        percent(r.leastSeen),
        ` ${r.cells.join(', ')}`
      ].join(' ')
    );
  for (const { part, places, at } of outside) {
    const where = at.map((x) => x.toFixed(1)).join(', ');
    console.log(
      places
        ? `MISS ${part}: ${places} places in no box of its checks, one at ${where}`
        : `MISS ${part}: nothing of it in the box round ${where}`
    );
  }
  if (!outside.length) console.log('ok   every checked part stays in its boxes and `UNLOOKED`');
  if (decks) {
    const { roads, edge } = decks;
    for (const { name, offM, edge: range } of bridge.roads) {
      const { offM: off, u, edges, offReadings: missed } = roads[name];
      console.log(
        `${word(off <= offM)} the drawn ${name}: at most ${off.toFixed(2)} m off, at u ${u}`
      );
      if (edges && range) {
        const [left, right] = [edges.toLeft, edges.toRight].map((side) =>
          side.map((m) => m.toFixed(2)).join(' to ')
        );
        console.log(
          `${word(edges.fits)} the drawn ${name}'s edges from the axis: ${left} m to the left, ${right} m to the right, for ${range.join(' to ')}`
        );
      }
      if (missed)
        console.log(
          `${word(!missed.length)} the drawn ${name} beside its points in the scan: off ${missed.length} of them${missed.map((m) => `, ${m.offM.toFixed(2)} m at u ${m.u}`).join('')}`
        );
    }
    console.log(
      edge
        ? `${word(edge.apartM >= EDGE_APART_M)} the drawn slabs' edges: a truss face ${edge.apartM.toFixed(2)} m off, at ${edge.at.map((x) => x.toFixed(1)).join(', ')}`
        : "MISS the drawn slabs' edges: no truss face within 1 m, so none was found"
    );
  }
  console.log('\nPoints left out:');
  for (const { why, points } of masks) console.log(`  ${why}: ${points}`);
  console.log('\nIn no box of a check, by name:');
  for (const line of new Set(
    bridge.unlooked.map(({ why, parts }) => `  ${parts.join(', ')}: ${why}`)
  ))
    console.log(line);
  console.log('\nBuilt off the scan on purpose, not checked there:');
  for (const [name, why] of Object.entries(bridge.builtOff)) console.log(`  ${name}: ${why}`);
  console.log('\nNot checked:');
  for (const [name, why] of Object.entries(bridge.notChecked)) console.log(`  ${name}: ${why}`);
  if (!decks) console.log('  the drawn decks: no `--dataset` given');
}

async function main(args: readonly string[]): Promise<number> {
  const { name, dataset, json } = parse(args);
  const bridge = BRIDGES[name];
  const { checks, masks, unlooked, builtOff, notChecked, roadZ } = bridge;
  const mesh = bridge.mesh();
  const decks = dataset ? decksOf(dataset, bridge, mesh) : null;
  const points = await scanOf(name);
  const results = fit(mesh, points, checks, masks, roadZ);
  const outside = strays(mesh, checks, masks, unlooked, roadZ);
  const taken = takenOut(points, checks, masks, roadZ);
  if (json) {
    const drawn = decks && { ...decks.roads, edge: decks.edge };
    console.log(
      JSON.stringify(
        { results, outside, decks: drawn, masks: taken, builtOff, notChecked },
        null,
        2
      )
    );
  } else print(results, outside, taken, decks, bridge);
  const fits = results.every(passes) && !outside.length && (!decks || decksFit(decks, bridge));
  return fits ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
