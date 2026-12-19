import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SIDES } from '../sides/label';
import { sidesReport, type SidesSheet } from '../sides/sheet';
import { populationOf, rowLot, boxMassing, buildingOn, lotOf } from '../test/fixtures';
import { CannotRun } from './cannot-run';
import {
  checkKeptReading,
  checkSheetFull,
  findSheet,
  readingFile,
  sheetFilePath,
  sheetName,
  sheetPicturesDir,
  sidesReportOf,
  takeSidesReading,
  writeSheetOnce
} from './sides-files';

const SHEET: SidesSheet = {
  made: '2026-12-18',
  seed: 0,
  rules: SIDES,
  lots: Array.from({ length: 3 }, (_, k) => ({
    lotId: `L${k}`,
    pattern: 'mid-block' as const,
    sides: ['street', 'side', 'rear', 'side']
  }))
};
const OK = 'lot-1: ok\nlot-2: ok\nlot-3: ok\n';

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'sides-files-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('checkSheetFull', () => {
  it('refuses fewer than 60 lots, naming the count, patterns and bands', () => {
    const pop = populationOf(
      [0, 1].map((k) => buildingOn(lotOf({ ...rowLot(), id: `R${k}` }), boxMassing()))
    );
    const picked = pop.buildings.map((b) => ({ lotId: b.lot.id, pattern: 'mid-block' as const }));
    expect(() => checkSheetFull(picked, pop)).toThrow(CannotRun);
    expect(() => checkSheetFull(picked, pop)).toThrow(/only 2 of 60 lots.*mid-block 2.*band \d 2/);
  });

  it('accepts 60', () => {
    const picked = Array.from({ length: 60 }, (_, k) => ({
      lotId: `L${k}`,
      pattern: 'mid-block' as const
    }));
    expect(() => checkSheetFull(picked, populationOf([]))).not.toThrow();
  });
});

describe('the sheet and reading files', () => {
  it('writes a sheet once and finds it by name', () => {
    const dir = temp();
    const file = join(dir, 'sides', '2026-12-18-sheet.json');
    writeSheetOnce(file, SHEET);
    expect(JSON.parse(readFileSync(file, 'utf8')).seed).toBe(0);
    expect(() => writeSheetOnce(file, SHEET)).toThrow(/kept already/);
    expect(findSheet('2026-12-18-sheet.json', join(dir, 'sides'))).toBe(file);
    expect(() => findSheet('nope-sheet.json', dir)).toThrow(CannotRun);
  });

  it('keeps a reading beside the sheet once, then reports it', () => {
    const dir = temp();
    const file = join(dir, '2026-12-18-sheet.json');
    writeFileSync(file, JSON.stringify(SHEET));
    const path = takeSidesReading(file, 'opus', 'm-1', OK);
    expect(path).toBe(join(dir, '2026-12-18-sheet.reading-opus.json'));
    expect(path).toBe(readingFile(file, 'opus'));
    expect(() => takeSidesReading(file, 'opus', null, OK)).toThrow(/kept already/);
    expect(() => takeSidesReading(file, 'bad name', null, OK)).toThrow(/not a reader name/);
    expect(() => takeSidesReading(file, 'x', null, 'lot-1: ok')).toThrow(/lot-2/);
    expect(existsSync(readingFile(file, 'x'))).toBe(false);
    const done = sidesReportOf(file, 'opus', sidesReport);
    expect(done.pass).toBe(true);
    expect(done.text).toContain('PASS');
    expect(() => sidesReportOf(file, 'nobody', sidesReport)).toThrow(/no reading by nobody/);
  });

  it('refuses a kept reading edited to name a lot or side the sheet lacks', () => {
    const dir = temp();
    const file = join(dir, '2026-12-18-sheet.json');
    writeFileSync(file, JSON.stringify(SHEET));
    const path = takeSidesReading(file, 'opus', null, OK);
    const kept = JSON.parse(readFileSync(path, 'utf8'));
    kept.lots[1] = { lot: 'lot-2', wrong: [{ side: 9, label: 'rear' }], note: '' };
    writeFileSync(path, JSON.stringify(kept));
    expect(() => sidesReportOf(file, 'opus', sidesReport)).toThrow(/lot-2 has no side S9/);
    kept.lots[1] = { lot: 'lot-7', wrong: [], note: '' };
    writeFileSync(path, JSON.stringify(kept));
    expect(() => sidesReportOf(file, 'opus', sidesReport)).toThrow(/line 2 is not lot-2/);
  });
});

describe('checkKeptReading', () => {
  const line = (k: number, wrong: unknown[] = []) => ({ lot: `lot-${k}`, wrong, note: '' });
  it('refuses a wrong count, an unknown label, an agreeing label and a repeated side', () => {
    expect(() => checkKeptReading(SHEET, [line(1)])).toThrow(/each of the sheet's 3 lots/);
    expect(() => checkKeptReading(SHEET, 'x')).toThrow(CannotRun);
    const bad = (wrong: unknown[]) => () =>
      checkKeptReading(SHEET, [line(1), line(2, wrong), line(3)]);
    expect(bad([{ side: 1, label: 'front' }])).toThrow(/lot-2: front/);
    expect(bad([{ side: 1, label: 'street' }])).toThrow(/lot-2: S1 is street/);
    expect(
      bad([
        { side: 2, label: 'rear' },
        { side: 2, label: 'street' }
      ])
    ).toThrow(/S2 is given twice/);
    expect(bad([{ side: 2, label: 'rear' }])).not.toThrow();
  });
});

describe('sidesReportOf under other rules', () => {
  const keep = (sheet: unknown): { file: string } => {
    const dir = temp();
    const file = join(dir, '2026-12-18-sheet.json');
    writeFileSync(file, JSON.stringify(SHEET));
    takeSidesReading(file, 'r', null, OK);
    writeFileSync(file, JSON.stringify(sheet));
    return { file };
  };

  it('leaves the report as it is when the rules are the current ones', () => {
    const { file } = keep(SHEET);
    const done = sidesReportOf(file, 'r', sidesReport);
    expect(done.text).not.toContain('other rules');
    expect(done.pass).toBe(true);
    expect(done.text.endsWith('PASS')).toBe(true);
  });

  it('says so first and replaces PASS or FAIL when a rule differs', () => {
    const { file } = keep({ ...SHEET, rules: { ...SIDES, sideTurnDeg: 1 } });
    const done = sidesReportOf(file, 'r', sidesReport);
    expect(done.text.split('\n')[0]).toBe(
      `this sheet was drawn under other rules: sideTurnDeg was 1, now ${SIDES.sideTurnDeg}`
    );
    expect(done.text).not.toMatch(/\b(PASS|FAIL)\b/);
    expect(done.text.endsWith('draw the sheet again (sides sheet)')).toBe(true);
    expect(done.pass).toBe(false);
  });

  it('treats a missing rules field as differing', () => {
    const { rules: _rules, ...old } = SHEET;
    const { file } = keep(old);
    const done = sidesReportOf(file, 'r', sidesReport);
    expect(done.text.split('\n')[0]).toContain('no rules stored');
    expect(done.pass).toBe(false);
  });
});

describe('sheet names', () => {
  it('keeps seed 0 under the day and adds the seed otherwise', () => {
    expect(sheetName('2026-12-19', 0)).toBe('2026-12-19');
    expect(sheetName('2026-12-19', 1)).toBe('2026-12-19-seed1');
    expect(sheetFilePath('/d', '2026-12-19', 0)).toBe('/d/2026-12-19-sheet.json');
    expect(sheetFilePath('/d', '2026-12-19', 12)).toBe('/d/2026-12-19-seed12-sheet.json');
    expect(sheetPicturesDir('/c', '2026-12-19', 0)).toBe('/c/sides/2026-12-19');
    expect(sheetPicturesDir('/c', '2026-12-19', 1)).toBe('/c/sides/2026-12-19-seed1');
    expect(readingFile(sheetFilePath('/d', '2026-12-19', 1), 'r')).toBe(
      '/d/2026-12-19-seed1-sheet.reading-r.json'
    );
  });

  it('draws the same day and seed once, another seed beside it', () => {
    const dir = temp();
    writeSheetOnce(sheetFilePath(dir, '2026-12-19', 1), SHEET);
    writeSheetOnce(sheetFilePath(dir, '2026-12-19', 2), SHEET);
    expect(() => writeSheetOnce(sheetFilePath(dir, '2026-12-19', 1), SHEET)).toThrow(
      /kept already/
    );
  });
});
