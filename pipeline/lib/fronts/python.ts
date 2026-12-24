// Runs the guess model (pipeline/fronts-model, a uv project of its own): likelihoods come from
// Python, and what is made of them is decided here in TypeScript. The fronts command only: build
// and the tests never need Python.
import { createReadStream, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { FRONT_TYPES } from '../../fronts-config.js';
import { run as realRun, type RunResult } from '../exec.js';
import { trainingType, type House } from './houses.js';

/** The uv project: pyproject.toml, uv.lock and the fronts_model package. */
export const FRONTS_MODEL_PROJECT = path.join(import.meta.dirname, '..', '..', 'fronts-model');

/** The project's virtualenv, under pipeline/.cache, which the code hash leaves out. */
export const FRONTS_MODEL_VENV = path.join(
  import.meta.dirname,
  '..',
  '..',
  '.cache',
  'fronts-venv'
);

/**
 * `uv run --project FRONTS_MODEL_PROJECT --frozen <args>`, with no __pycache__ written under
 * pipeline/, and on one thread so that sums do not depend on the machine's cores. A copy of `uvRun`
 * (lib/lidar/python.ts) and not a shared helper: that file is in the code hashes of the boxes and
 * roofs, so an edit there would make both artifacts stale.
 */
export function frontsRun(
  args: string[],
  deps: { run: typeof realRun } = { run: realRun }
): Promise<RunResult> {
  return deps.run('uv', ['run', '--project', FRONTS_MODEL_PROJECT, '--frozen', ...args], {
    env: {
      UV_PROJECT_ENVIRONMENT: FRONTS_MODEL_VENV,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONPATH: FRONTS_MODEL_PROJECT,
      OMP_NUM_THREADS: '1'
    }
  });
}

interface Deps {
  run(args: string[]): Promise<RunResult>;
}

type Cell = string | number | boolean | null | undefined;

/** The model's columns (fronts_model/features.py says what each is), from a house and its type. */
const COLUMNS: Record<string, (h: House, type: string | null) => Cell> = {
  bid: (h) => h.bid,
  block: (h) => h.block,
  x: (h) => h.x,
  y: (h) => h.y,
  year: (h) => h.year,
  width: (h) => h.widthM,
  setback: (h) => h.setbackM,
  use: (h) => h.useCode,
  units: (h) => h.units,
  roof: (h) => h.roofM,
  top: (h) => h.topM,
  pitched: (h) => h.pitchedShare,
  area: (h) => h.areaM2,
  read: (h) => (h.reading ? trainingType(h) : null),
  type: (_, type) => type,
  floors: (h) => h.reading?.floors,
  roofEdge: (h) => h.reading?.roof,
  bay: (h) => h.reading?.bay,
  bays: (h) => h.reading?.bays,
  doorSide: (h) => h.reading?.doorSide,
  doorLevel: (h) => h.reading?.doorLevel,
  entry: (h) => h.reading?.entry,
  stair: (h) => h.reading?.stair,
  garage: (h) => h.reading?.garage,
  shop: (h) => h.reading?.shop,
  overhang: (h) => h.reading?.overhang,
  tone: (h) => h.reading?.tone
};

/** No cell holds a comma or a quote: ids, codes and numbers only. */
function cellText(value: Cell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'y' : 'n';
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new Error(`fronts: ${value} is no fact of a house`);
  return String(value);
}

/** Runs a command of the model on the houses and yields the lines of its answer. */
async function* answers(
  command: 'types' | 'fields',
  houses: House[],
  typeOf: (h: House) => string | null,
  work: string,
  deps: Deps
): AsyncGenerator<unknown> {
  const [csv, out] = [path.join(work, `${command}.csv`), path.join(work, `${command}.jsonl`)];
  const lines = houses.map((h) => {
    const type = typeOf(h);
    return Object.values(COLUMNS)
      .map((of) => cellText(of(h, type)))
      .join(',');
  });
  writeFileSync(csv, [Object.keys(COLUMNS).join(','), ...lines, ''].join('\n'));
  const args = ['python', '-m', 'fronts_model', command, '--houses', csv, '--out', out];
  const r = await deps.run(args);
  if (r.code !== 0)
    throw new Error(`fronts_model ${command} failed (exit ${r.code}): ${r.stderr.trim()}`);
  for await (const line of createInterface({ input: createReadStream(out), crlfDelay: Infinity }))
    yield JSON.parse(line);
}

/** Likelihoods in the order of `types`, each row summing to 1. */
export interface TypeLikelihoods {
  /** FRONT_TYPES, then OT, which a reading can be and a front cannot. */
  types: string[];
  unread: Map<string, Float64Array>;
  /** For every read house, from a model and neighbours that never saw its block. */
  heldOut: Map<string, Float64Array>;
}

/** Asks the model for the likelihood of each type for each house. Its files go in `work`. */
export async function guessTypes(
  houses: House[],
  work: string,
  deps: Deps = { run: frontsRun }
): Promise<TypeLikelihoods> {
  const got: TypeLikelihoods = {
    types: [...FRONT_TYPES, 'OT'],
    unread: new Map(),
    heldOut: new Map()
  };
  for await (const line of answers('types', houses, () => null, work, deps)) {
    const row = line as { types: string[] } | { bid: string; heldOut: boolean; p: number[] };
    if ('types' in row) {
      if (row.types.join() !== got.types.join())
        throw new Error(`fronts_model answers for ${row.types.join()}, not FRONT_TYPES and OT`);
    } else (row.heldOut ? got.heldOut : got.unread).set(row.bid, Float64Array.from(row.p));
  }
  whole('types', got.unread.size + got.heldOut.size, houses);
  return got;
}

/** Likeliest first, a list a field, given the type each house was drawn. */
export type FieldGuess = {
  [
    K in
      | 'floors'
      | 'roof'
      | 'bay'
      | 'bays'
      | 'doorSide'
      | 'doorLevel'
      | 'entry'
      | 'stair'
      | 'garage'
      | 'shop'
      | 'overhang'
      | 'tone'
  ]: [string, number][];
};

/**
 * Asks the model what the front of each house holds, given its type (`types`, for every house, read
 * ones included). Values are the records' as text; `shop` and `overhang` are `y` or `n`.
 */
export async function guessFields(
  houses: House[],
  types: Map<string, string>,
  work: string,
  deps: Deps = { run: frontsRun }
): Promise<Map<string, FieldGuess>> {
  const typeOf = (h: House): string => {
    const type = types.get(h.bid);
    if (type === undefined) throw new Error(`fronts: ${h.bid} has no type`);
    return type;
  };
  const got = new Map<string, FieldGuess>();
  for await (const line of answers('fields', houses, typeOf, work, deps)) {
    const { bid, ...guess } = line as { bid: string } & FieldGuess;
    got.set(bid, guess);
  }
  whole('fields', got.size, houses);
  return got;
}

function whole(command: string, answered: number, houses: House[]): void {
  if (answered !== houses.length)
    throw new Error(`fronts_model ${command} answered for ${answered} of ${houses.length} houses`);
}
