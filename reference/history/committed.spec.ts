import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allClaims } from '../lib/evidence';
import { matches, readHistoryRules } from './rules';

const repoRoot = resolve(import.meta.dirname, '../..');
const dataDir = resolve(repoRoot, 'reference/data');
const rules = readHistoryRules(repoRoot);

/** Every source claim about a permit, case or building, once per (source, event, field, values). */
function claimsAboutThings() {
  const seen = new Map<string, Parameters<typeof matches>[1] & { linksToLot: boolean }>();
  for (const c of allClaims(dataDir)) {
    if (c.origin !== 'source') continue;
    if (c.about.type !== 'permit' && c.about.type !== 'case' && c.about.type !== 'building')
      continue;
    const key = JSON.stringify([c.row.source, c.event, c.field, c.values, c.link?.type]);
    if (!seen.has(key))
      seen.set(key, {
        source: c.row.source,
        event: c.event,
        field: c.field,
        values: c.values,
        linksToLot: c.event === 'link' && c.link?.type === 'lot'
      });
  }
  return [...seen.values()];
}

describe('the committed tables against the committed evidence', () => {
  it('places every kind of claim the evidence holds about a thing', () => {
    const placers = [
      ...rules.events.rows.flatMap((r) => r.speaks),
      ...rules.figures.rows.flatMap((r) => r.speaks),
      ...rules.events.noEvent
    ];
    const unplaced = claimsAboutThings()
      // A link to a lot is the lots step's, not an event's.
      .filter((c) => !c.linksToLot)
      .filter((c) => !placers.some((m) => matches(m, c)))
      .map((c) => `${c.source} | ${c.event} | ${c.field}`);
    expect([...new Set(unplaced)].sort()).toEqual([]);
  });

  it('has a row for every inspection code the evidence holds', () => {
    const codes = new Set<string>();
    for (const c of allClaims(dataDir))
      if (c.origin === 'source' && c.event === 'inspection' && c.values.code)
        codes.add(c.values.code);
    expect(codes.size).toBeGreaterThan(0);
    expect([...codes].filter((code) => !(code in rules.inspections.codes)).sort()).toEqual([]);
  });

  it('starts the inspections record where the evidence does', () => {
    let earliest = '9999-99-99';
    for (const c of allClaims(dataDir))
      if (c.origin === 'source' && c.event === 'inspection' && c.when && 'day' in c.when)
        if (c.when.day < earliest) earliest = c.when.day;
    expect(earliest).toBe(rules.inspections.coverageFrom);
  });

  it("gives every State yearly row a year, so a reported figure always has its year's event", () => {
    let withoutYear = 0;
    let rows = 0;
    for (const c of allClaims(dataDir))
      if (
        c.origin === 'source' &&
        c.event === 'status' &&
        c.field === 'YEAR' &&
        c.row.source.startsWith('hcd-apr-table-a')
      ) {
        rows++;
        if (!c.when || !('year' in c.when)) withoutYear++;
      }
    expect(rows).toBeGreaterThan(0);
    expect(withoutYear).toBe(0);
  });
});
