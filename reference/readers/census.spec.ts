import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import { fixtureInput } from '../test/fixture';
import { censusReader, LAYOUT_2007 } from './census';

const fixture = readFileSync(join(import.meta.dirname, '../test/fixtures/we2024a.txt'), 'utf8');
const read = (body = fixture, name = 'we2024a.txt') =>
  censusReader.read(fixtureInput('census-bps-place-annual', [{ name, body }]));

/** The fixture's records, one string each, line endings kept. */
const lines = fixture.split(/(?<=\n)/);

describe('censusReader', () => {
  it('cannot run on a file that ends inside a quoted field, and names it', async () => {
    const p = read(`${fixture}"2024,06,075\n`);
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow(/we2024a\.txt.*ends inside a quoted field/);
  });

  it('reads San Francisco by size class', async () => {
    const r = await read();
    expect(r.rows).toBe(2);
    expect(r.skipped).toEqual({ 'other-place': 1 });
    expect(r.claims.map((c) => [c.values.sizeClass, c.figures.buildings, c.figures.homes])).toEqual(
      [
        ['1-unit', 27, 27],
        ['2-units', 13, 26],
        ['3-4 units', 4, 12],
        ['5+ units', 10, 705]
      ]
    );
    expect(r.claims[3]).toMatchObject({
      event: 'yearly-total',
      when: { year: 2024 },
      about: { type: 'city', id: 'san-francisco' },
      figures: { value: 387780646, reportedHomes: 705 },
      values: { definition: 'census-bps-new-private-authorised', monthsReported: '12' },
      measure: 'frozen-report',
      row: { source: 'census-bps-place-annual', key: '2024:389000' }
    });
  });

  it('gives the four claims one row and distinct ids', async () => {
    const r = await read();
    expect(new Set(r.claims.map((c) => c.row.row)).size).toBe(1);
    expect(new Set(r.claims.map((c) => c.id)).size).toBe(4);
  });

  it('counts a blank record as blank, never as a place', async () => {
    const r = await read(`${fixture.trimEnd()}\n \n\n`);
    expect(r.skipped).toEqual({ 'other-place': 1, blank: 2 });
    expect(r.rows).toBe(4);
    expect(r.claims).toHaveLength(4);
  });

  it('refuses a file whose header is not the 2007 layout', async () => {
    const body = fixture.replace('5+ units rep', '5+ units reported');
    await expect(read(body)).rejects.toThrow(CannotRun);
    await expect(read(body)).rejects.toThrow(/census-bps-place-annual.*we2024a\.txt/);
  });

  it('refuses a file whose year column differs from its name', async () => {
    await expect(read(fixture, 'we2023a.txt')).rejects.toThrow(CannotRun);
    await expect(read(fixture, 'we2023a.txt')).rejects.toThrow(/we2023a\.txt.*2024/);
  });

  it('refuses a file with no San Francisco record', async () => {
    const body = lines.filter((l) => !l.includes(',San Francisco,')).join('');
    await expect(read(body)).rejects.toThrow(/we2024a\.txt.*San Francisco/);
  });

  it('refuses a file with two San Francisco records', async () => {
    const sf = lines.find((l) => l.includes(',San Francisco,')) ?? '';
    await expect(read(fixture + sf)).rejects.toThrow(/we2024a\.txt.*San Francisco/);
  });

  it('holds the layout it checks', () => {
    expect(LAYOUT_2007).toHaveLength(2);
    // The first record ends at "5+ units rep" (40 fields); the second runs on to the last Value (41).
    expect(LAYOUT_2007[0]).toHaveLength(40);
    expect(LAYOUT_2007[1]).toHaveLength(41);
  });
});
