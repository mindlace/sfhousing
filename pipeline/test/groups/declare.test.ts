import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GROUPS, SHARED, type Declaration } from '../../groups/declare';
import { groupFiles } from '../../lib/group-key';
import { treeReader } from '../../lib/import-closure';
import { SQL_FILES } from '../../lib/sql';
import { PROJECT_SOURCE_IDS } from '../../project-records/types';
import { censusTableOf } from '../../census-config';
import { SOURCE_IDS } from '../../sources/normalise';
import { SIMULATION_SOURCE_IDS } from '../../sources/normalise-simulation';
import { GTFS_ARCHIVES, GTFS_IDS } from '../../transit-config';
import { runtimeModules } from '../helpers/import-walk';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const ALL: [string, Declaration][] = [['shared', SHARED], ...Object.entries(GROUPS)];
const { simulation, map } = GROUPS;
const lockIds = (
  JSON.parse(readFileSync(join(REPO_ROOT, 'pipeline/sources.lock.json'), 'utf8')) as {
    sources: { id: string }[];
  }
).sources.map((s) => s.id);

describe('what each group declares', () => {
  it.each(ALL)('%s names files that are there, each once', (_, d) => {
    for (const list of [d.entries, d.sources, d.files, d.tables])
      expect(list).toEqual([...new Set(list)]);
    // A folder would count in the key as a file that is not there.
    for (const f of [...d.entries, ...d.files]) {
      const file = join(REPO_ROOT, f);
      expect(existsSync(file) && statSync(file).isFile(), f).toBe(true);
    }
  });

  it('every SQL file is declared, and each by one part only', () => {
    const sqlOf = (d: Declaration) => d.files.filter((f) => f.endsWith('.sql'));
    expect(sqlOf(SHARED)).toEqual(SQL_FILES.map((f) => `pipeline/sql/${f}`));
    const there = readdirSync(join(REPO_ROOT, 'pipeline/sql')).map((f) => `pipeline/sql/${f}`);
    expect(ALL.flatMap(([, d]) => sqlOf(d)).sort()).toEqual(there.sort());
  });

  it('the sources are the ones the source modules list, census and archives whole', () => {
    // Only the boxes step reads the building parts, and only the outlines step the footprints.
    const others = ['datasf-footprints', 'overture-building-parts'];
    expect([...SHARED.sources].sort()).toEqual(
      ['building-outlines', ...SOURCE_IDS.filter((id) => !others.includes(id))].sort()
    );
    expect(simulation.sources).toEqual(
      expect.arrayContaining([
        ...SIMULATION_SOURCE_IDS,
        ...PROJECT_SOURCE_IDS,
        ...GTFS_IDS,
        ...GTFS_ARCHIVES.map((a) => a.lockId),
        ...lockIds.filter((id) => censusTableOf(id))
      ])
    );
  });

  it('every locked source is declared, but for the ones no step of the build reads', () => {
    const declared = new Set(ALL.flatMap(([, d]) => d.sources));
    expect(lockIds.filter((id) => !declared.has(id))).toEqual([
      'building-roof-fits',
      'datasf-addresses',
      'datasf-footprints',
      'overture-building-parts',
      'usgs-3dep-13'
    ]);
  });

  it("the house fronts are the map's alone", () => {
    expect(ALL.filter(([, d]) => d.sources.includes('building-fronts')).map(([n]) => n)).toEqual([
      'map'
    ]);
  });

  it('only the map runs tippecanoe', () => {
    expect([SHARED.tools, simulation.tools, map.tools]).toEqual([[], [], ['tippecanoe']]);
  });
});

describe('what the parts import', () => {
  const reached = (entries: readonly string[]) => [
    ...runtimeModules(REPO_ROOT, entries, () => true)
  ];

  it("neither group reaches the other's entry, nor the build", () => {
    const strangers = (d: Declaration) =>
      reached(d.entries).filter((m) =>
        /^pipeline\/(groups\/(shared|simulation|map)|steps\/build|cli)\.ts$/.test(m)
      );
    expect(strangers(SHARED)).toEqual(['pipeline/groups/shared.ts']);
    expect(strangers(simulation)).toEqual(['pipeline/groups/simulation.ts']);
    expect(strangers(map)).toEqual(['pipeline/groups/map.ts']);
  });

  it('nothing of the decks, the roads they come from or the ground is in the simulation’s key', () => {
    const read = treeReader(REPO_ROOT);
    const drawn = /deck|overture-roads|structures|ground|terrain/;
    expect(groupFiles(REPO_ROOT, 'simulation', read).filter((f) => drawn.test(f))).toEqual([]);
    expect(groupFiles(REPO_ROOT, 'map', read)).toEqual(
      expect.arrayContaining(['pipeline/steps/deck-files.ts', 'src/lib/data/decks-codec.ts'])
    );
    const sources = [...SHARED.sources, ...simulation.sources];
    expect(sources.filter((id) => drawn.test(id))).toEqual([]);
  });

  it('each part reaches its own declaration and no other', () => {
    const declarations = (d: Declaration) =>
      reached(d.entries).filter((m) => m.startsWith('pipeline/groups/declare'));
    expect(declarations(SHARED)).toEqual(['pipeline/groups/declare/shared.ts']);
    expect(declarations(simulation)).toEqual(['pipeline/groups/declare/simulation.ts']);
    expect(declarations(map)).toEqual(['pipeline/groups/declare/map.ts']);
  });
});
