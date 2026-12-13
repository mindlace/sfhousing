import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureInput } from '../test/fixture';
import { inspectionsReader } from './inspections';

const body = readFileSync(
  join(import.meta.dirname, '../test/fixtures/datasf-inspections.json'),
  'utf8'
);
const run = (permits: string[]) =>
  inspectionsReader.read(
    fixtureInput('datasf-inspections', [{ name: 'p.json', body }], {
      scope: { permits: new Set(permits) }
    })
  );

describe('inspectionsReader', () => {
  it('dates each inspection of a housing permit and counts the rest', async () => {
    const r = await run(['201912038490']);
    expect(r.rows).toBe(4);
    // row-yvq4~dabm.rwug is permit 201701137119, outside the scope given.
    expect(r.skipped).toEqual({ 'permit-not-in-evidence': 1 });
    // The file holds the three inspections latest first.
    expect(r.claims.map((c) => [c.when, c.values.kind, c.values.result, c.measure])).toEqual([
      [{ day: '2021-08-16' }, 'REINFORCING STEEL', 'PASSED', 'inspection-schedule'],
      [{ day: '2021-08-13' }, 'REINFORCING STEEL', 'FAILED', 'inspection-schedule'],
      [{ day: '2021-08-06' }, 'REINFORCING STEEL', 'PASSED', 'inspection-schedule']
    ]);
    expect(r.claims[0].row.key).toMatch(/^row-/);
    expect(r.claims[0]).toMatchObject({
      about: { type: 'permit', id: '201912038490' },
      event: 'inspection',
      values: { code: '122', block: '6954', lot: '018' }
    });
  });

  it('keeps the other days as text and does not claim them', async () => {
    const [c] = (await run(['201912038490'])).claims;
    expect(c.values.requestDate).toMatch(/^2021-/);
    expect(c.values.appointmentDate).toMatch(/^2021-/);
  });

  it('keeps no inspection of a permit that is only named, or only in the extracts', async () => {
    const r = await inspectionsReader.read(
      fixtureInput('datasf-inspections', [{ name: 'p.json', body }], {
        scope: {
          permits: new Set(),
          extractPermits: new Set(['201912038490']),
          named: new Set(['201912038490', '201701137119'])
        }
      })
    );
    expect(r.claims).toEqual([]);
    expect(r.skipped).toEqual({ 'permit-not-in-evidence': 4 });
  });

  it('makes no claim when the scope is empty', async () => {
    const r = await run([]);
    expect(r.rows).toBe(4);
    expect(r.claims).toEqual([]);
    expect(r.skipped).toEqual({ 'permit-not-in-evidence': 4 });
  });
});
