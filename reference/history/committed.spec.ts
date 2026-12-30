import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { allClaims, SPACE_SOURCES } from '../lib/evidence';
import { claim, kase, linkClaim, permit } from '../group/fixture';
import { matches, readHistoryRules, type ClaimMatch } from './rules';
import { useRow } from './space-fixture';

const repoRoot = resolve(import.meta.dirname, '../..');
const dataDir = resolve(repoRoot, 'reference/data');
const rules = readHistoryRules(repoRoot);

const placers: Parameters<typeof matches>[0][] = [
  ...rules.events.rows.flatMap((r) => r.speaks),
  ...rules.figures.rows.flatMap((r) => r.speaks),
  ...rules.floorArea.rows.flatMap((r) => r.speaks.filter((s): s is ClaimMatch => !('words' in s))),
  ...rules.events.noEvent
];
/** The values a table looks at: claims alike in these, source, event and field are placed alike. */
const looked = [
  ...new Set(placers.flatMap((m) => [...Object.keys(m.values ?? {}), ...(m.absent ?? [])]))
];

/** The kinds of claim about a permit, case or building that no table has a place for. */
function kindsOfClaim() {
  const seen = new Map<string, Parameters<typeof matches>[1]>();
  return {
    add(c: Claim): void {
      if (c.origin !== 'source') return;
      if (c.about.type !== 'permit' && c.about.type !== 'case' && c.about.type !== 'building')
        return;
      // A link to a lot is the lots step's, not an event's.
      if (c.event === 'link' && c.link?.type === 'lot') return;
      let key = `${c.row.source}|${c.event}|${c.field}`;
      for (const name of looked) key += `|${c.values[name] ?? ''}`;
      if (!seen.has(key))
        seen.set(key, { source: c.row.source, event: c.event, field: c.field, values: c.values });
    },
    unplaced(): string[] {
      const without = [...seen.values()]
        .filter((c) => !placers.some((m) => matches(m, c)))
        .map((c) => `${c.source} | ${c.event} | ${c.field}`);
      return [...new Set(without)].sort();
    }
  };
}

function unplaced(claims: Iterable<Claim>): string[] {
  const kinds = kindsOfClaim();
  for (const c of claims) kinds.add(c);
  return kinds.unplaced();
}

/** What the tests ask of the committed claims, gathered in the one read they share. */
const committed = {
  kinds: kindsOfClaim(),
  codes: new Set<string>(),
  earliest: '9999-99-99',
  yearRows: 0,
  withoutYear: 0
};
beforeAll(() => {
  for (const c of allClaims(dataDir)) {
    committed.kinds.add(c);
    if (c.origin !== 'source') continue;
    if (c.event === 'inspection') {
      if (c.values.code) committed.codes.add(c.values.code);
      if (c.when && 'day' in c.when && c.when.day < committed.earliest)
        committed.earliest = c.when.day;
    }
    if (c.event === 'status' && c.field === 'YEAR' && c.row.source.startsWith('hcd-apr-table-a')) {
      committed.yearRows++;
      if (!c.when || !('year' in c.when)) committed.withoutYear++;
    }
  }
});

describe('the committed tables against the committed evidence', () => {
  it('places every kind of claim the evidence holds about a thing', () => {
    expect(committed.kinds.unplaced()).toEqual([]);
  });

  it('places every kind of claim the sources of floor area and use make', () => {
    const P = permit('201801010001');
    const C = kase('2016-000001PRJ');
    const [USES, AREAS, OFFICES, LOST] = SPACE_SOURCES;
    const office = (event: 'entitled' | 'decided', entry: string): Claim =>
      claim(OFFICES, C, event, { field: 'entry', values: { entry, period: '2016-2017' } });
    const row = (event: Claim['event'], field: string): Claim =>
      claim(USES, P, event, { field, day: '2018-01-01', values: { permitType: '3' } });
    const made = [
      ...useRow('201801010001', {
        filed: '2018-01-01',
        issued: '2018-02-01',
        completed: '2019-01-01',
        status: 'withdrawn',
        lot: '0001001'
      }),
      row('created', 'permit_creation_date'),
      row('first-construction-document', 'first_construction_document_date'),
      row('activity', 'last_permit_activity_date'),
      claim(AREAS, C, 'status', { field: 'floor_area' }),
      office('entitled', 'approved'),
      office('decided', 'revoked'),
      office('decided', 'moved-to-large'),
      linkClaim(OFFICES, C, P, 'comment'),
      claim(LOST, P, 'completed', { field: 'date', day: '2019-01-01' })
    ];
    expect(new Set(made.map((c) => c.row.source))).toEqual(new Set(SPACE_SOURCES));
    expect(unplaced(made)).toEqual([]);
    expect(unplaced([claim(AREAS, C, 'status', { field: 'other' })])).toEqual([
      `${AREAS} | status | other`
    ]);
  });

  it('has a row for every inspection code the evidence holds', () => {
    expect(committed.codes.size).toBeGreaterThan(0);
    const unknown = [...committed.codes].filter((code) => !(code in rules.inspections.codes));
    expect(unknown.sort()).toEqual([]);
  });

  it('starts the inspections record where the evidence does', () => {
    expect(committed.earliest).toBe(rules.inspections.coverageFrom);
  });

  it("gives every State yearly row a year, so a reported figure always has its year's event", () => {
    expect(committed.yearRows).toBeGreaterThan(0);
    expect(committed.withoutYear).toBe(0);
  });
});
