import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Scope } from '../lib/reader';
import { fixtureInput } from '../test/fixture';
import { permitsCitedReader } from './permits-cited';

/**
 * Every row the City's file holds of Mission Rock's permit, which the extracts hold, and of
 * 20000111784 (an office alteration at 295 Bay St), the first number asked for that a claim names
 * only by a link and that has a row.
 */
const FIXTURE = JSON.parse(
  readFileSync(join(import.meta.dirname, '../test/fixtures/datasf-permits-cited.json'), 'utf8')
) as Record<string, string>[];
const HELD = '201910073782';
const OTHER = '20000111784';
const ALL = [HELD, OTHER];

const rowsOf = (permit: string) => FIXTURE.filter((r) => r.permit_number === permit);
const row = (permit: string, over: Record<string, string> = {}) => ({
  ...rowsOf(permit)[0],
  ...over
});
const MISSION_ROCK =
  'to erect a 24 story, type 1a , 283 residential building with common amenities, vacant ground ' +
  'floor retail spaces.';

function run(asked: string[], rows: object[], scope: Partial<Scope> = {}) {
  return permitsCitedReader.read(
    fixtureInput(
      'datasf-permits-cited',
      [
        { name: 'datasf-permits-cited.asked.json', body: JSON.stringify(asked) },
        { name: 'datasf-permits-cited.page-000.json', body: JSON.stringify(rows) }
      ],
      { scope }
    )
  );
}

describe('permitsCitedReader', () => {
  it('is filed by the year of its key and does not widen the permits scope', () => {
    expect(permitsCitedReader.id).toBe('datasf-permits-cited');
    expect(permitsCitedReader.scopes).toBe(false);
    expect(permitsCitedReader.split ?? 'key-year').toBe('key-year');
  });

  it('adds only the description to a permit the extracts hold', async () => {
    const r = await run(ALL, FIXTURE, { extractPermits: new Set([HELD]) });
    expect(r.rows).toBe(4);
    expect(r.skipped).toEqual({});
    const held = r.claims.filter((c) => c.about.id === HELD);
    expect(held).toHaveLength(2);
    for (const c of held) {
      expect(c).toEqual({
        id: expect.any(String),
        origin: 'source',
        about: { type: 'permit', id: HELD },
        event: 'status',
        when: null,
        rawWhen: null,
        implausible: null,
        field: 'description',
        figures: {},
        values: { description: MISSION_ROCK },
        link: null,
        tag: 'description',
        measure: 'permit-desk',
        row: expect.objectContaining({ source: 'datasf-permits-cited', key: HELD })
      });
    }
    expect(held.map((c) => c.row.row)).toEqual([2, 3]);
  });

  it('reads a permit the extracts do not hold as the permit reader does, with its description', async () => {
    const r = await run(ALL, FIXTURE, { extractPermits: new Set([HELD]) });
    const other = r.claims.filter((c) => c.about.id === OTHER);
    // Two rows (295 and 299 Bay St), each a row claim, six days and its lot.
    expect(other.map((c) => c.tag)).toEqual(
      Array(2)
        .fill([
          'status',
          'filed',
          'created',
          'issued',
          'first-construction-document',
          'completed',
          'activity',
          'link:lot'
        ])
        .flat()
    );
    expect(other[0]).toMatchObject({
      event: 'status',
      when: { day: '2001-06-05' },
      field: 'status_date',
      figures: { proposedHomes: 0, existingHomes: 0, stories: 4, estimatedCost: 600000 },
      values: {
        status: 'complete',
        permitType: '3',
        streetNumber: '295',
        streetName: 'Bay',
        description:
          'change theatre to ofice on ground floor, ground floor to become two levels, 2nd & 3rd ' +
          'office use'
      },
      row: { key: OTHER, row: 0 }
    });
    expect(other.find((c) => c.event === 'issued')?.when).toEqual({ day: '2000-03-06' });
    expect(other.find((c) => c.event === 'link')?.link).toEqual({ type: 'lot', id: '0040017' });
    // The same row read with nothing held: the held permit is read in full too.
    const open = await run(ALL, FIXTURE);
    expect(open.claims.filter((c) => c.about.id === HELD && c.event === 'status')).toHaveLength(2);
    expect(open.claims.find((c) => c.about.id === HELD)?.values.description).toBe(MISSION_ROCK);
  });

  it("counts the numbers asked for that the City's file does not hold", async () => {
    const r = await run([...ALL, '200000012517', '200001059659'], FIXTURE);
    expect(r.notes).toEqual({ asked: 4, 'asked-not-found': 2, 'not-asked': 0 });
  });

  it('counts the numbers the other sources name that were not asked for', async () => {
    const r = await run(['A'], [], { named: new Set(['A', 'B']) });
    expect(r.rows).toBe(0);
    expect(r.notes).toEqual({ asked: 1, 'asked-not-found': 1, 'not-asked': 1 });
  });

  it("counts a held permit's row with no description as skipped", async () => {
    const r = await run([HELD], [row(HELD, { description: ' ' }), row(HELD)], {
      extractPermits: new Set([HELD])
    });
    expect(r.rows).toBe(2);
    expect(r.skipped).toEqual({ 'held-no-description': 1 });
    expect(r.claims.map((c) => c.row.row)).toEqual([1]);
  });

  it('counts a row with no permit number as skipped', async () => {
    const r = await run([OTHER], [row(OTHER, { permit_number: ' ' }), row(OTHER)]);
    expect(r.skipped).toEqual({ 'no-id': 1 });
    expect(r.claims.every((c) => c.row.row === 1)).toBe(true);
  });

  it('cannot run when the first locked file is not the asked list', async () => {
    const input = fixtureInput('datasf-permits-cited', [
      { name: 'datasf-permits-cited.page-000.json', body: JSON.stringify([row(OTHER)]) }
    ]);
    await expect(permitsCitedReader.read(input)).rejects.toThrow(/asked/);
  });
});
