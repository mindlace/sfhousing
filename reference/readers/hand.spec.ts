import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readReferenceLock } from '../lib/catalogue';
import { handInput, repoRoot } from '../test/fixture';
import {
  housingInventoryReader,
  housingInventorySchema,
  outsidePermitsReader,
  outsidePermitsSchema
} from './hand';

const readJson = (path: string): unknown => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));
const range = (a: number, b: number): number[] =>
  Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe('the hand-keyed files', () => {
  it('keys every year of Table 2 once, and its columns add up as the report does', () => {
    const t = housingInventorySchema.parse(
      readJson('reference/hand/housing-inventory-2025-table2.json')
    );
    expect(t.rows.map((r) => r.year)).toEqual(range(2006, 2025));
    // Every printed row satisfies completed - demolished + altered = net change (checked 12 Dec 2026).
    expect(t.rows.filter((r) => r.completed - r.demolished + r.altered !== r.netChange)).toEqual(
      []
    );
    expect(t.document).toMatchObject({ page: 17 });
    expect(readReferenceLock(repoRoot).sources.map((s) => s.id)).toContain(t.document.source);
  });

  it('gives every building a document and a quoted line, or says not confirmed', () => {
    const f = outsidePermitsSchema.parse(readJson('reference/hand/outside-permits.json'));
    expect(f.buildings).toHaveLength(7);
    expect(f.buildings.reduce((s, b) => s + b.homes, 0)).toBe(2116);
    // The Port letter's heading as printed, with no section number before it.
    const port = f.buildings.filter((b) => (b.note ?? '').includes('Post-Construction'));
    expect(port.map((b) => b.note)).toEqual([
      expect.stringContaining("under 'Vertical Construction and Post-Construction'")
    ]);
    for (const b of f.buildings) {
      if (b.status === 'confirmed') {
        expect(b.document?.url).toMatch(/^https:\/\//);
        expect(b.quote?.length).toBeGreaterThan(20);
      } else {
        expect([b.quote, (b.note ?? '').length > 0]).toEqual([null, true]);
      }
    }
  });

  it('refuses an entry with a quote and no document, and a confirmed one without either', () => {
    const f = readJson('reference/hand/outside-permits.json') as {
      buildings: Record<string, unknown>[];
    };
    const bad = (over: Record<string, unknown>) => ({
      ...f,
      buildings: [{ ...f.buildings[0], ...over }, ...f.buildings.slice(1)]
    });
    expect(outsidePermitsSchema.safeParse(bad({ document: null })).success).toBe(false);
    expect(outsidePermitsSchema.safeParse(bad({ quote: null })).success).toBe(false);
    expect(
      outsidePermitsSchema.safeParse(
        bad({ status: 'not confirmed', document: null, quote: 'a quote with no document' })
      ).success
    ).toBe(false);
    expect(outsidePermitsSchema.safeParse(bad({})).success).toBe(true);
  });

  it('makes five yearly totals per year', async () => {
    const r = await housingInventoryReader.read(handInput('hand-housing-inventory-2025-table2'));
    expect(r.claims).toHaveLength(100);
    expect(r.rows).toBe(20);
    expect(
      r.claims.find(
        (c) =>
          c.when !== null &&
          'year' in c.when &&
          c.when.year === 2025 &&
          c.values.definition === 'hi-net-authorized'
      )?.figures.homes
    ).toBe(1900);
    const c = r.claims[0];
    expect(c).toMatchObject({
      event: 'yearly-total',
      measure: 'frozen-report',
      about: { type: 'city', id: 'san-francisco' },
      values: { column: 'Net Units Authorized for Construction', page: '17' }
    });
    expect(c.row.file).toMatch(/^[0-9a-f]{64}$/);
  });

  it('claims who permitted each confirmed building and counts the rest', async () => {
    const r = await outsidePermitsReader.read(handInput('hand-outside-permits'));
    expect(r.claims.every((c) => c.event === 'authority' && c.measure === 'own-document')).toBe(
      true
    );
    expect(r.claims.length + (r.skipped['not-confirmed'] ?? 0)).toBe(7);
    expect(r.claims).toHaveLength(3);
    expect(r.rows).toBe(7);
    const academe = r.claims.find((c) => c.about.id === 'Academe 198');
    expect(academe?.when).toEqual({ day: '2018-02-20' });
    // The documents name no home count: the entry's homes stay in the file as context only.
    expect(r.claims.map((c) => c.figures)).toEqual([{}, {}, {}]);
    expect(academe?.values.quote).toContain('not subject to the jurisdiction');
  });
});
