import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Option } from '../sim/choice/types';
import { idsHash, inflateRawBody } from './column-file';
import {
  decodeOptionPayload,
  encodeOptionPayload,
  optionTableOf,
  optionTableProblem,
  readOptionTable
} from './option-table';
import { readScenarioParcels, type ScenarioParcels } from './scenario-codec';

/** A file of a dataset built when its files named their version (`fixtures/named/`). */
const published = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/named/${name}`, import.meta.url)));

const option: Option = { type: 'V', form: 'walkup', stories: 4, homes: 12, plates: 0 };
const rows = [
  { options: [], locationValue: 0.5 },
  { options: [option], locationValue: 2.5 }
];
const ids = ['0001001', '0001002'];
const named = { count: 2, id: ids, datasetVersion: 'v-test' } as ScenarioParcels;
const nameless = { ...named, datasetVersion: null };
const table = () => optionTableOf(null, rows, idsHash(ids));

describe('option table and the version name', () => {
  it('round-trips without a version name', () => {
    const t = table();
    const bytes = encodeOptionPayload(t);
    expect(new TextDecoder('latin1').decode(bytes.subarray(0, 4))).toBe('SFHO');
    expect(bytes[4]).toBe(2);
    expect(new DataView(bytes.buffer).getUint32(5, true)).toBe(idsHash(ids));
    expect(new DataView(bytes.buffer).getUint32(9, true)).toBe(2);
    const d = decodeOptionPayload(bytes);
    expect(d).toEqual(t);
    expect(d.datasetVersion).toBeNull();
    expect(d.idsHash).toBe(idsHash(ids));
  });

  it('still reads the form with a name', async () => {
    const body = published('options.bin');
    const payload = await inflateRawBody(body);
    expect(payload[4]).toBe(1);
    const t = await readOptionTable(body);
    const parcels = await readScenarioParcels(published('parcels.bin'));
    expect(t.datasetVersion).toBe('fixture-0');
    expect(t.idsHash).toBeNull();
    expect(encodeOptionPayload(t)).toEqual(payload);
    expect(optionTableProblem(t, parcels)).toBeNull();
    expect(optionTableProblem(t, { ...parcels, datasetVersion: null })).toBeNull();
  });

  it('refuses a table of other lots', () => {
    const t = decodeOptionPayload(encodeOptionPayload(table()));
    for (const parcels of [named, nameless]) {
      expect(optionTableProblem(t, parcels)).toBeNull();
      expect(optionTableProblem(t, { ...parcels, id: [ids[0], '0001003'] })).toMatch(/lot list/);
    }
  });

  it('refuses to write a table with neither a name nor a lot list hash', () => {
    expect(() => encodeOptionPayload(optionTableOf(null, rows))).toThrow(RangeError);
    expect(() => encodeOptionPayload(optionTableOf('fixture-0', rows, 1))).toThrow(RangeError);
  });

  it('refuses a payload cut inside the lot list hash', () => {
    const bytes = encodeOptionPayload(table());
    expect(() => decodeOptionPayload(bytes.subarray(0, 7))).toThrow('options: truncated');
  });
});
