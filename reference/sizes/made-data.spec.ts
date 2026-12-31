import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claim, kase, linkClaim, lot, permit } from '../group/fixture';
import { holds, useRow, type MadeNumber, type MadeSpace } from '../history/space-fixture';
import type { Claim } from '../lib/claim';
import { writeJson } from '../lib/store';
import type { Use } from '../lib/uses';
import { repoRoot } from '../test/fixture';
import { questionsLeft } from './all-questions';
import type { RollRun, ShapePiece } from './form';
import { floorRepo } from './floor-fixture';
import { knownSizes, linesOfKnown } from './known-sizes';
import { piece, run } from './sources-fixture';
import { SQUARE_FEET } from './range';
import { makeSizes, traceSizes } from './step';
import { writeRows } from './store';

/**
 * The real makers on a small data folder: a dozen buildings of homes, of homes over shops and of
 * offices, a dozen additions and a dozen garages made into homes, which is as few as the spreads
 * are measured on.
 */
const DOZEN = Array.from({ length: 12 }, (_, i) => i);
const PLANNING = 'datasf-planning-projects';
const NEW = 'datasf-permits-newcon';
const measure = 'planning-cases' as const;

const claims: Claim[] = [];
const space: Record<string, MadeSpace> = {};
const words: Record<string, Record<string, MadeNumber>> = {};
const rolls: RollRun[] = [];
const shapes: ShapePiece[] = [];
const energy: Record<string, object[]> = {};

/** A case with Planning's columns that names a permit on its lot. */
function caseOf(id: string, on: string, names: string, figures: Record<string, number>): void {
  claims.push(
    claim(PLANNING, kase(id), 'filed', { day: '2009-01-01', field: 'open_date', measure }),
    linkClaim(PLANNING, kase(id), lot(on), 'blocklot', { measure }),
    linkClaim(PLANNING, kase(id), permit(names), 'building_permits', { measure }),
    claim('datasf-planning-floor-area', kase(id), 'status', {
      ...{ field: 'floor_area', measure, figures }
    })
  );
}

/** A finished building of 3 stories: `share` of its floor is of each use. */
function newBuilding(n: number, i: number, share: Partial<Record<Use, number>>): void {
  const [id, on, name] = [`20100101${n}0${10 + i}`, `0${n}010${10 + i}`, `2009.${n}0${10 + i}`];
  const floor = 20_000 + 1_000 * i;
  const homes = Math.round(((share.housing ?? 0) * floor) / 1_000);
  const values = { permitType: '1' };
  claims.push(
    claim(NEW, permit(id), 'filed', { day: '2010-01-01', field: 'filed_date', values }),
    claim(NEW, permit(id), 'issued', { day: '2010-06-01', field: 'issued_date', values }),
    claim(NEW, permit(id), 'completed', { day: '2012-06-01', field: 'completed_date', values }),
    claim(NEW, permit(id), 'status', {
      ...{ day: '2012-06-01', field: 'status_date', values: { ...values, status: 'complete' } },
      figures: { stories: 3, proposedHomes: homes, estimatedCost: (200 + 5 * i) * floor }
    }),
    linkClaim(NEW, permit(id), lot(on), 'block', { values })
  );
  space[`permit:${id}`] = { after: holds(...(Object.keys(share) as Use[])) };
  const columns = Object.entries(share).map(([use, s]) => [`floorAreaAfter:${use}`, s * floor]);
  caseOf(name, on, id, Object.fromEntries(columns));
  if (share.office)
    claims.push(
      claim('hand-office-allocations', kase(name), 'entitled', {
        ...{ day: '2009-06-01', field: 'entry', measure, values: { entry: 'approved' } },
        figures: { officeAllocated: floor * (0.95 + 0.01 * i) }
      })
    );
  rolls.push(run(on, floor * (0.8 + 0.02 * i), { first: 2013, built: 2012, builtFirst: 2012 }));
  const footprint = floor / SQUARE_FEET / 3;
  shapes.push(piece(on, { volume: footprint * (10 + 0.2 * i), footprint, top: 11 }));
  energy[on] = [{ squareFeet: floor * (1 + 0.02 * i), yearBuilt: 2012, type: 'Office' }];
}

/** A story added to an office building, told in words, by Planning and by the rolls. */
function addition(i: number): void {
  const [id, on, name] = [`20110101001${10 + i}`, `0410${100 + i}`, `2010.0${100 + i}`];
  const added = 500 + 10 * i;
  const row = { lot: on, filed: '2011-01-01', issued: '2011-03-01', completed: '2012-06-01' };
  const own = useRow(id, { ...row, status: 'complete', description: `ADD ${added} SF OF OFFICE` });
  claims.push(
    ...own.map((c) => {
      if (c.field === 'proposed_use') return { ...c, figures: { existingStories: 1 } };
      return c.field === 'status_date' ? { ...c, figures: { stories: 2 } } : c;
    })
  );
  const office = holds('office');
  space[`permit:${id}`] = { adds_floor_area: 0.95, before: office, after: office };
  words[`permit:${id}`] = { [`${added} SF`]: { side: 'added', use: 'office' } };
  caseOf(name, on, id, {
    'floorAreaBefore:office': 2_000,
    'floorAreaAfter:office': 2_000 + added * (0.9 + 0.02 * i)
  });
  const old = { built: 1950, builtFirst: 1950 };
  rolls.push(
    run(on, 2_000, { ...old, last: 2012 }),
    run(on, 2_000 + added * (1 + 0.02 * i), { ...old, first: 2013 })
  );
  shapes.push(piece(on, { volume: 1_200, footprint: 120 + i }));
}

/** A garage made into homes, told in words; the rolls take its floor in. */
function garage(i: number): void {
  const [id, on, made] = [`20110101002${10 + i}`, `0510${100 + i}`, 400 + 10 * i];
  const row = { lot: on, filed: '2011-01-01', issued: '2011-03-01', completed: '2012-06-01' };
  const description = `CONVERT ${made} SF OF GARAGE TO A UNIT`;
  claims.push(...useRow(id, { ...row, status: 'complete', description }));
  const housing = holds('housing');
  space[`permit:${id}`] = { homes_from_garage: 0.95, before: housing, after: housing };
  words[`permit:${id}`] = { [`${made} SF`]: { side: 'converted', use: 'housing' } };
  const old = { built: 1950, builtFirst: 1950 };
  rolls.push(
    run(on, 1_500, { ...old, last: 2012 }),
    run(on, 1_500 + made * (0.9 + 0.02 * i), { ...old, first: 2013 })
  );
}

const root = mkdtempSync(join(tmpdir(), 'sizes-made-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let at: { repoRoot: string; dataDir: string };
beforeAll(() => {
  for (const i of DOZEN) {
    newBuilding(1, i, { housing: 1 });
    newBuilding(2, i, { housing: 0.8, retail: 0.2 });
    newBuilding(3, i, { office: 1 });
    addition(i);
    garage(i);
  }
  at = { repoRoot: root, dataDir: floorRepo(root, claims, { space, words }) };
  for (const path of [
    ...['case-of-work', 'figures', 'rooms', 'same-floor', 'whole-building'].map(
      (table) => `reference/rules/sizes-${table}.json`
    ),
    ...['large-buildings', 'large-jobs', 'downtown-plan-2009', 'downtown-plan-check'].map(
      (known) => `reference/known/${known}.json`
    )
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(repoRoot, path), join(root, path));
  }
  const dir = join(at.dataDir, 'sizes');
  const filesOf = <T extends { lot: string }>(name: string, rows: T[], idOf: (r: T) => string) => ({
    files: writeRows(join(dir, name), rows, idOf, [])
  });
  writeJson(join(dir, 'extract.json'), {
    rolls: filesOf('rolls', rolls, (r) => `${r.lot}:${r.first}`),
    shapes: filesOf('shapes', shapes, (p) => `${p.lot}:${p.building}`)
  });
  writeJson(join(dir, 'energy.json'), { lots: energy });
});

describe('the sizes of a small data folder', () => {
  it('are made, traced and held to what is known by the real steps', () => {
    const sizes = makeSizes(at);
    const things = [...sizes.things.values()];
    expect(things).toHaveLength(36);
    // The band of housing a home leaves out the ends of what it is measured on.
    expect(things.filter((t) => t.total?.source === 'planning').length).toBe(34);
    expect(things.filter((t) => t.total?.source === 'roll').length).toBe(2);
    const [additions, garages] = [true, false].map((adds) =>
      sizes.jobs.filter((j) => (j.added.office !== undefined) === adds)
    );
    expect(additions).toHaveLength(12);
    for (const { added } of additions) expect(added.office!.source).toBe('planning');
    expect(garages).toHaveLength(12);
    for (const { moved } of garages)
      expect(moved).toMatchObject([
        { from: 'parking', to: 'housing', amount: { source: 'words' } }
      ]);
    expect(sizes.spreads.added.stories.n).toBe(12);
    expect(sizes.spreads.moved.rollChange.n).toBe(12);
    expect([sizes.projects.size, sizes.lots.size]).toEqual([0, 48]);
    expect(traceSizes(sizes, at)).toEqual([]);

    // The same, with nothing left of Planning's totals.
    const hidden = makeSizes(at, { hide: 'planning' });
    const sources = [...hidden.things.values()].map((t) => t.total!.source);
    expect(sources).not.toContain('planning');
    sizes.things.delete(things[0].thing);
    expect(traceSizes(sizes, at)).toEqual([`${things[0].thing}: left out`]);
  });

  it('are counted against the outside readings, none of which are of it', () => {
    const report = knownSizes(at);
    expect(report.heldOut.rows.reduce((n, r) => n + r.n, 0)).toBe(34);
    expect(report.heldOut.unsized).toEqual({ 'homes-only': 0, other: 0 });
    expect(report.energy).toHaveLength(36);
    expect(new Set(report.jobs.map((j) => j.of))).toEqual(new Set(['no-job']));
    const n = report.jobs.length;
    expect(linesOfKnown(report)).toContain(
      'jobs read ' +
        `${n}: a number of square feet 0, no floor stated 0, in no job of the sizes ${n}, not settled 0`
    );
  });

  it('says which questions have no answer', () => {
    // No use changes, no two permits are of one floor and each has its own case.
    const lines = questionsLeft(at);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines)
      expect(line).toMatch(
        /^sizes [a-z]+: \d+ with no answer; run jev with-key -- npx tsx reference\/cli\.ts sizes [a-z]+ ask$/
      );
  });
});
