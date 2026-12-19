import { beforeAll, describe, expect, it } from 'vitest';
import { simplifyToDetail, solidsToMassing, STORY_M } from '../geom/massing';
import { meshOfPrisms, toModelSpace, triangleCount } from '../mesh/make';
import { meshSolids } from '../mesh/flatten';
import { STRATEGIES } from '../strategies/registry';
import type { Strategy } from '../strategies/types';
import { sampleWithCopies, syntheticPopulation } from '../test/fixtures';
import { homesWanted } from './fitted';
import { foldsFor, runStrategy } from './run';
import { reportMarkdown } from './report';
import { HEAVY_TRIANGLES, scoreRun } from './score';
import { fnv1a32 } from '../../src/lib/generator/seed';

const pop = syntheticPopulation();

/** A box on the lot's outline as a mesh in model space, with a description. */
const boxMesh: Strategy = {
  id: 'box-mesh',
  name: 'box-mesh',
  version: 1,
  run: ({ lot }) => ({
    solids: [],
    sources: [],
    mesh: toModelSpace(
      meshOfPrisms([{ rings: [lot.outer], bottomM: 0, topM: 3 * STORY_M, partIndex: 0 }]),
      lot
    ),
    description: { lot: lot.id }
  })
};

describe('a strategy that returns a mesh', () => {
  it('is judged on the mesh flattened, with its triangles and description kept and no mesh', () => {
    const run = runStrategy(pop, boxMesh, 0, { groups: [0] });
    const byId = new Map(pop.buildings.map((b) => [b.id, b]));
    expect(run.lots.length).toBeGreaterThan(0);
    for (const lot of run.lots) {
      const b = byId.get(lot.lotId)!;
      const mesh = boxMesh.run({
        lot: b.lot,
        homes: lot.homes,
        seed: 0,
        library: foldsFor(pop)[0].library
      })!.mesh!;
      expect(lot.error, lot.lotId).toBeNull();
      expect(lot.invalidReason, lot.lotId).toBeNull();
      expect(lot.output!.solids).toEqual(meshSolids(mesh, b.lot));
      expect(lot.output!.solids.length).toBeGreaterThan(0);
      expect(lot.triangles).toBe(triangleCount(mesh));
      expect(lot.description).toEqual({ lot: lot.lotId });
      expect(lot.massing).not.toBeNull();
    }
    const text = JSON.stringify(run);
    expect(text).not.toContain('positions');
    expect(text).not.toContain('"mesh"');
  });

  it('counts a mesh that flattens to nothing as nothing, keeping its triangles', () => {
    const empty: Strategy = {
      id: 'empty-mesh',
      name: 'empty-mesh',
      version: 1,
      run: () => ({
        solids: [],
        sources: [],
        mesh: {
          positions: new Float32Array(),
          normals: new Float32Array(),
          indices: new Uint16Array()
        }
      })
    };
    const run = runStrategy(pop, empty, 0, { groups: [0] });
    expect(run.lots.every((lot) => lot.output === null && lot.triangles === 0)).toBe(true);
  });

  it('leaves a lot of a strategy with no mesh without the mesh keys', () => {
    const plain: Strategy = {
      id: 'plain',
      name: 'plain',
      version: 1,
      run: ({ lot }) => ({
        solids: [{ ring: lot.outer, bottomM: 0, topM: STORY_M, stories: 1 }],
        sources: []
      })
    };
    const run = runStrategy(pop, plain, 0, { groups: [0] });
    expect(
      run.lots.every((l) => !('triangles' in l) && !('description' in l) && !('openEdges' in l))
    ).toBe(true);
    expect(scoreRun(pop, { ...run, groups: [0] }).guards.triangles).toBeNull();
  });
});

/** A mesh of one box with its top face missing: open edges all round the top. */
const openMesh: Strategy = {
  id: 'open-mesh',
  name: 'open-mesh',
  version: 1,
  run: (input) => {
    const whole = boxMesh.run(input)!.mesh!;
    const keep: number[] = [];
    for (let t = 0; t < whole.indices.length; t += 3) {
      const z = [0, 1, 2].map((k) => whole.positions[whole.indices[t + k] * 3 + 2]);
      const top = z.every((v) => v === z[0]) && z[0] > 1;
      if (!top) keep.push(whole.indices[t], whole.indices[t + 1], whole.indices[t + 2]);
    }
    return {
      solids: [],
      sources: [],
      mesh: { ...whole, indices: Uint32Array.from(keep) }
    };
  }
};

describe('mesh faults', () => {
  it('records each lot’s open and pinched edges, none for a closed box', () => {
    const closed = runStrategy(pop, boxMesh, 0, { groups: [0] });
    expect(closed.lots.every((l) => l.openEdges === 0 && l.pinchedEdges === 0)).toBe(true);
    const open = runStrategy(pop, openMesh, 0, { groups: [0] });
    expect(open.lots.every((l) => l.openEdges! > 0)).toBe(true);
    const guards = scoreRun(pop, closed).guards.triangles!;
    expect(guards.open).toBe(0);
    const five = open.lots.map((l, k) => (k < 5 ? l : { ...l, openEdges: 0 }));
    expect(scoreRun(pop, { ...open, lots: five }).guards.triangles!.open).toBe(5);
  });

  it('prints the open count on the Triangles line and never makes a strategy unfit by it', () => {
    const score = scoreRun(pop, runStrategy(pop, openMesh, 0, { groups: [0] }));
    expect(reportMarkdown([score], pop)).toMatch(/Triangles of open-mesh: .*, \d+ open\./);
    expect(score.unfit.join()).not.toMatch(/open/);
  });

  it('counts a flatten that throws as invalid, not as the strategy’s error', () => {
    const broken: Strategy = {
      id: 'broken-mesh',
      name: 'broken-mesh',
      version: 1,
      run: () => ({
        solids: [],
        sources: [],
        mesh: {
          get positions(): Float32Array {
            throw new Error('odd mesh');
          },
          normals: new Float32Array(9),
          indices: new Uint16Array([0, 1, 2])
        }
      })
    };
    const run = runStrategy(pop, broken, 0, { groups: [0] });
    for (const lot of run.lots) {
      expect(lot.error).toBeNull();
      expect(lot.invalidReason).not.toBeNull();
    }
    expect(scoreRun(pop, run).guards.judgeFailures).toBe(run.lots.length);
  });

  it('marks a lot invalid when it gives a mesh and solids both', () => {
    const both: Strategy = {
      id: 'both',
      name: 'both',
      version: 1,
      run: (input) => ({
        ...boxMesh.run(input)!,
        solids: [{ ring: input.lot.outer, bottomM: 0, topM: STORY_M, stories: 1 }]
      })
    };
    const run = runStrategy(pop, both, 0, { groups: [0] });
    expect(run.lots.every((l) => l.invalidReason === 'a mesh and solids both given')).toBe(true);
    expect(run.lots.every((l) => l.error === null)).toBe(true);
  });

  it('keeps a plain output’s description once, on the lot', () => {
    const described: Strategy = {
      id: 'described',
      name: 'described',
      version: 1,
      run: ({ lot }) => ({
        solids: [{ ring: lot.outer, bottomM: 0, topM: STORY_M, stories: 1 }],
        sources: [],
        description: 'chosen'
      })
    };
    const run = runStrategy(pop, described, 0, { groups: [0] });
    expect(run.lots[0].description).toBe('chosen');
    expect(run.lots[0].output).not.toHaveProperty('description');
  });
});

describe('the triangle guard', () => {
  it('reports the median, the most and the buildings over 5,000', () => {
    const run = runStrategy(pop, boxMesh, 0, { groups: [0] });
    const counts = [100, 200, 300, 5000, 5001, 9000];
    const lots = run.lots.map((lot, k) => ({ ...lot, triangles: counts[k % counts.length] }));
    const guards = scoreRun(pop, { ...run, lots }).guards;
    const all = lots.map((l) => l.triangles).sort((a, b) => a - b);
    expect(HEAVY_TRIANGLES).toBe(5000);
    expect(guards.triangles).toEqual({
      median:
        all.length % 2
          ? all[(all.length - 1) / 2]
          : (all[all.length / 2 - 1] + all[all.length / 2]) / 2,
      max: 9000,
      heavy: lots.filter((l) => l.triangles > 5000).length,
      open: 0
    });
  });

  it('prints a triangles line in the report only when a strategy gave meshes', () => {
    const meshed = scoreRun(pop, runStrategy(pop, boxMesh, 0, { groups: [0] }));
    const plain = {
      ...meshed,
      strategy: 'no-mesh',
      guards: { ...meshed.guards, triangles: null }
    };
    expect(reportMarkdown([plain], pop)).not.toMatch(/triangles/i);
    const report = reportMarkdown([meshed], pop);
    expect(report).toMatch(
      /Triangles of box-mesh: median \d+, most \d+, \d+ over 5,000, \d+ open\./
    );
  });
});

describe('the path for a strategy that returns no mesh', () => {
  // a strategy that gives a mesh takes the other path (tested above): its lots are skipped here
  const samples = sampleWithCopies();
  beforeAll(() => void foldsFor(samples));
  // one test to a strategy and fold: each runs the strategy on that fold's lots
  for (const strategy of STRATEGIES)
    for (const group of [0, 1, 2, 3, 4])
      it(`keeps ${strategy.id} output and massing as solidsToMassing made them, fold ${group}`, () => {
        const run = runStrategy(samples, strategy, 0, { groups: [group] });
        const f = foldsFor(samples)[group];
        let read = 0;
        let meshed = 0;
        for (const b of f.hidden.slice(0, 3)) {
          const lot = run.lots.find((l) => l.lotId === b.id)!;
          const homes = homesWanted(b, f.library.floorPerHome);
          const direct = strategy.run({
            lot: b.lot,
            homes,
            seed: (fnv1a32(b.id) ^ 0) >>> 0,
            library: f.library
          });
          if (direct?.mesh) {
            meshed++;
            continue;
          }
          // the stored row is the one written before meshes: these keys, in this order, no more
          expect(Object.keys(lot)).toEqual([
            'lotId',
            'homes',
            'output',
            'error',
            'invalidReason',
            'ms',
            'massing'
          ]);
          if (!direct || !direct.solids.length) {
            expect(lot.output).toBeNull();
            continue;
          }
          expect(lot.output).toEqual(direct);
          expect(lot.massing).toEqual(simplifyToDetail(solidsToMassing(direct.solids)));
          read++;
        }

        expect(read + meshed).toBeGreaterThan(0);
        if (!meshed) expect(read).toBeGreaterThan(0);
      });
});
