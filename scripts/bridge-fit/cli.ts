// `npx tsx scripts/bridge-fit/cli.ts golden-gate [--dataset <dir>] [--json]`: a bridge's model
// against the laser scan, both ways, a line a check. The scan's points (400 MB) are fetched into
// scratch/bridge-fit/ on the first run and kept: needs uv. With `--dataset`, a folder that
// `npm run data:local -- <version> --out <dir>` wrote, the drawn decks are held to the model too.
// Exit 0 when all is within its limit, 1 when something is not, 2 when it cannot run. What the
// numbers mean, and what each mask is, is in
// docs/superpowers/design/2026-12-29-bridge-models/golden-gate.md, section 7.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { uvRun } from '../../pipeline/lib/lidar/python';
import { decodeDecks } from '../../src/lib/data/decks-codec';
import { goldenGate } from '../../src/lib/map/bridges/golden-gate';
import { roadZ } from '../../src/lib/map/bridges/golden-gate-sizes';
import type { BridgeMesh } from '../../src/lib/map/bridges/parts';
import { nearestFace, placed, roadOff } from './decks';
import { fit, passes, strays, takenOut, type PartResult } from './fit';
import { BUILT_OFF, CHECKS, MASKS, NOT_CHECKED, UNLOOKED } from './golden-gate';

const USAGE = 'usage: bridge-fit/cli.ts golden-gate [--dataset <dir>] [--json]';
const HERE = dirname(fileURLToPath(import.meta.url));
const SCAN = join(HERE, '../../scratch/bridge-fit/golden-gate.f32');
const STRUCTURE = 'golden-gate-bridge';
const TRUSSES = [
  'truss',
  'truss ends at S2',
  'arch truss',
  'south viaduct truss',
  'north viaduct truss'
];
const ROAD_OFF_M = 0.2;
const EDGE_APART_M = 0.29;

interface DeckResult {
  road: { offM: number; u: number };
  edge: ReturnType<typeof nearestFace>;
}

function parse(args: readonly string[]): {
  dataset: string | null;
  json: boolean;
} {
  const [bridge, ...rest] = args;
  if (bridge !== 'golden-gate') throw new Error(USAGE);
  let dataset: string | null = null;
  let json = false;
  for (let i = 0; i < rest.length; i++)
    if (rest[i] === '--json') json = true;
    else if (rest[i] === '--dataset' && rest[i + 1]) dataset = resolve(rest[++i]);
    else throw new Error(USAGE);
  return { dataset, json };
}

async function scan(): Promise<Float32Array> {
  if (!existsSync(SCAN)) {
    mkdirSync(dirname(SCAN), { recursive: true });
    const { code, stderr } = await uvRun(['python', '-I', join(HERE, 'points.py'), SCAN]);
    if (code !== 0) throw new Error(`the scan could not be fetched: ${stderr}`);
  }
  const bytes = readFileSync(SCAN);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

/** The drawn decks of a dataset kept in a folder, against the model. */
function decksOf(dataset: string, mesh: BridgeMesh): DeckResult {
  const decks = decodeDecks(inflateRawSync(readFileSync(join(dataset, 'decks.bin')))).filter(
    (deck) => deck.structure === STRUCTURE
  );
  const carriageways = decks.filter((deck) => deck.paint === 'highway');
  if (carriageways.length !== 2)
    throw new Error(`${STRUCTURE} has ${carriageways.length} carriageways in ${dataset}, not 2`);
  return {
    road: roadOff(carriageways.map(placed), roadZ, [-1300, 1300], 10),
    edge: nearestFace(decks.filter((deck) => deck.slab).map(placed), mesh, TRUSSES)
  };
}

const deckFits = ({ road, edge }: DeckResult): boolean =>
  road.offM <= ROAD_OFF_M && edge !== null && edge.apartM >= EDGE_APART_M;

const word = (ok: boolean): string => (ok ? 'ok  ' : 'MISS');
const percent = (share: number): string => (100 * share).toFixed(1).padStart(6);

function print(
  results: readonly PartResult[],
  outside: ReturnType<typeof strays>,
  masks: readonly { why: string; points: number }[],
  decks: DeckResult | null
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
  for (const { part, places, at } of outside)
    console.log(
      `MISS ${part}: ${places} places in no box of its checks, one at ${at.map((x) => x.toFixed(1)).join(', ')}`
    );
  if (!outside.length) console.log('ok   every checked part stays in its boxes and `UNLOOKED`');
  if (decks) {
    const { road, edge } = decks;
    console.log(
      `${word(road.offM <= ROAD_OFF_M)} the drawn road: at most ${road.offM.toFixed(2)} m off, at u ${road.u}`
    );
    console.log(
      edge
        ? `${word(edge.apartM >= EDGE_APART_M)} the drawn slabs' edges: a truss face ${edge.apartM.toFixed(2)} m off, at ${edge.at.map((x) => x.toFixed(1)).join(', ')}`
        : "MISS the drawn slabs' edges: no truss face within 1 m, so none was found"
    );
  }
  console.log('\nPoints left out:');
  for (const { why, points } of masks) console.log(`  ${why}: ${points}`);
  console.log('\nIn no box of a check, by name:');
  for (const line of new Set(UNLOOKED.map(({ why, parts }) => `  ${parts.join(', ')}: ${why}`)))
    console.log(line);
  console.log('\nBuilt off the scan on purpose, not checked there:');
  for (const [name, why] of Object.entries(BUILT_OFF)) console.log(`  ${name}: ${why}`);
  console.log('\nNot checked:');
  for (const [name, why] of Object.entries(NOT_CHECKED)) console.log(`  ${name}: ${why}`);
}

async function main(args: readonly string[]): Promise<number> {
  const { dataset, json } = parse(args);
  const mesh = goldenGate();
  const decks = dataset ? decksOf(dataset, mesh) : null;
  const points = await scan();
  const results = fit(mesh, points, CHECKS, MASKS, roadZ);
  const outside = strays(mesh, CHECKS, MASKS, UNLOOKED, roadZ);
  const masks = takenOut(points, CHECKS, MASKS, roadZ);
  if (json)
    console.log(
      JSON.stringify(
        { results, outside, decks, masks, builtOff: BUILT_OFF, notChecked: NOT_CHECKED },
        null,
        2
      )
    );
  else print(results, outside, masks, decks);
  const fits = results.every(passes) && !outside.length && (!decks || deckFits(decks));
  return fits ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
