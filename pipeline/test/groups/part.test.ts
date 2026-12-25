import { describe, expect, it } from 'vitest';
import { mergeParts, type MapPart, type SharedPart, type SimulationPart } from '../../groups/part';
import { BuildError } from '../../lib/build-error';

const shared: SharedPart = {
  counts: { 'parcels.emitted': 25 },
  warnings: ['shared: one lot has no block'],
  timings: { sql: 5 }
};
const simulation: SimulationPart = {
  counts: { ...shared.counts, 'units.total': 74 },
  warnings: [...shared.warnings, 'projects: one stale row'],
  sharedWarnings: 1,
  timings: { scenario: 7 },
  chunks: [],
  reencodeIdentical: true,
  checks: [],
  wrote: { transit: true, scenarios: true, policy: true, options: true, cars: true }
};
const map: MapPart = {
  counts: { ...shared.counts, 'ground.tiles': 18 },
  warnings: [...shared.warnings, 'far-lot.json: the tower is not drawn'],
  sharedWarnings: 1,
  timings: { tiles: 9 },
  overtureContrib: [{ dataset: 'OpenStreetMap', n: 3 }],
  wrote: { meshTiles: true, ground: true }
};

describe('mergeParts', () => {
  it('merges the parts of a split build', () => {
    expect(mergeParts(simulation, map)).toEqual({
      counts: { 'parcels.emitted': 25, 'units.total': 74, 'ground.tiles': 18 },
      warnings: [
        'shared: one lot has no block',
        'projects: one stale row',
        'far-lot.json: the tower is not drawn'
      ],
      timings: { scenario: 7, tiles: 9 }
    });
  });

  it("keeps a map warning in the same words as the simulation's own", () => {
    const own = 'one file was not read';
    const both = mergeParts(
      { ...simulation, warnings: [...shared.warnings, own] },
      { ...map, warnings: [...shared.warnings, own] }
    );
    expect(both.warnings).toEqual([...shared.warnings, own, own]);
  });

  it('refuses a count with two values', () => {
    const other = { ...map, counts: { ...map.counts, 'parcels.emitted': 24 } };
    const merge = () => mergeParts(simulation, other);
    expect(merge).toThrow(BuildError);
    expect(merge).toThrow(/parcels\.emitted.*25.*24/);
  });
});
