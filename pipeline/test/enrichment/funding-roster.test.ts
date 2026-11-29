// The roster's data (money-limited §sec-tests; ruling conductor-17): Figure 2 of the City's sites
// report, the pre-construction 100% affordable pipeline, as rows whose sums the schema computes.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFundingFile, rosterSums } from '../../enrichment/funding-schema';
import { BuildError } from '../../lib/build-error';

const LIVE = resolve(__dirname, '../../enrichment/funding.json');
const FIXTURE = resolve(__dirname, '../fixtures/mini/enrichment/funding.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;

describe("the roster's data", () => {
  it("the live funding data's seven rows give 9,421 homes in 38 developments dated 2025-07-01", () => {
    const f = parseFundingFile(load(LIVE), LIVE);
    expect(f.roster).toBeDefined();
    const roster = f.roster!;
    expect(roster.rows.map((r) => [r.type, r.developments, r.homes, r.rehabilitation])).toEqual([
      ['Sites Acquired in the Market', 13, 2087, false],
      ['Private Development Agreements', 5, 634, false],
      ['HOPE SF', 3, 1415, false],
      ['OCII', 7, 2494, false],
      ['Large Development Agreements on Formerly Publicly-owned Sites', 5, 2320, false],
      ['Individual Publicly-owned Sites', 5, 471, false],
      ['Rehabilitation and Preservation', 21, 3195, true]
    ]);
    expect(roster.asOf).toBe('2025-07-01');
    expect(roster.tier).toBe(1);
    expect(rosterSums(roster)).toEqual({ homes: 9421, developments: 38, rows: 6 });
    expect(roster.cite.page).toContain('p. 23, Figure 2');
    expect(roster.method).toContain(
      'The list includes longer-term DAs and approximately 1,500 seismic retrofit units and ' +
        '400 religious and non-profit owned site units'
    );
  });

  it("a row's homes changed changes the sum", () => {
    const raw = load(LIVE);
    raw.roster.rows[0].homes += 100;
    const f = parseFundingFile(raw, LIVE);
    expect(rosterSums(f.roster!).homes).toBe(9521);
  });

  it('a rehabilitation row is left out of the sums', () => {
    const raw = load(LIVE);
    raw.roster.rows[6].homes += 100;
    expect(rosterSums(parseFundingFile(raw, LIVE).roster!).homes).toBe(9421);
  });

  it('funding data without a roster table parses and has no roster', () => {
    const raw = load(LIVE);
    delete raw.roster;
    expect(parseFundingFile(raw, LIVE).roster).toBeUndefined();
  });

  it('the mini fixture has a roster with a rehabilitation row', () => {
    const f = parseFundingFile(load(FIXTURE), FIXTURE);
    expect(f.roster!.rows.some((r) => r.rehabilitation)).toBe(true);
    expect(f.roster!.cite.url).toContain('fixture.invalid');
    expect(rosterSums(f.roster!).homes).toBeGreaterThan(0);
  });

  it.each([
    ['homes 0', (r: Record<string, unknown>) => (r.homes = 0), 'homes'],
    ['homes not whole', (r: Record<string, unknown>) => (r.homes = 10.5), 'homes'],
    [
      'developments negative',
      (r: Record<string, unknown>) => (r.developments = -1),
      'developments'
    ],
    ['no type', (r: Record<string, unknown>) => (r.type = ''), 'type'],
    ['an extra key', (r: Record<string, unknown>) => (r.total = 1), 'roster.rows[0]']
  ])('a bad row fails the schema: %s', (_name, spoil, where) => {
    const raw = load(LIVE);
    spoil(raw.roster.rows[0]);
    expect(() => parseFundingFile(raw, LIVE)).toThrow(BuildError);
    expect(() => parseFundingFile(raw, LIVE)).toThrow(where);
  });

  it('the rows are non-empty, at least one not rehabilitation, types unique', () => {
    const empty = load(LIVE);
    empty.roster.rows = [];
    expect(() => parseFundingFile(empty, LIVE)).toThrow('roster.rows');
    const rehabOnly = load(LIVE);
    rehabOnly.roster.rows = [rehabOnly.roster.rows[6]];
    expect(() => parseFundingFile(rehabOnly, LIVE)).toThrow('not rehabilitation');
    const twice = load(LIVE);
    twice.roster.rows[1].type = twice.roster.rows[0].type;
    expect(() => parseFundingFile(twice, LIVE)).toThrow('unique');
  });

  it('a stored total is not part of the table: nothing is typed twice', () => {
    const raw = load(LIVE);
    raw.roster.homes = 9421;
    expect(() => parseFundingFile(raw, LIVE)).toThrow(/\$\.roster: .*homes/);
  });
});
