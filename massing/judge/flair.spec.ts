import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeJsonGz } from '../lib/gz';
import { STRATEGIES } from '../strategies/registry';
import { runFileName } from './run-files';
import type { Ring } from '../geom/frame';
import type { Massing } from '../geom/massing';
import {
  bayBuilding,
  bayHouseMassing,
  boxBuilding,
  boxMassing,
  cornerLot,
  lightWellMassing,
  lotOf,
  onRoof,
  populationOf,
  wideRowLot
} from '../test/fixtures';
import { flairMarkdown, flairOf, flairReport, flairRows, type BuildingFlair } from './flair';

const none: BuildingFlair = {
  streetSpanM: 0,
  strict: 0,
  loose: 0,
  streetJogs: 0,
  smallRoofParts: 0
};

describe('flairOf', () => {
  it('counts the bays, the recess between them and the jogs on a street face', () => {
    const flair = flairOf(bayHouseMassing(), lotOf(wideRowLot()));
    expect(flair.loose).toBe(3);
    expect(flair.strict).toBe(3);
    expect(flair.streetJogs).toBe(4);
    expect(flair.streetSpanM).toBeCloseTo(11, 0);
    expect(flair.smallRoofParts).toBe(0);
  });

  it('gives a plain box nothing', () => {
    const flair = flairOf(boxMassing(), lotOf(wideRowLot()));
    expect({ ...flair, streetSpanM: 0 }).toEqual(none);
    expect(flair.streetSpanM).toBeCloseTo(11, 0);
  });

  it('counts a slot 1.2 m wide and 0.4 m deep as loose and not strict', () => {
    const ring: Ring = [
      [0, 0],
      [5, 0],
      [5, 0.4],
      [6.2, 0.4],
      [6.2, 0],
      [11, 0],
      [11, 12],
      [0, 12]
    ];
    const massing: Massing = { columns: [{ rings: [ring], topM: boxMassing().columns[0].topM }] };
    const flair = flairOf(massing, lotOf(wideRowLot()));
    expect(flair.loose).toBe(1);
    expect(flair.strict).toBe(0);
  });

  it('counts a small roof part and not a large one', () => {
    expect(flairOf(onRoof(30, 1), lotOf(wideRowLot())).smallRoofParts).toBe(1);
    expect(flairOf(onRoof(45, 1), lotOf(wideRowLot())).smallRoofParts).toBe(0);
  });

  it('leaves side-face features out unless the lot has a street there', () => {
    expect(flairOf(lightWellMassing(), lotOf(wideRowLot())).loose).toBe(0);
    expect(flairOf(lightWellMassing(), lotOf(cornerLot())).loose).toBe(1);
  });
});

describe('flairRows', () => {
  const flair = (over: Partial<BuildingFlair>): BuildingFlair => ({ ...none, ...over });

  it('pools per 10 m as total count over total span and shares as buildings with one or more', () => {
    const rows = flairRows([
      {
        source: 'real',
        band: 0,
        flair: flair({ streetSpanM: 11, loose: 3, strict: 3, streetJogs: 4 })
      },
      { source: 'real', band: 0, flair: flair({ streetSpanM: 9, smallRoofParts: 0 }) }
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].buildings).toBe(2);
    expect(rows[0].loosePer10m).toBeCloseTo(1.5, 9);
    expect(rows[0].strictPer10m).toBeCloseTo(1.5, 9);
    expect(rows[0].streetJogsPer10m).toBeCloseTo(2, 9);
    expect(rows[0].looseAny).toBe(0.5);
    expect(rows[0].strictAny).toBe(0.5);
    expect(rows[0].smallRoofAny).toBe(0);
  });

  it('orders by band, then real first, then the strategies by name', () => {
    const f = flair({ streetSpanM: 10 });
    const rows = flairRows([
      { source: 'refit', band: 1, flair: f },
      { source: 'today', band: 0, flair: f },
      { source: 'real', band: 1, flair: f },
      { source: 'real', band: 0, flair: f },
      { source: 'parts', band: 1, flair: f }
    ]);
    expect(rows.map((r) => `${r.band}:${r.source}`)).toEqual([
      '0:real',
      '0:today',
      '1:real',
      '1:parts',
      '1:refit'
    ]);
  });

  it('prints a table with one row each', () => {
    const rows = flairRows([
      { source: 'real', band: 0, flair: flair({ streetSpanM: 10, loose: 1 }) }
    ]);
    const lines = flairMarkdown(rows).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('strict');
    expect(lines[2]).toContain('real');
    expect(lines[2]).toContain('under-500');
  });

  it('gives zero rates for a row with no street span', () => {
    const rows = flairRows([{ source: 'real', band: 2, flair: none }]);
    expect(rows[0].loosePer10m).toBe(0);
  });
});

describe('flairReport', () => {
  it('names a missing run file and counts the lots a run leaves out', () => {
    const real = bayBuilding();
    const other = { ...boxBuilding(), id: 'other-lot' };
    const pop = populationOf([real, other]);
    const dir = mkdtempSync(join(tmpdir(), 'flair-'));
    const first = STRATEGIES[0];
    writeJsonGz(join(dir, runFileName(first)), {
      run: {
        lots: [
          { lotId: real.id, massing: real.massing },
          { lotId: other.id, massing: null },
          { lotId: 'not-in-population', massing: real.massing }
        ]
      }
    });
    const warnings: string[] = [];
    const table = flairReport(pop, dir, (line) => warnings.push(line));
    expect(warnings).toEqual(
      [
        ...STRATEGIES.slice(1).map((s) => `${s.id}: no run file`),
        `${first.id}: 2 lots skipped (no massing)`
      ].sort((a, b) => warnings.indexOf(a) - warnings.indexOf(b))
    );
    expect(table).toContain(`| ${first.id} |`);
    expect(table.split('\n').filter((l) => l.includes('| real |'))).toHaveLength(1);
  });
});
