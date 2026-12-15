import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import { parseCsvText } from '../lib/csv';
import { fixtureInput } from '../test/fixture';
import { stateAReader, stateA2Reader } from './state';

const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, '../test/fixtures', name), 'utf8');
const a2Fixture = fixture('hcd-apr-table-a2.csv');
const aFixture = fixture('hcd-apr-table-a.csv');

const readA2 = (body = a2Fixture) =>
  stateA2Reader.read(fixtureInput('hcd-apr-table-a2', [{ name: 'tablea2.csv', body }]));
const readA = (body = aFixture) =>
  stateAReader.read(fixtureInput('hcd-apr-table-a', [{ name: 'tablea.csv', body }]));
const a2 = () => readA2();

describe('stateA2Reader', () => {
  it('cannot run on a file that ends inside a quoted field, and names it', async () => {
    const p = readA2(`${a2Fixture}"SAN FRANCISCO,2024\n`);
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow(/tablea2\.csv.*ends inside a quoted field/);
  });

  it('reads San Francisco rows only, counting the rest', async () => {
    const r = await a2();
    expect(r.rows).toBe(6);
    // Stanislaus County and South San Francisco (whose name holds the City's) are both other places.
    expect(r.skipped).toEqual({ 'other-jurisdiction': 2 });
    expect(r.claims.some((c) => c.values.address === '111 MANOR DR')).toBe(false);
  });

  it('marks the placeholder permit day and keeps it', async () => {
    const issued = (await a2()).claims.filter((c) => c.event === 'issued');
    // 351 Friedell St (201910083919) carries the same day but has a City permit: not marked.
    expect(issued.map((c) => [c.about.id, c.when, c.implausible?.rule ?? null])).toEqual([
      ['Academe 198', { day: '2023-02-01' }, 'days/v1/placeholder'],
      ['201910073782', { day: '2023-02-01' }, 'days/v1/placeholder'],
      ['201910073784', { day: '2023-02-01' }, 'days/v1/placeholder'],
      ['201910083919', { day: '2023-02-01' }, null]
    ]);
  });

  it('reads a building the City did not permit, its homes and its lot', async () => {
    const c = (await a2()).claims.filter((x) => x.about.id === 'Academe 198');
    expect(c.find((x) => x.event === 'certificate')).toMatchObject({
      about: { type: 'building' },
      when: { day: '2023-08-15' },
      figures: { aboveModIncome: 657, modIncomeDr: 0, homes: 657 },
      measure: 'state-report'
    });
    expect(c.find((x) => x.event === 'link')?.link).toEqual({ type: 'lot', id: '0347017' });
  });

  it('reads the status row with its year, key and values', async () => {
    const r = await a2();
    const s = r.claims.find((c) => c.event === 'status' && c.about.id === '201910073782');
    expect(s).toMatchObject({
      about: { type: 'permit', id: '201910073782' },
      when: { year: 2023 },
      field: 'YEAR',
      row: { source: 'hcd-apr-table-a2', row: 2, key: '2023:201910073782' },
      figures: { demolished: 0, densityBonus: 0 },
      values: {
        unitCategory: '5+',
        tenure: 'Renter',
        apn: '8719B002',
        address: '1011 3rd St',
        trackingId: '201910073782',
        sb35: 'NONE'
      }
    });
    // the lot is a link, not the subject, when the tracking id names the subject
    expect(r.claims.find((c) => c.event === 'link' && c.about.id === '201910073782')?.link).toEqual(
      {
        type: 'lot',
        id: '8719B002'
      }
    );
  });

  it('dates the entitlement, permit and certificate with their tiers summed to homes', async () => {
    const r = await a2();
    const cert = r.claims.find((c) => c.event === 'certificate' && c.about.id === '201910073782');
    expect(cert).toMatchObject({
      when: { day: '2023-06-15' },
      figures: { modIncomeDr: 64, aboveModIncome: 219, homes: 283 }
    });
    // A source with no certificate day makes no certificate claim.
    expect(r.claims.some((c) => c.event === 'certificate' && c.about.id === '201910073784')).toBe(
      false
    );
    // The Stanislaus row is skipped whole.
    expect(r.claims.some((c) => c.row.row === 5)).toBe(false);
  });

  it("measures every claim, entitled ones too, as the State's report", async () => {
    // Real row, one cell set: no fixture row carries an entitlement day.
    const [head, ...rows] = parseCsvText(a2Fixture);
    const at = head.indexOf('ENT_APPROVE_DT1');
    const row = rows.find((x) => x[head.indexOf('JURS_TRACKING_ID')] === 'Academe 198')!;
    row[at] = '2022-05-04';
    const quote = (v: string) => `"${v.replaceAll('"', '""')}"`;
    const body = [head, ...rows].map((x) => x.map(quote).join(',')).join('\n') + '\n';
    const claims = (await readA2(body)).claims.filter((c) => c.about.id === 'Academe 198');
    expect(claims.map((c) => [c.event, c.measure])).toEqual(
      expect.arrayContaining([
        ['entitled', 'state-report'],
        ['issued', 'state-report'],
        ['certificate', 'state-report']
      ])
    );
    expect(new Set(claims.map((c) => c.measure))).toEqual(new Set(['state-report']));
    expect(claims.find((c) => c.event === 'entitled')?.when).toEqual({ day: '2022-05-04' });
  });

  it('counts a blank record and keeps the row index of the records after it', async () => {
    const lines = a2Fixture.trimEnd().split('\n');
    const body = [lines[0], '', ...lines.slice(1)].join('\n') + '\n';
    const r = await readA2(body);
    expect(r.rows).toBe(7);
    expect(r.skipped).toEqual({ blank: 1, 'other-jurisdiction': 2 });
    expect(
      r.claims.find((c) => c.about.id === 'Academe 198' && c.event === 'status')?.row.row
    ).toBe(2);
  });
});

describe('stateAReader', () => {
  it('reads Table A with a record that spans lines, rows counted by record', async () => {
    const r = await readA();
    expect(r.rows).toBe(3);
    expect(r.skipped).toEqual({ 'other-jurisdiction': 1 });
    const filed = r.claims.filter((c) => c.event === 'filed');
    expect(filed.map((c) => [c.about, c.when, c.row.row, c.measure])).toEqual([
      [{ type: 'case', id: '2018-006029PRJ' }, { day: '2018-04-20' }, 1, 'state-report'],
      [{ type: 'case', id: '2018-016535PRJ' }, { day: '2018-12-10' }, 2, 'state-report']
    ]);
    const status = r.claims.filter((c) => c.event === 'status');
    expect(status.map((c) => [c.when, c.row.row, c.row.key])).toEqual([
      [{ year: 2018 }, 1, '2018:2018-006029PRJ'],
      [{ year: 2018 }, 2, '2018:2018-016535PRJ']
    ]);
  });

  it('reads the proposed, approved and disapproved homes and the tiers', async () => {
    const [s] = (await readA()).claims.filter((c) => c.event === 'status');
    expect(s.figures).toMatchObject({
      proposedHomes: 98,
      approvedHomes: 98,
      disapprovedHomes: 0,
      vlowIncomeDr: 5,
      lowIncomeDr: 7,
      modIncomeDr: 5,
      aboveModIncome: 81
    });
    expect(s.values).toMatchObject({
      unitCategory: '5+',
      tenure: 'Renter',
      apn: '0345002',
      sb35: 'No',
      trackingId: '2018-006029PRJ'
    });
  });

  it('links the lot beside a case and keeps a record that spans lines whole', async () => {
    const r = await readA();
    expect(r.claims.find((c) => c.event === 'link')?.link).toEqual({
      type: 'lot',
      id: '0345002'
    });
    // Petaluma's multi-line address does not shift the next record: nothing here is read from it.
    expect(r.claims.every((c) => c.row.row <= 2)).toBe(true);
  });
});

describe('state readers keep what a changed file says', () => {
  const quote = (v: string) => `"${v.replaceAll('"', '""')}"`;
  const text = (table: string[][]) => table.map((x) => x.map(quote).join(',')).join('\n') + '\n';
  /** Real fixture text with one cell of one record changed. */
  const edited = (id: string, changes: Record<string, string>) => {
    const [head, ...rows] = parseCsvText(a2Fixture);
    const row = rows.find((x) => x[head.indexOf('JURS_TRACKING_ID')] === id)!;
    for (const [column, value] of Object.entries(changes)) row[head.indexOf(column)] = value;
    return text([head, ...rows]);
  };

  it('gives Table A a status claim with homes, the sum of the tiers', async () => {
    const [s] = (await readA()).claims.filter((c) => c.event === 'status');
    expect(s.figures.homes).toBe(98);
  });

  it('makes a claim with no day when the row says homes and gives no day', async () => {
    // Real row with one cell changed: the certificate day of 201910073782 emptied.
    const r = await readA2(edited('201910073782', { CO_ISSUE_DT1: '' }));
    const cert = r.claims.find((c) => c.event === 'certificate' && c.about.id === '201910073782');
    expect(cert).toMatchObject({ when: null, rawWhen: null, figures: { homes: 283 } });
  });

  it('makes no claim when the day is empty and every tier is zero or absent', async () => {
    const none = (r: Awaited<ReturnType<typeof readA2>>) =>
      r.claims.some((c) => c.event === 'certificate' && c.about.id === '201910073784');
    // 201910073784 has no certificate day and zero tiers in the file.
    expect(none(await a2())).toBe(false);
    // Same row with its tier cells emptied (one cell changed each): still none.
    const cleared = edited('201910073784', { CO_ABOVE_MOD_INCOME: '', CO_MOD_INCOME_DR: '' });
    expect(none(await readA2(cleared))).toBe(false);
  });

  it('reads an empty YEAR as no year, never year 0, and keeps the row', async () => {
    // Real row with one cell changed: the YEAR of 201910073782 emptied.
    const r = await readA2(edited('201910073782', { YEAR: '' }));
    const status = r.claims.filter((c) => c.event === 'status' && c.about.id === '201910073782');
    expect(status.map((c) => [c.when, c.rawWhen])).toEqual([[null, null]]);
    expect(r.claims.some((c) => c.when !== null && 'year' in c.when && c.when.year === 0)).toBe(
      false
    );
    expect(r.skipped).toEqual({ 'other-jurisdiction': 2 });
  });

  it('throws naming the source and every missing column', async () => {
    const [head, ...rows] = parseCsvText(a2Fixture);
    const keep = head.map((h, i) => (['YEAR', 'BP_ISSUE_DT1'].includes(h) ? -1 : i));
    const table = [head, ...rows].map((x) => x.filter((_, i) => keep[i] >= 0));
    const err = await readA2(text(table)).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('hcd-apr-table-a2');
    expect((err as Error).message).toContain('YEAR');
    expect((err as Error).message).toContain('BP_ISSUE_DT1');
  });
});
