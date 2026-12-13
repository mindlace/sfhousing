import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureInput } from '../test/fixture';
import { permitRowClaims, permitsReader } from './permits';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../test/fixtures', name), 'utf8');
const newconFixture = fixture('datasf-permits-newcon.json');
const namedFixture = fixture('datasf-permits-named.json');

const read = (id: 'datasf-permits-newcon' | 'datasf-permits-named', file: string) =>
  permitsReader(id).read(fixtureInput(id, [{ name: 'p.json', body: file }]));

describe('permitsReader', () => {
  it('makes one row claim per row, duplicates kept', async () => {
    const r = await read('datasf-permits-newcon', newconFixture);
    const rows = r.claims.filter((c) => c.event === 'status');
    expect(r.rows).toBe(5);
    expect(r.skipped).toEqual({});
    expect(rows.map((c) => c.row.row)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(r.claims.map((c) => c.id)).size).toBe(r.claims.length);
  });

  it('claims only what the row says: Mission Rock was approved and never issued', async () => {
    const r = await read('datasf-permits-newcon', newconFixture);
    const mr = r.claims.filter((c) => c.about.id === '201910073782');
    expect(
      mr.filter((c) => ['issued', 'first-construction-document', 'completed'].includes(c.event))
    ).toEqual([]);
    expect(mr.find((c) => c.event === 'status')).toMatchObject({
      when: { day: '2020-10-26' },
      values: { status: 'approved' },
      figures: { proposedHomes: 283, stories: 24 },
      measure: 'permit-desk'
    });
    expect(mr.find((c) => c.event === 'filed')?.rawWhen).toBe('2019-10-07T15:23:39.000');
    expect(mr.filter((c) => c.event === 'link').map((c) => c.link)).toEqual([
      { type: 'lot', id: '8719B002' },
      { type: 'lot', id: '8719B002' }
    ]);
  });

  it('keeps the first construction document on its own day', async () => {
    const r = await read('datasf-permits-newcon', newconFixture);
    const arkansas = r.claims.filter((c) => c.about.id === '201511021443');
    const day = (event: string) => arkansas.find((c) => c.event === event)?.when;
    expect(day('first-construction-document')).toEqual({ day: '2018-01-17' });
    expect(day('issued')).toEqual({ day: '2016-11-09' });
    expect(arkansas.some((c) => c.event === 'completed')).toBe(false);
  });

  it('reads an alteration with existing homes', async () => {
    const r = await read('datasf-permits-named', namedFixture);
    expect(r.rows).toBe(2);
    const status = r.claims.filter((c) => c.event === 'status');
    expect(status).toHaveLength(2);
    expect(status[0]).toMatchObject({
      about: { type: 'permit', id: '200205317949' },
      when: { day: '2007-09-21' },
      values: { status: 'expired', streetNumber: '1011', streetName: 'Howard' },
      figures: { proposedHomes: 89, existingHomes: 58, stories: 4 },
      row: { key: '200205317949' }
    });
  });

  it('makes a row claim that holds the description only when asked to', () => {
    const input = fixtureInput('datasf-permits-newcon', []);
    const ref = { source: 'datasf-permits-newcon', file: 'f'.repeat(64), row: 0, key: 'k' };
    const r = {
      ...(JSON.parse(newconFixture) as Record<string, unknown>[])[0],
      description: ' d '
    };
    const plain = permitRowClaims(r, ref, input.ctx);
    const described = permitRowClaims(r, ref, input.ctx, { description: true });
    expect(plain[0].values.description).toBeUndefined();
    expect(described[0].values).toEqual({ ...plain[0].values, description: 'd' });
    expect(described.slice(1)).toEqual(plain.slice(1));
    expect(plain.map((c) => c.tag)).toContain('status');
  });

  it('counts a row with no permit number as skipped', async () => {
    const rows = JSON.parse(newconFixture) as Record<string, unknown>[];
    const blank = JSON.stringify([{ ...rows[0], permit_number: ' ' }, rows[1]]);
    const r = await read('datasf-permits-newcon', blank);
    expect(r.rows).toBe(2);
    expect(r.skipped).toEqual({ 'no-id': 1 });
    expect(r.claims.every((c) => c.row.row === 1)).toBe(true);
  });
});
