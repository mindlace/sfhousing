import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GROUPS, SHARED } from '../groups/declare';
import type { GroupName } from '../groups/declare/types';
import { groupKey } from '../lib/group-key';
import { importClosure, treeReader, type ReadFile } from '../lib/import-closure';
import { canonicalJson, readLock, type Lock } from '../lib/lock';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const lock = readLock(join(REPO_ROOT, 'pipeline/sources.lock.json'));
const tree = treeReader(REPO_ROOT);
const anyShape = readdirSync(join(REPO_ROOT, 'pipeline/towers')).filter((f) =>
  f.endsWith('.json')
)[0];

const keysOf = (l: Lock = lock, read: ReadFile = tree) => ({
  simulation: groupKey(REPO_ROOT, 'simulation', l, read).key,
  map: groupKey(REPO_ROOT, 'map', l, read).key
});
const today = keysOf();
/** Which keys differ from today's: [simulation, map]. */
const moved = (keys: Record<GroupName, string>) => [
  keys.simulation !== today.simulation,
  keys.map !== today.map
];
/** The tree with one file's text put through `edit`; the file must be there and the text change. */
function edited(file: string, edit: (text: string) => string): ReadFile {
  const text = readFileSync(join(REPO_ROOT, file), 'utf8');
  if (edit(text) === text) throw new Error(`the edit leaves ${file} as it is`);
  return (path) => (path === file ? edit(text) : tree(path));
}
function lockWith(id: string, change: Partial<Lock['sources'][number]>): Lock {
  if (!lock.sources.some((s) => s.id === id)) throw new Error(`no source ${id}`);
  return { sources: lock.sources.map((s) => (s.id === id ? { ...s, ...change } : s)) };
}

describe('groupKey', () => {
  it.each([
    ['pipeline/steps/mesh-tiles.ts', false, true],
    ['pipeline/steps/calibration.ts', true, false],
    ['pipeline/steps/options-worker.ts', true, false],
    ['pipeline/enrichment/funding.json', true, false],
    ['pipeline/sql/77_low_export.sql', false, true],
    ['pipeline/sql/60_attributes.sql', true, true],
    ['pipeline/lib/duck.ts', true, true],
    ['pipeline/groups/declare/shared.ts', true, true],
    ['pipeline/groups/declare/simulation.ts', true, false],
    ['pipeline/groups/declare/map.ts', false, true],
    ['pipeline/groups/declare.ts', false, false],
    ['pipeline/cli.ts', false, false],
    ['pipeline/steps/build.ts', false, false],
    ['pipeline/steps/upload.ts', false, false],
    ['pipeline/steps/check.ts', false, false],
    [`pipeline/towers/${anyShape}`, false, false],
    // it reaches the map through the lock's building-fronts entry
    ['pipeline/fronts/guess-model.json', false, false],
    // the house fronts: what the map runs of them is its own, and no command's code is in a key
    ['pipeline/steps/front-tile-checks.ts', false, true],
    ['pipeline/lib/fronts/artifact.ts', false, true],
    ['pipeline/lib/front-kit/blob.ts', false, true],
    ['pipeline/front-kit-config.ts', false, true],
    ['pipeline/fronts-config.ts', false, true],
    ['src/lib/data/front-faces.ts', false, true],
    ['pipeline/lib/front-kit/house.ts', false, false],
    ['pipeline/lib/fronts/rules.ts', false, false],
    ['pipeline/fronts/readings.tsv', false, false],
    ['pipeline/sources/normalise-addresses.ts', false, false]
  ])('an edit of %s moves the simulation: %s, the map: %s', (file, simulation, map) => {
    expect(
      moved(
        keysOf(
          lock,
          edited(file, (text) => `${text}\n`)
        )
      )
    ).toEqual([simulation, map]);
  });

  it.each([
    ['building-solids', false, true],
    ['datasf-permits-named', true, false],
    ['datasf-assessor-roll', true, true]
  ])('any change of the %s entry moves the simulation: %s, the map: %s', (id, simulation, map) => {
    for (const change of [
      { files: [] },
      { retrievedAt: '2020-01-01T00:00:00.000Z' },
      { upstreamVersion: 'another' }
    ])
      expect(moved(keysOf(lockWith(id, change)))).toEqual([simulation, map]);
  });

  it('the fronts and the solids made with them move the map only, when they come and change', () => {
    const entry = (id: string, code: string): Lock['sources'][number] => ({
      id,
      files: [],
      retrievedAt: '2026-12-25T00:00:00.000Z',
      upstreamVersion: `code=${code}`,
      rowCount: 1,
      license: 'ODbL-1.0',
      homepage: ''
    });
    const withFronts = (code: string): Lock => ({
      sources: [
        ...lock.sources.filter((s) => !['building-fronts', 'building-solids'].includes(s.id)),
        entry('building-fronts', code),
        entry('building-solids', 'one')
      ]
    });
    const [one, two] = [keysOf(withFronts('one')), keysOf(withFronts('two'))];
    expect(moved(one)).toEqual([false, true]);
    expect(two.simulation).toBe(one.simulation);
    expect(two.map).not.toBe(one.map);
  });

  it('the address list, which only the fronts command reads, moves no key', () => {
    const sources = lock.sources.filter((s) => s.id !== 'datasf-addresses');
    expect(sources.length).toBe(lock.sources.length - 1);
    expect(moved(keysOf({ sources }))).toEqual([false, false]);
  });

  it('the tippecanoe pin moves the map only', () => {
    const pin = edited('pipeline/config/map.ts', (t) =>
      t.replace(/tippecanoe: '[^']+'/, "tippecanoe: '0.0.1'")
    );
    expect(moved(keysOf(lock, pin))).toEqual([false, true]);
  });

  it.each([
    ['simulation', 'SIMULATION_REVISION', [true, false]],
    ['map', 'MAP_REVISION', [false, true]]
  ])("raising the %s's revision moves its key only", (group, name, expected) => {
    const raised = edited(`pipeline/config/${group}.ts`, (t) =>
      t.replace(`export const ${name} = 1;`, `export const ${name} = 2;`)
    );
    expect(moved(keysOf(lock, raised))).toEqual(expected);
  });

  it('an optional file that appears moves the key', () => {
    const file = 'pipeline/enrichment/market.json';
    const without: ReadFile = (path) => (path === file ? null : tree(path));
    const { key, files } = groupKey(REPO_ROOT, 'simulation', lock, without);
    expect(key).not.toBe(today.simulation);
    expect(files).toContain(file);
  });

  it('a source that leaves the lock moves the key', () => {
    const sources = lock.sources.filter((s) => s.id !== 'dgs-ccci');
    expect(moved(keysOf({ sources }))).toEqual([true, false]);
  });

  it('neither the order of the lock nor of an entry moves a key', () => {
    const sources = [...lock.sources].reverse().map((s) => ({
      ...Object.fromEntries(Object.entries(s).reverse())
    }));
    expect(moved(keysOf({ sources } as Lock))).toEqual([false, false]);
  });

  it('is 16 hex of the sha256 of its sources, files and tools', () => {
    const { key, files } = groupKey(REPO_ROOT, 'map', lock);
    const ids = new Set([...SHARED.sources, ...GROUPS.map.sources]);
    const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
    const body = {
      form: 1,
      group: 'map',
      sources: lock.sources.filter((s) => ids.has(s.id)),
      files: files.map((f) => [f, sha256(readFileSync(join(REPO_ROOT, f)))]),
      tools: { tippecanoe: '2.79.0' }
    };
    expect(key).toBe(sha256(canonicalJson(body)).slice(0, 16));
    expect(files).toEqual([...new Set(files)].sort());
    for (const f of GROUPS.map.files) expect(files).toContain(f);
  });

  it('no file but the listed ones is in both closures and not in Shared', () => {
    const closure = (entries: readonly string[]) => importClosure(REPO_ROOT, entries, tree);
    const shared = closure(SHARED.entries);
    const map = closure(GROUPS.map.entries);
    const both = closure(GROUPS.simulation.entries).filter(
      (f) => map.includes(f) && !shared.includes(f)
    );
    expect(both).toEqual([
      // How a source module stores what it fetches: the map reads its roads through one.
      'pipeline/lib/atomic.ts',
      'pipeline/lib/raw.ts',
      'src/lib/data/column-file.ts',
      'src/lib/generator/poly.ts',
      'src/lib/generator/seed.ts'
    ]);
  });
});
