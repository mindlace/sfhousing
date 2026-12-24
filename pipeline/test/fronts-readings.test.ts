import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readReadings } from '../lib/fronts/readings';

const TSV = readFileSync(join(import.meta.dirname, '../fronts/readings.tsv'), 'utf8');

/** The header and one row, with some cells replaced by column name. */
function oneRow(over: Record<string, string>): string {
  const [header, first] = TSV.split('\n');
  const names = header.split('\t');
  const cells = first.split('\t').map((v, i) => over[names[i]] ?? v);
  return `${header}\n${cells.join('\t')}\n`;
}

describe('readReadings', () => {
  it('reads 25,379 houses, each with a street', () => {
    const readings = readReadings(TSV);
    expect(readings.size).toBe(25_379);
    for (const [lot, r] of readings) {
      if (r.lot !== lot || !/^\d+$/.test(r.cnn)) throw new Error(`bad reading for ${lot}`);
    }
  });

  // The spec's table counts only the readings whose lot has a recorded build year (182 fewer).
  it('gives the counts of the table by type', () => {
    const counts: Record<string, number> = {};
    for (const r of readReadings(TSV).values()) counts[r.type] = (counts[r.type] ?? 0) + 1;
    expect(counts).toEqual({
      GB: 1_696,
      CT: 849,
      FC: 1_692,
      FCB: 5_644,
      SH: 1_298,
      DH: 1_226,
      MR: 2_428,
      SS: 1_455,
      OG: 1_720,
      PB: 995,
      MB: 2_187,
      AP: 2_835,
      CO: 824,
      OT: 530
    });
  });

  it('reads every field of a house', () => {
    expect(readReadings(TSV).get('0013006')).toEqual({
      lot: '0013006',
      cnn: expect.stringMatching(/^\d+$/),
      type: 'CO',
      floors: 3,
      roof: 'shaped',
      bay: 'none',
      bays: 0,
      doorSide: null,
      doorLevel: 'ground',
      entry: 'recessed',
      stair: 'none',
      garage: 'none',
      shop: true,
      overhang: false,
      tone: 'mid',
      note: 'arched attraction building'
    });
  });

  it('reads "?" as null and refuses an unknown code', () => {
    const unknown = Object.fromEntries(
      'stories roof bay nbay doorside doorlevel entry stair garage shop overhang tone'
        .split(' ')
        .map((name) => [name, '?'])
    );
    const [r] = readReadings(oneRow({ ...unknown, lot: '1234005', note: '-' })).values();
    expect(r).toEqual({
      lot: '1234005',
      cnn: r.cnn,
      type: 'CO',
      floors: null,
      roof: null,
      bay: null,
      bays: null,
      doorSide: null,
      doorLevel: null,
      entry: null,
      stair: null,
      garage: null,
      shop: null,
      overhang: null,
      tone: null,
      note: ''
    });
    expect(() => readReadings(oneRow({ lot: '1234005', type: 'XX' }))).toThrow(/1234005.*XX/);
    expect(() => readReadings(oneRow({ lot: '1234005', tone: 'purple' }))).toThrow(/1234005.*tone/);
    expect(() => readReadings(oneRow({ lot: '1234005', stories: 'two' }))).toThrow(/1234005/);
    expect(() => readReadings(oneRow({ lot: '1234005', cnn: '' }))).toThrow(/1234005.*cnn/);
  });

  it('reads the guide\'s "other" as null, since no front draws it', () => {
    const [r] = readReadings(oneRow({ roof: 'other', bay: 'other' })).values();
    expect([r.roof, r.bay]).toEqual([null, null]);
  });

  it('refuses a missing column and a lot read twice', () => {
    expect(() => readReadings('lot\ttype\n0001001\tGB\n')).toThrow(/column/);
    const row = oneRow({});
    expect(() => readReadings(row + row.split('\n')[1] + '\n')).toThrow(/twice/);
  });
});
