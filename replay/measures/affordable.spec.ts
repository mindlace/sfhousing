import { describe, expect, it } from 'vitest';
import type { Project, Thing } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { affordable, mostlyAffordable } from './affordable';

const thing = (
  homes: number | null,
  affordableHomes: number | null,
  over: Omit<Partial<Thing>, 'events'> = {}
) =>
  building({
    homes,
    figures:
      affordableHomes === null
        ? []
        : [{ name: 'affordable-homes', value: affordableHomes, when: null }],
    events: { authorised: '2010-01-01' },
    ...over
  });

describe('affordable', () => {
  it('counts a building half affordable or more', () => {
    const [half, under, unknown] = [thing(10, 5), thing(10, 4), thing(10, null)];
    const project: Project = { id: 'p', things: [half, under, unknown] };
    expect(mostlyAffordable(project)).toEqual(new Set([half.id]));
  });

  it("counts a building whose project's Planning case is half affordable", () => {
    const b = thing(100, null);
    const application = thing(200, 150, { kind: 'planning-case' });
    expect(mostlyAffordable({ id: 'p', things: [application, b] })).toEqual(new Set([b.id]));
    // A case a fifth affordable does not, though its homes are many beside the building's.
    const market = thing(1000, 200, { kind: 'planning-case' });
    expect(mostlyAffordable({ id: 'q', things: [market, b] })).toEqual(new Set());
  });

  it('reads pace and irregularity apart for the two groups', () => {
    const got = affordable.read(historyOf([thing(10, 10), thing(30, 0), thing(5, null)]), CONTEXT);
    expect(cellOf(got, 'affordable/mostly-homes-authorised', '2010')).toMatchObject({ value: 10 });
    expect(cellOf(got, 'affordable/rest-homes-authorised', '2010')).toMatchObject({ value: 35 });
    expect(cellOf(got, 'affordable/rest-buildings-authorised', '2010')).toMatchObject({
      value: 2
    });
    expect(cellOf(got, 'affordable/mostly-buildings-completed', '2010')).toMatchObject({
      value: 0
    });
    expect(cellOf(got, 'affordable/mostly-irregularity-largest-share', '1%')).toMatchObject({
      value: 1,
      n: 1
    });
    expect(
      cellOf(got, 'affordable/rest-irregularity-homes-authorised', 'follows-last')
    ).toBeDefined();
    expect(cellOf(got, 'affordable/mostly-irregularity-homes-completed', 'year-on-year')).toEqual({
      line: 'affordable/mostly-irregularity-homes-completed',
      cell: 'year-on-year',
      value: null,
      low: null,
      high: null,
      n: 0
    });
  });

  it('names fourteen lines, none with many records', () => {
    expect(affordable.lines).toHaveLength(14);
    expect(affordable.lines.every((l) => !l.manyRecords && l.family === 'affordable')).toBe(true);
  });
});
