import { describe, expect, it } from 'vitest';
import type { Scope } from '../lib/reader';
import { fixtureInput } from '../test/fixture';
import { permitsUseReader } from './permits-use';

const HELD = '201910073782';
const NEW = '202001010001';

/** An office alteration of 10 stories, filed 2015, as the City's file gives it. */
const row = (permit: string, over: Record<string, string> = {}) => ({
  permit_number: permit,
  permit_type: '3',
  block: '0040',
  lot: '017',
  status: 'issued',
  status_date: '2016-03-01T00:00:00.000',
  filed_date: '2015-06-01T00:00:00.000',
  existing_units: '2',
  proposed_units: '2',
  number_of_existing_stories: '10',
  number_of_proposed_stories: '11',
  existing_use: 'office',
  proposed_use: 'retail sales',
  existing_occupancy: 'B',
  proposed_occupancy: 'M',
  adu: 'N',
  description: 'vertical addition',
  ...over
});
const USE_VALUES = {
  existingUse: 'office',
  proposedUse: 'retail sales',
  existingOccupancy: 'B',
  proposedOccupancy: 'M',
  adu: 'N'
};

function run(rows: object[], held: string[] = []) {
  const scope: Partial<Scope> = { held: new Set(held.map((p) => `permit:${p}`)) };
  return permitsUseReader.read(
    fixtureInput(
      'datasf-permits-use',
      [{ name: 'datasf-permits-use.page-000.json', body: JSON.stringify(rows) }],
      { scope }
    )
  );
}

describe('permitsUseReader', () => {
  it('is filed by the year of its key and does not widen the permits scope', () => {
    expect(permitsUseReader.id).toBe('datasf-permits-use');
    expect(permitsUseReader.scopes).toBe(false);
    expect(permitsUseReader.split).toBe('key-year');
  });

  it('adds only the use claim to a held permit', async () => {
    const r = await run([row(HELD)], [HELD]);
    expect(r.skipped).toEqual({});
    expect(r.claims).toEqual([
      {
        id: expect.any(String),
        origin: 'source',
        about: { type: 'permit', id: HELD },
        event: 'status',
        when: null,
        rawWhen: null,
        implausible: null,
        field: 'proposed_use',
        figures: { existingStories: 10 },
        values: USE_VALUES,
        link: null,
        tag: 'use',
        measure: 'permit-desk',
        row: expect.objectContaining({ source: 'datasf-permits-use', key: HELD })
      }
    ]);
  });

  it('reads a permit not held whole, with its use', async () => {
    const r = await run([row(NEW)]);
    expect(r.skipped).toEqual({});
    expect(r.claims.map((c) => c.tag)).toEqual(['status', 'filed', 'link:lot', 'use']);
    expect(r.claims[0].values).toMatchObject({ permitType: '3', description: 'vertical addition' });
    expect(r.claims[3]).toMatchObject({
      values: USE_VALUES,
      figures: { existingStories: 10 }
    });
    expect(r.claims[3].values).not.toHaveProperty('description');
  });

  it('takes no new building, demolition or change of homes from after the held extracts', async () => {
    const r = await run([
      row(NEW, { permit_type: '1' }),
      row(NEW, { permit_type: '6' }),
      row(NEW, { proposed_units: '3' })
    ]);
    expect(r.rows).toBe(3);
    expect(r.claims).toEqual([]);
    expect(r.skipped).toEqual({ 'newer-than-held': 3 });
  });

  it('takes a permit not held whose homes are given on one side only', async () => {
    const r = await run([row(NEW, { existing_units: '' })]);
    expect(r.skipped).toEqual({});
    expect(r.claims.map((c) => c.tag)).toEqual(['status', 'filed', 'link:lot', 'use']);
    expect(r.claims[0].figures).toEqual({ proposedHomes: 2, stories: 11 });
  });

  it('takes no row of a permit not held when any of its rows changes the homes', async () => {
    const other = '202001010002';
    const r = await run([
      row(NEW, { existing_units: '' }),
      row(other),
      row(NEW, { proposed_units: '3' }),
      row(NEW)
    ]);
    expect(r.rows).toBe(4);
    expect(new Set(r.claims.map((c) => c.about.id))).toEqual(new Set([other]));
    expect(r.skipped).toEqual({ 'newer-than-held': 3 });
  });

  it('gives nothing for a blank use, and keeps a 0', async () => {
    const { existing_use: _use, ...rest } = row(HELD, {
      proposed_use: ' ',
      number_of_existing_stories: '0'
    });
    void _use;
    const r = await run([rest], [HELD]);
    expect(r.claims[0].values).not.toHaveProperty('existingUse');
    expect(r.claims[0].values).not.toHaveProperty('proposedUse');
    expect(r.claims[0].figures).toEqual({ existingStories: 0 });
  });

  it('keeps the description of a new building, which no extract holds', async () => {
    const r = await run([row(HELD, { permit_type: '2' })], [HELD]);
    expect(r.claims[0].values).toEqual({ ...USE_VALUES, description: 'vertical addition' });
  });

  it('counts a row with no number', async () => {
    const r = await run([row(' ')]);
    expect(r.claims).toEqual([]);
    expect(r.skipped).toEqual({ 'no-id': 1 });
  });

  it("gives one use claim for each of a permit's addresses", async () => {
    const r = await run([row(HELD), row(HELD)], [HELD]);
    expect(r.claims.map((c) => [c.tag, c.row.row])).toEqual([
      ['use', 0],
      ['use', 1]
    ]);
  });
});
