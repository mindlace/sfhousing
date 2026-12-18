import { beforeAll, describe, expect, it } from 'vitest';
import { rngFor } from '../lib/rng';
import { groupOf } from '../population/sample';
import type { PartRecord } from '../parts/types';
import type { Population, RealBuilding } from '../population/types';
import type { Strategy, StrategyInput } from '../strategies/types';
import sample from '../test/sample.json';
import { homesWanted, measureReal } from './fitted';
import { foldsOf, type Fold } from './folds';
import type { Library } from './library';

const real = (sample as unknown as { buildings: RealBuilding[] }).buildings;
/** Copies are made of the sample buildings that measure fast (4715012 and 4715013 are slow). */
const bases = real.filter((b) => !b.id.startsWith('4715'));
const YEARS = [1920, 1965, 2005];

/** A deep copy of a sample building on a block of its own, so every fold has enough buildings. */
function copyOn(block: string, k: number, year = YEARS[k % 3]): RealBuilding {
  const base = structuredClone(bases[k % bases.length]);
  const id = `${block}001`;
  const floorPerHome = 70 + 90 * rngFor('leak-floor-per-home', k)();
  return {
    ...base,
    id,
    lot: { ...base.lot, id, outlineId: id, block },
    year,
    era: year <= 1945 ? '1901-1945' : year <= 1989 ? '1946-1989' : '1990-2022',
    homesRoll: Math.max(2, Math.round(base.floorAreaM2 / floorPerHome)),
    group: groupOf(block),
    twinIds: []
  };
}

function populationOf(buildings: RealBuilding[]): Population {
  return {
    key: 'leak-spec',
    source: 'building-boxes',
    detail: real[0].detail,
    buildings,
    counts: {} as Population['counts']
  };
}

const copies = Array.from({ length: 240 }, (_, k) => copyOn(`Z${k}`, k));
const pop = populationOf([...real, ...copies]);

/**
 * Every string and every object reachable from a value, typed arrays read as numbers only. It
 * cannot see into closures (the floor-per-home draws keep their buildings in one): "refits floor
 * per home when the library changes" covers those, by planting extreme hidden buildings.
 */
function reachable(root: unknown): { strings: Set<string>; objects: Set<object> } {
  const strings = new Set<string>();
  const objects = new Set<object>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string') strings.add(value);
    if (typeof value !== 'object' || value === null || objects.has(value)) continue;
    objects.add(value);
    if (ArrayBuffer.isView(value)) continue;
    if (value instanceof Set || Array.isArray(value)) stack.push(...value);
    else if (value instanceof Map) stack.push(...value.keys(), ...value.values());
    else stack.push(...Object.values(value));
  }
  return { strings, objects };
}

describe('the folds and the leak rule', () => {
  let folds: Fold[];
  beforeAll(() => {
    folds = foldsOf(pop);
  });

  it('fills every fold', () => {
    expect(folds.map((f) => f.group)).toEqual([0, 1, 2, 3, 4]);
    for (const f of folds) {
      expect(f.hidden.length).toBeGreaterThan(20);
      expect(f.library.buildings.filter((b) => b.era === '1990-2022').length).toBeGreaterThan(40);
    }
  });

  it('splits by block: no block on both sides, every building hidden once', () => {
    for (const f of foldsOf(pop)) {
      const hiddenBlocks = new Set(f.hidden.map((b) => b.lot.block));
      expect(f.library.buildings.filter((b) => hiddenBlocks.has(b.lot.block))).toEqual([]);
      expect(f.hidden.every((b) => groupOf(b.lot.block) === f.group)).toBe(true);
    }
    expect(
      foldsOf(pop)
        .flatMap((f) => f.hidden.map((b) => b.id))
        .sort()
    ).toEqual(pop.buildings.map((b) => b.id).sort());
  });

  it('refuses a building whose group is not its block’s', () => {
    const wrong = { ...copies[0], group: ((copies[0].group + 1) % 5) as RealBuilding['group'] };
    expect(() => foldsOf(populationOf([...copies.slice(1), wrong]))).toThrow(/group/);
  });

  it('fits every curve and table on the library alone', () => {
    for (const f of folds) {
      expect([...f.library.ids].sort()).toEqual(f.library.buildings.map((b) => b.id).sort());
      for (const fit of [
        f.library.floorPerHome,
        f.library.floorPerHomeBands,
        f.library.scaler,
        f.library.nearCopy,
        f.library.partRanges
      ])
        expect([...fit.fittedOn].sort()).toEqual([...f.library.ids].sort());
      // every library building is cut into parts, and no part comes from elsewhere
      const partIds = new Set(f.library.parts.map((p) => p.buildingId));
      expect([...partIds].sort()).toEqual([...f.library.ids].sort());
      for (const p of f.library.parts) {
        const b = f.library.buildings.find((x) => x.id === p.buildingId)!;
        expect(p.band).toBe(b.band);
      }
      expect(f.library.partRanges.byKind['street-bar'].depthM[1]).toBeGreaterThan(0);
    }
  });

  it('freezes every building, and ids and fittedOn cannot change', () => {
    for (const f of folds) {
      for (const b of [f.library.buildings[0], f.hidden[0]]) {
        expect(() => {
          b.lot.outer[0][0] = 99;
        }).toThrow(TypeError);
        expect(() => {
          b.lot.rings[0].push([0, 0]);
        }).toThrow(TypeError);
        expect(() => {
          b.massing.columns.push({ rings: [], topM: 3 });
        }).toThrow(TypeError);
        expect(() => {
          b.massing.columns[0].topM = 1;
        }).toThrow(TypeError);
        expect(() => {
          b.lot.neighbours.columns.length = 0;
        }).toThrow(TypeError);
        expect(() => {
          b.homesRoll = 1;
        }).toThrow(TypeError);
      }
      expect(() => {
        (f.library.parts as PartRecord[]).push(f.library.parts[0]);
      }).toThrow(TypeError);
      expect(() => {
        (f.library.parts[0] as PartRecord).widthM = 99;
      }).toThrow(TypeError);
      expect(() => {
        f.library.partRanges.byKind.tower.widthM[0] = 99;
      }).toThrow(TypeError);
      const sets = [
        f.library.ids,
        f.library.floorPerHome.fittedOn,
        f.library.floorPerHomeBands.fittedOn,
        f.library.scaler.fittedOn,
        f.library.nearCopy.fittedOn,
        f.library.partRanges.fittedOn
      ];
      for (const set of sets) {
        const size = set.size;
        try {
          (set as Set<string>).add('planted');
        } catch {
          // refusing by throwing is as good as ignoring
        }
        try {
          Set.prototype.add.call(set, 'planted');
        } catch {
          // a wrapper is not a Set
        }
        expect(set.has('planted')).toBe(false);
        expect(set.size).toBe(size);
      }
    }
  });

  it('refits floor per home when the library changes', () => {
    const areas = [150, 400, 900, 2000, 5000, 9000, 12000, 30000];
    const homes = [2, 5, 15, 50, 150, 600];
    const differ = (a: Library, b: Library) =>
      Array.from({ length: 40 }, (_, seed) => seed).some(
        (seed) =>
          areas.some(
            (area) =>
              a.floorPerHome.forFloorArea(area, rngFor('differ', area, seed)) !==
              b.floorPerHome.forFloorArea(area, rngFor('differ', area, seed))
          ) ||
          homes.some(
            (count) =>
              a.floorPerHome.forHomes(count, rngFor('differ', count, seed)) !==
              b.floorPerHome.forHomes(count, rngFor('differ', count, seed))
          )
      );
    // the whole-story draw a strategy wants floor from, the same way
    const differWhole = (a: Library, b: Library) =>
      Array.from({ length: 40 }, (_, seed) => seed).some((seed) =>
        homes.some(
          (count) =>
            a.floorPerHome.forHomesInWholeStories(count, rngFor('differ', count, seed)) !==
            b.floorPerHome.forHomesInWholeStories(count, rngFor('differ', count, seed))
        )
      );
    // Two folds with different libraries draw differently.
    expect(differ(folds[0].library, folds[1].library)).toBe(true);
    expect(differWhole(folds[0].library, folds[1].library)).toBe(true);
    // Five 1990-2022 buildings on one block, once at 4,500 m² a home and once at 15: the fold
    // that hides them draws the same either way; every other fold's draws move.
    const planted = (homes: number) =>
      Array.from({ length: 5 }, (_, k) => ({
        ...copyOn('P1', k * 3 + 2, 2010),
        id: `P1-${k}`,
        floorAreaM2: 9000,
        band: 2 as const,
        homesRoll: homes
      }));
    const roomy = foldsOf(populationOf([...real, ...copies, ...planted(2)]));
    const crowded = foldsOf(populationOf([...real, ...copies, ...planted(600)]));
    const hiding = groupOf('P1');
    for (let g = 0; g < 5; g++) {
      if (g === hiding) expect(differ(roomy[g].library, crowded[g].library)).toBe(false);
      else expect(differ(roomy[g].library, crowded[g].library)).toBe(true);
      expect(differWhole(roomy[g].library, crowded[g].library)).toBe(g !== hiding);
    }
  });

  it('shows a strategy no hidden building', () => {
    const seenStrings = new Set<string>();
    const seenObjects = new Set<object>();
    const walked = new Set<Library>();
    const sourcesGiven: string[][] = [];
    const recording: Strategy = {
      id: 'recording',
      name: 'Records what it can reach',
      run(input: StrategyInput) {
        // input.lot is the hidden building's own lot, with its neighbours (which may be hidden
        // real buildings): the one thing a strategy is given about the lot it builds on. Only
        // the library is a shape source, so only the library is walked.
        if (!walked.has(input.library)) {
          walked.add(input.library);
          const { strings, objects } = reachable(input.library);
          for (const s of strings) seenStrings.add(s);
          for (const o of objects) seenObjects.add(o);
        }
        const sources = [input.library.buildings[input.seed % input.library.buildings.length].id];
        sourcesGiven.push(sources);
        return { solids: [], sources };
      }
    };
    for (const f of folds) {
      walked.clear();
      seenStrings.clear();
      seenObjects.clear();
      sourcesGiven.length = 0;
      f.hidden.forEach((b, seed) => {
        const homes = homesWanted(b, f.library.floorPerHome);
        recording.run({ lot: b.lot, homes, seed, library: f.library });
      });
      const hiddenIds = new Set(f.hidden.flatMap((b) => [b.id, b.lot.id, ...b.twinIds]));
      expect([...seenStrings].filter((s) => hiddenIds.has(s))).toEqual([]);
      const hiddenObjects = f.hidden.flatMap((b) => [b, b.lot, b.massing, b.lot.neighbours]);
      expect(hiddenObjects.filter((o) => seenObjects.has(o))).toEqual([]);
      expect(sourcesGiven.flat().filter((id) => !f.library.ids.has(id))).toEqual([]);
      expect(sourcesGiven).toHaveLength(f.hidden.length);
    }
  });

  it("asks for homes from the library curve, not from the hidden building's roll, before 1990", () => {
    for (const f of folds) {
      const old = f.hidden.find((b) => b.year < 1990)!;
      const curve = f.library.floorPerHome;
      const perHome = curve.forFloorArea(old.floorAreaM2, rngFor('homes-wanted', old.id));
      const wanted = Math.max(2, Math.round(old.floorAreaM2 / perHome));
      const inflated = { ...old, homesRoll: 999 };
      expect(homesWanted(old, curve)).toBe(wanted);
      expect(homesWanted(inflated, curve)).toBe(wanted);
      expect(measureReal(inflated, curve).logHomes).toBeCloseTo(Math.log(wanted), 12);
      const recent = f.hidden.find((b) => b.year >= 1990)!;
      expect(homesWanted(recent, curve)).toBe(recent.homesRoll);
    }
  });
});
