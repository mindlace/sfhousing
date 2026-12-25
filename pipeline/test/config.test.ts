import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as config from '../config';
import * as map from '../config/map';
import * as publish from '../config/publish';
import * as shared from '../config/shared';
import * as simulation from '../config/simulation';
import { runtimeModules } from './helpers/import-walk';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const PARTS = { shared, simulation, map, publish };

describe('pipeline settings', () => {
  it('config.ts re-exports every setting', () => {
    const settings = Object.assign({}, ...Object.values(PARTS));
    expect({ ...config }).toEqual(settings);
    for (const [name, value] of Object.entries(settings))
      expect(config[name as keyof typeof config], name).toBe(value);
  });

  it('no two parts hold a setting of the same name', () => {
    const names = Object.values(PARTS).flatMap((p) => Object.keys(p));
    expect(names).toHaveLength(new Set(names).size);
  });

  it('each group has its own SQL variables, beside the shared ones', () => {
    expect(Object.keys(simulation.SIMULATION_SQL_VARS)).toEqual(['tod_half_m']);
    expect(Object.keys(map.MAP_SQL_VARS)).toEqual(['render_min_piece_m2']);
    expect(shared.SHARED_SQL_VARS).toHaveProperty('min_piece_m2', 2);
    expect(shared.SHARED_SQL_VARS).not.toHaveProperty('tod_half_m');
    expect(shared.SHARED_SQL_VARS).not.toHaveProperty('render_min_piece_m2');
  });

  it('each tool is pinned beside what runs it', () => {
    expect(Object.keys(shared.SHARED_TOOL_VERSIONS)).toEqual(['duckdb', 'node']);
    expect(Object.keys(map.MAP_TOOL_VERSIONS)).toEqual(['tippecanoe', 'pmtiles']);
    expect(publish.TOOL_VERSIONS).toEqual({
      ...shared.SHARED_TOOL_VERSIONS,
      ...map.MAP_TOOL_VERSIONS
    });
  });

  it("the invariant profiles are the groups' and the checks' profiles merged", () => {
    const merged = (mode: 'live' | 'fixture') => ({
      ...simulation.SIMULATION_PROFILE[mode],
      ...map.MAP_PROFILE[mode],
      ...publish.CHECK_PROFILE[mode]
    });
    expect(config.LIVE_PROFILE).toEqual(merged('live'));
    expect(config.FIXTURE_PROFILE).toEqual(merged('fixture'));
    expect(Object.keys(simulation.SIMULATION_PROFILE.live).sort()).toEqual([
      'hiNet',
      'pipelineCoverageMin',
      'rhnaTotalTol',
      'rhnaYearTol'
    ]);
    expect(Object.keys(map.MAP_PROFILE.live)).toEqual(['meshTileMaxBytes']);
  });

  it('the settings files the enrichment paths name are under pipeline/', () => {
    expect(shared.FREEWAY_LAND_JSON.live).toBe(
      join(REPO_ROOT, 'pipeline/enrichment/freeway-land.json')
    );
  });
});

describe('what the groups import', () => {
  /** The steps of each group, as build.ts calls them. */
  const STEPS = {
    simulation: ['chunks', 'scenario', 'projects', 'options', 'transit', 'cars', 'calibration'],
    map: ['render-boxes', 'tiles', 'mesh-tiles', 'ground-files']
  };
  const reached = (names: string[]): string[] => [
    ...runtimeModules(
      REPO_ROOT,
      names.map((n) => `pipeline/steps/${n}.ts`),
      () => true
    )
  ];
  const simulationModules = reached([...STEPS.simulation, 'policy']);
  const mapModules = reached(STEPS.map);

  it("neither group reaches the other's settings, the checks, publishing or config.ts", () => {
    const strangers = (modules: string[], other: string) =>
      modules.filter(
        (m) =>
          m === `pipeline/config/${other}.ts` ||
          /^pipeline\/(config\.ts|config\/publish\.ts|steps\/check)/.test(m)
      );
    expect(simulationModules).toContain('pipeline/config/shared.ts');
    expect(strangers(simulationModules, 'map')).toEqual([]);
    expect(mapModules).toContain('pipeline/config/map.ts');
    expect(strangers(mapModules, 'simulation')).toEqual([]);
  });

  it('loading the shared tables reaches no quality rule and no group settings', () => {
    const modules = [
      ...runtimeModules(
        REPO_ROOT,
        ['pipeline/lib/sql.ts', 'pipeline/sources/normalise.ts'],
        () => true
      )
    ];
    expect(modules).toContain('pipeline/lib/quality-tables.ts');
    expect(
      modules.filter((m) => /quality\.ts|quality-rules|census|config\/(sim|map|pub)/.test(m))
    ).toEqual([]);
  });

  it('loading the shared tables reaches no source only the simulation reads, and no fetch', () => {
    const shared = [
      ...runtimeModules(REPO_ROOT, ['pipeline/sources/normalise.ts'], () => true),
      ...mapModules
    ];
    expect(
      shared.filter((m) => /sources\/(sfbos|normalise-simulation|datasf)|sb79/.test(m))
    ).toEqual([]);
  });
});
