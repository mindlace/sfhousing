import { describe, expect, it } from 'vitest';
import { readReferenceLock } from '../lib/catalogue';
import { allClaims } from '../lib/evidence';
import { dataDir } from '../lib/store';
import { handInput, repoRoot } from '../test/fixture';
import {
  allocationFaults,
  downtownPlanFaults,
  officeAllocationsReader,
  officesLostFaults,
  officesLostReader,
  readDowntownPlan,
  readOfficeAllocations,
  readOfficesLost,
  type OfficeAllocations
} from './office-lists';

const a = readOfficeAllocations(repoRoot);
const lost = readOfficesLost(repoRoot);
const plan = readDowntownPlan(repoRoot);

/** The permit desk's own extracts. */
const PERMIT_SOURCES = [
  'datasf-permits-named',
  'datasf-permits-cited',
  'datasf-permits-demolition',
  'datasf-permits-unit-change'
];

const sum = (rows: { squareFeet: number | null }[]) =>
  rows.reduce((n, r) => n + (r.squareFeet ?? 0), 0);
const rowsOf = (o: OfficeAllocations, cap: string) => o.rows.filter((r) => r.cap === cap);
const yearOf = (o: OfficeAllocations, cap: string, period: string) =>
  o.years.find((y) => y.cap === cap && y.period === period)!;
const lockedSha = (id: string) =>
  readReferenceLock(repoRoot).sources.find((s) => s.id === id)?.files[0].sha256;

describe('the list of the yearly office limit, as committed', () => {
  it('adds to every total it prints, or says by how much it does not', () => {
    expect(allocationFaults(a)).toEqual([]);
    expect(sum(rowsOf(a, 'small'))).toBe(2_507_848);
    expect(a.closing).toEqual({ small: 642_152, large: 239_798 });
    expect(yearOf(a, 'large', '2012-2013').allocated).toBe(3_610_469);
    expect(yearOf(a, 'large', '2018-2019').allocated).toBe(2_870_714);
    // 42 periods for each cap.
    expect(a.years.length).toBe(84);
    expect(a.totals.filter((t) => t.disagrees).map((t) => [t.printed, t.disagrees?.rows])).toEqual([
      [29_087_507, 29_087_508],
      [239_798, 239_797]
    ]);
  });

  it('holds every row and total of the pages', () => {
    expect(a.rows).toHaveLength(220);
    expect(a.statuses).toHaveLength(211);
    expect(a.totals.map((t) => t.name)).toEqual([
      'small allocated',
      'large allocated',
      'central-soma-reserve 2020-2021',
      'central-soma-reserve 2021-2022',
      'central-soma-reserve allocated',
      'housing-balance-reserve 2021-2022',
      'housing-balance-reserve allocated',
      'small available',
      'large available',
      'central-soma-reserve available'
    ]);
  });

  it('takes a tenth of a reserve approval, rounded, for each deduction', () => {
    const approved = new Map(
      a.rows
        .filter((r) => r.cap.endsWith('reserve'))
        .map((r) => [r.caseId, Math.round(r.squareFeet / 10)])
    );
    const deductions = a.rows.filter((r) => r.entry === 'deduction');
    expect(deductions).toHaveLength(28);
    expect(deductions.filter((r) => approved.get(r.caseId) !== r.squareFeet)).toEqual([]);
  });

  it('was read from the locked document, and gives its claims', async () => {
    expect(a.document.sha256).toBe(lockedSha('sfplanning-office-allocations'));
    const r = await officeAllocationsReader.read(handInput(officeAllocationsReader.id));
    const allocated = r.claims.filter((c) => c.event !== 'link');
    expect(allocated).toHaveLength(165);
    expect(allocated.filter((c) => c.when !== null)).toHaveLength(150);
    expect(r.skipped).toMatchObject({ deduction: 28, 'counted-elsewhere': 17 });
    const small = allocated.find((c) => c.row.key === 'small-2020-2021-7');
    expect(small?.values.motion).toBe('20958');
  });

  it('takes each day from a claim the evidence holds, with that day', () => {
    const from = a.rows.flatMap((r) => (r.day?.from.includes('#') ? [r.day] : []));
    expect(from).toHaveLength(147);
    const wanted = new Set(from.map((d) => d.from));
    const sources = [...new Set(from.map((d) => d.from.split('#')[0]))];
    const held = new Map<string, unknown>();
    for (const c of allClaims(dataDir(repoRoot), { sources })) {
      if (wanted.has(c.id)) held.set(c.id, c.when);
    }
    expect(from.filter((d) => (held.get(d.from) as { day?: string })?.day !== d.day)).toEqual([]);
  });

  it('gives back small space only to the large limit', () => {
    const moved = a.rows.filter((r) => r.entry === 'moved-to-large');
    expect(moved.map((r) => [r.cap, r.address, r.squareFeet])).toEqual([
      ['small', '30 Van Ness Avenue', -49_999],
      ['small', '530 Sansome Street', -40_500],
      ['small', '1450 Owens Street', -49_999],
      ['small', '120 Stockton Street', -49_999]
    ]);
  });
});

describe('the offices lost, as committed', () => {
  it('adds to the total it prints', () => {
    expect(officesLostFaults(lost)).toEqual([]);
    expect(lost.totals).toHaveLength(1);
    expect(sum(lost.rows)).toBe(2_322_387);
    expect(lost.document.sha256).toBe(lockedSha('sfplanning-offices-lost'));
  });

  it('gives a day the evidence matches to those permits alone, and any other to the row', async () => {
    const several = lost.rows.filter((x) => x.permits.length > 1);
    const permits = new Set(several.flatMap((x) => x.permits));
    const completed = new Set<string>();
    for (const c of allClaims(dataDir(repoRoot), { sources: PERMIT_SOURCES })) {
      if (c.event !== 'completed' || !permits.has(c.about.id)) continue;
      if (c.when && 'day' in c.when) completed.add(`${c.about.id} ${c.when.day}`);
    }
    const r = await officesLostReader.read(handInput(officesLostReader.id));
    const given = new Map(r.claims.map((c) => [c.about.id, c.when]));
    const wrong = several.flatMap((x) => {
      const printed = [...new Set([x.day!, ...Object.values(x.permitDays ?? {})])];
      const matches = (permit: string, day: string) => completed.has(`${permit} ${day}`);
      const own = printed.filter((day) => !x.permits.some((p) => matches(p, day)));
      return x.permits.filter((p) => {
        // Its own matched day, else a printed day that no permit matches, else none.
        const day = printed.find((d) => matches(p, d)) ?? own[0];
        return JSON.stringify(given.get(p)) !== JSON.stringify(day ? { day } : null);
      });
    });
    expect(several).toHaveLength(6);
    expect(wrong).toEqual([]);
    expect(given.get('201801229151')).toBeNull();
    expect(given.get('200011044925')).toEqual({ day: '2006-08-21' });
  });

  it('gives a claim a permit', async () => {
    const r = await officesLostReader.read(handInput(officesLostReader.id));
    expect(r.claims).toHaveLength(lost.rows.flatMap((x) => x.permits).length);
    expect(r.notes).toEqual({
      'figure-of-several-permits': lost.rows.filter((x) => x.permits.length > 1).length
    });
  });
});

describe('the Downtown Plan tables, as committed', () => {
  it('add to every total they print, or say by how much they do not', () => {
    expect(downtownPlanFaults(plan)).toEqual([]);
    expect(sum(plan.offices.filter((r) => r.year <= 2009))).toBe(55_547_593);
    expect(sum(plan.shops)).toBe(2_740_081);
    expect(sum(plan.hotels)).toBe(3_773_604);
    expect(plan.document.sha256).toBe(lockedSha('sfplanning-downtown-plan-2009'));
  });

  it('state the four totals that their own rows do not give', () => {
    expect(
      plan.totals.filter((t) => t.disagrees).map((t) => [t.name, t.printed, t.disagrees?.rows])
    ).toEqual([
      ['offices 1985-2009 buildings', 95, 96],
      ['offices in C-3 1965-2009 square feet', 48_446_240, 48_421_240],
      ['offices in C-3 1985-2009 square feet', 12_604_004, 12_579_004],
      ['offices in C-3 1985-2009 buildings', 49, 50]
    ]);
    expect(plan.totals).toHaveLength(15);
  });
});
