import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commit } from '../lib/claim';
import type { ReaderEntry } from '../lib/reader';
import { handInput } from '../test/fixture';
import {
  allocationFaults,
  downtownPlanFaults,
  officeAllocationsReader,
  officesLostFaults,
  officesLostReader,
  readDowntownPlan,
  readOfficeAllocations,
  readOfficesLost,
  type AllocationRow,
  type AllocationStatus,
  type AllocationYear,
  type DowntownPlan,
  type OfficeAllocations,
  type OfficeLostRow,
  type OfficesLost,
  type PrintedTotal
} from './office-lists';

const SHA = 'a'.repeat(64);

const row = (over: Partial<AllocationRow> = {}): AllocationRow => ({
  id: 'large-2012-2013-1',
  page: 9,
  cap: 'large',
  period: '2012-2013',
  address: '1 Example Street',
  caseId: '2012.0001',
  printedCase: '2012.0001',
  squareFeet: 10,
  entry: 'approved',
  comment: null,
  day: null,
  ...over
});

const year = (over: Partial<AllocationYear> = {}): AllocationYear => ({
  cap: 'large',
  period: '2012-2013',
  page: 9,
  carried: 0,
  limit: 100,
  modification: -20,
  adjusted: 80,
  allocated: 10,
  ...over
});

const status = (over: Partial<AllocationStatus> = {}): AllocationStatus => ({
  page: 21,
  period: '2012-2013',
  caseId: '2012.0001',
  printedCase: '2012.0001',
  address: '1 Example Street',
  apn: '0001-001',
  squareFeet: 10,
  motion: '18700',
  status: 'complete',
  completed: [2015],
  permits: [],
  comment: null,
  ...over
});

/** One large allocation of 10 in one year of 80, and nothing small. */
const allocations = (over: Partial<OfficeAllocations> = {}): OfficeAllocations => ({
  document: { source: 'sfplanning-office-allocations', sha256: SHA, updated: '2026-10-17' },
  rows: [row()],
  years: [
    year(),
    year({ cap: 'small', page: 5, limit: 75, modification: 0, adjusted: 75, allocated: 0 })
  ],
  statuses: [],
  totals: [
    { name: 'large allocated', page: 11, printed: 10 },
    { name: 'large available', page: 11, printed: 70 },
    { name: 'small available', page: 6, printed: 75 }
  ],
  closing: { small: 75, large: 70 },
  ...over
});

const lostRow = (over: Partial<OfficeLostRow> = {}): OfficeLostRow => ({
  page: 3,
  address: '1 Example Street',
  lots: '0001/001',
  how: 'conversion',
  permits: ['201208026344'],
  day: '2016-09-29',
  basis: 'Permit/Plans',
  squareFeet: 100,
  ...over
});

const lost = (rows: OfficeLostRow[], totals: PrintedTotal[] = []): OfficesLost => ({
  document: { source: 'sfplanning-offices-lost', sha256: SHA, dated: '2024-08-30' },
  rows,
  totals
});

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

/** A repository that holds one file. */
function rootWith(path: string, file: unknown): string {
  const root = mkdtempSync(join(tmpdir(), 'office-lists-'));
  temps.push(root);
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), JSON.stringify(file));
  return root;
}
const ALLOCATIONS = 'reference/hand/office-allocations.json';
const LOST = 'reference/hand/offices-lost.json';

const read = (reader: ReaderEntry, path: string, file: unknown) =>
  reader.read({ ...handInput(reader.id), repoRoot: rootWith(path, file) });
const readAllocations = (over: Partial<OfficeAllocations>) =>
  read(officeAllocationsReader, ALLOCATIONS, allocations(over));
const readLost = (rows: OfficeLostRow[]) => read(officesLostReader, LOST, lost(rows));

describe('allocationFaults', () => {
  it('finds none in a file whose rows, years and totals agree', () => {
    expect(allocationFaults(allocations())).toEqual([]);
  });

  it('finds a year whose rows do not add to what it allocated', () => {
    const a = allocations({ years: [year({ allocated: 11 })], totals: [] });
    expect(allocationFaults(a)).toEqual(['large 2012-2013: rows 10, printed 11']);
  });

  it('finds a year that does not carry on from the one before', () => {
    const next = (over: Partial<AllocationYear>) =>
      allocations({
        years: [year(), year({ carried: 70, adjusted: 150, allocated: 0, ...over })],
        totals: []
      });
    expect(allocationFaults(next({ period: '2013-2014' }))).toEqual([]);
    expect(allocationFaults(next({ period: '2013-2014', carried: 60, adjusted: 140 }))).toEqual([
      'large 2013-2014: carried 60, the year before leaves 70'
    ]);
    expect(allocationFaults(next({ period: '2013-2014', adjusted: 151 }))).toEqual([
      'large 2013-2014: carried, limit and modification 150, printed 151'
    ]);
    expect(allocationFaults(next({ period: '2014-2015' }))).toEqual([
      'large: 2014-2015 follows 2012-2013'
    ]);
  });

  it('finds a row whose period has no year', () => {
    const a = allocations({
      rows: [row(), row({ id: 'large-2013-2014-1', period: '2013-2014', squareFeet: 0 })]
    });
    expect(allocationFaults(a)).toEqual(['large-2013-2014-1: no year for large 2013-2014']);
  });

  it('takes a printed total that differs only when the difference is stated exactly', () => {
    const total = (over: Partial<PrintedTotal>) =>
      allocationFaults(
        allocations({ totals: [{ name: 'large allocated', page: 11, printed: 9, ...over }] })
      );
    const why = 'it rounds the tenths';
    expect(total({})).toEqual(['large allocated: rows 10, printed 9']);
    expect(total({ disagrees: { rows: 10, why } })).toEqual([]);
    expect(total({ disagrees: { rows: 11, why } })).toEqual([
      'large allocated: rows 10, stated as 11'
    ]);
    expect(total({ printed: 10, disagrees: { rows: 10, why } })).toEqual([
      'large allocated: rows meet the printed 10, but a difference is stated'
    ]);
  });

  it('holds a reserve to its own rows, a period at a time and in all', () => {
    const reserve = (squareFeet: number, period: string) =>
      row({ id: `r-${period}`, cap: 'central-soma-reserve', period, squareFeet });
    const a = allocations({
      rows: [row(), reserve(300_000, '2020-2021'), reserve(200_000, '2021-2022')],
      totals: [
        { name: 'central-soma-reserve 2020-2021', page: 12, printed: 300_000 },
        { name: 'central-soma-reserve allocated', page: 12, printed: 500_000 },
        { name: 'central-soma-reserve available', page: 12, printed: 1_200_000 }
      ]
    });
    expect(allocationFaults(a)).toEqual([]);
  });

  it('refuses a total it has nothing to hold to, and a closing no total prints', () => {
    const totals = [{ name: 'medium allocated', page: 1, printed: 1 }];
    expect(allocationFaults(allocations({ totals }))).toEqual([
      'medium allocated: nothing to hold it to'
    ]);
    expect(allocationFaults(allocations({ closing: { small: 75, large: 71 } }))).toEqual([
      'large available: closing 71, printed 70'
    ]);
  });
});

describe('readOfficeAllocations', () => {
  const parse = (over: Partial<OfficeAllocations>) =>
    readOfficeAllocations(rootWith(ALLOCATIONS, allocations(over)));

  it('gives the file as it is written', () => {
    expect(parse({})).toEqual(allocations());
  });

  it('refuses a day outside its period', () => {
    const on = (day: string) => () =>
      parse({ rows: [row({ day: { day, from: 'Approved, Motion No. 1' } })] });
    expect(on('2012-10-17')).not.toThrow();
    expect(on('2013-10-16')).not.toThrow();
    expect(on('2012-10-16')).toThrow('large-2012-2013-1: 2012-10-16 is outside 2012-2013');
    expect(on('2013-10-17')).toThrow('large-2012-2013-1: 2013-10-17 is outside 2012-2013');
  });

  it('refuses two rows of one id, and a period that is not one year', () => {
    expect(() => parse({ rows: [row(), row()] })).toThrow('large-2012-2013-1: twice');
    expect(() => parse({ rows: [row({ period: '2012-2014' })] })).toThrow('2012-2014');
  });
});

describe('officeAllocationsReader', () => {
  it('is one file and does not widen the permits scope', () => {
    expect([officeAllocationsReader.split, officeAllocationsReader.scopes]).toEqual([
      'none',
      false
    ]);
    expect([officesLostReader.split, officesLostReader.scopes]).toEqual(['none', false]);
  });

  it("dates an approval by Planning's day, and leaves one with none undated with its period", async () => {
    const from = 'datasf-planning-projects#2012.0001:decided';
    const r = await readAllocations({
      rows: [
        row({ day: { day: '2012-12-06', from } }),
        row({ id: 'large-2012-2013-2', caseId: '2012.0002PRJ', printedCase: '2012.0002' })
      ],
      statuses: [status()]
    });
    expect(r.claims).toHaveLength(2);
    expect(r.claims[0]).toMatchObject({
      about: { type: 'case', id: '2012.0001' },
      event: 'entitled',
      field: 'entry',
      measure: 'planning-cases',
      when: { day: '2012-12-06' },
      implausible: null,
      figures: { officeAllocated: 10 },
      values: {
        entry: 'approved',
        period: '2012-2013',
        cap: 'large',
        motion: '18700',
        page: '9',
        dayFrom: from
      }
    });
    expect(r.claims[1].about.id).toBe('2012.0002PRJ');
    expect(r.claims[1].when).toBeNull();
    expect(r.claims[1].values).toEqual({
      entry: 'approved',
      period: '2012-2013',
      cap: 'large',
      page: '9'
    });
  });

  it('gives an approval revoked, or moved to the large limit, as printed, below zero', async () => {
    const r = await readAllocations({
      rows: [
        row({ entry: 'revoked', squareFeet: -10, comment: 'PC Revocation, Motion No. 20554' }),
        row({ id: 'small-2012-2013-1', cap: 'small', entry: 'moved-to-large', squareFeet: -5 })
      ],
      statuses: [status()]
    });
    expect(r.claims.map((c) => [c.event, c.figures, c.values.motion])).toEqual([
      ['decided', { officeAllocated: -10 }, '20554'],
      // The approval's own motion is not the motion that took it back.
      ['decided', { officeAllocated: -5 }, undefined]
    ]);
  });

  it('takes the motion of the status row that is this approval, or none', async () => {
    const motionOf = async (over: Partial<AllocationRow>, statuses: AllocationStatus[]) =>
      (await readAllocations({ rows: [row(over)], statuses })).claims[0].values.motion;
    const other = status({ squareFeet: 20, motion: '20816', period: '2020-2021' });
    expect(await motionOf({}, [other, status()])).toBe('18700');
    // Two sizes that differ from the row's: the period tells them apart.
    expect(await motionOf({ squareFeet: 9 }, [other, status()])).toBe('18700');
    // An approval that no longer counts still had its own motion, but lends it to no other.
    const lapsed = status({ status: 'does-not-count' });
    expect(await motionOf({}, [lapsed])).toBe('18700');
    expect(await motionOf({ period: '2013-2014' }, [lapsed])).toBeUndefined();
    expect(await motionOf({ squareFeet: 9 }, [lapsed])).toBeUndefined();
    // Two approvals of one size, in two periods.
    const later = status({ motion: '20816', period: '2020-2021' });
    expect(await motionOf({}, [later, status()])).toBe('18700');
    expect(await motionOf({}, [status(), status({ motion: '18701' })])).toBeUndefined();
    expect(await motionOf({ comment: 'Motion No. 21155' }, [status()])).toBe('21155');
    expect(await motionOf({ comment: '5M (Motions 19467 & 19468)' }, [])).toBe('19467 & 19468');
  });

  it('gives no claim for a tenth of a reserve approval', async () => {
    const r = await readAllocations({
      rows: [
        row({ entry: 'deduction', comment: '1st 10%' }),
        row({ id: 'large-2012-2013-2', entry: 'counted-elsewhere', squareFeet: 0 }),
        row({ id: 'large-2012-2013-3', caseId: null, printedCase: 'No Case' })
      ]
    });
    expect(r.claims).toEqual([]);
    expect(r.rows).toBe(3);
    expect(r.skipped).toEqual({ deduction: 1, 'counted-elsewhere': 1, 'no-case': 1 });
  });

  it('gives no link from an approval that does not count', async () => {
    const r = await readAllocations({
      rows: [],
      statuses: [status({ permits: ['200608290851'], status: 'does-not-count' })]
    });
    expect(r.claims).toEqual([]);
    expect(r.skipped).toEqual({ 'status-does-not-count': 1 });
  });

  it('links a case to each permit its status names', async () => {
    const r = await readAllocations({
      rows: [],
      statuses: [
        status({ permits: ['201303132080', '201303132081'] }),
        status({ permits: [] }),
        status({ permits: ['201303132082'] })
      ]
    });
    expect(r.claims.map((c) => [c.event, c.about.id, c.link])).toEqual([
      ['link', '2012.0001', { type: 'permit', id: '201303132080' }],
      ['link', '2012.0001', { type: 'permit', id: '201303132081' }],
      ['link', '2012.0001', { type: 'permit', id: '201303132082' }]
    ]);
    expect(r.claims[0].values).toEqual({ page: '21', status: 'complete' });
    expect(r.skipped).toEqual({ 'status-without-permits': 1 });
    expect(new Set(commit(r.claims).map((c) => c.id)).size).toBe(3);
  });
});

describe('officesLostReader', () => {
  it('gives the office space a permit removed, or converted from offices', async () => {
    const r = await readLost([
      lostRow(),
      lostRow({ how: 'demolition', permits: ['201204067804'], day: undefined, year: 2014 })
    ]);
    expect(r.claims).toMatchObject([
      {
        about: { type: 'permit', id: '201208026344' },
        event: 'completed',
        field: 'date',
        measure: 'planning-cases',
        when: { day: '2016-09-29' },
        figures: { 'floorAreaConvertedFrom:office': 100 },
        values: { how: 'conversion' }
      },
      {
        about: { type: 'permit', id: '201204067804' },
        when: { year: 2014 },
        figures: { 'floorAreaRemoved:office': 100 },
        values: { how: 'demolition' }
      }
    ]);
    expect(r.notes).toEqual({});
  });

  it('gives no figure where one size covers several permits', async () => {
    const r = await readLost([lostRow({ permits: ['201503171042', '201503171048'] })]);
    expect(r.claims.map((c) => [c.about.id, c.when, c.figures])).toEqual([
      ['201503171042', { day: '2016-09-29' }, {}],
      ['201503171048', { day: '2016-09-29' }, {}]
    ]);
    expect(r.notes).toEqual({ 'figure-of-several-permits': 1 });
    expect(new Set(commit(r.claims).map((c) => c.id)).size).toBe(2);
  });

  it('dates each permit by the day printed beside it, and one with none not at all', async () => {
    const r = await readLost([
      lostRow({
        permits: ['201209058914', '201401287280', '201409297591'],
        day: '2015-02-06',
        permitDays: { '201209058914': '2014-05-16', '201401287280': '2015-02-06' }
      })
    ]);
    expect(r.claims.map((c) => c.when)).toEqual([
      { day: '2014-05-16' },
      { day: '2015-02-06' },
      null
    ]);
  });

  it('refuses a row with a day and a year, or with neither', () => {
    const parse = (r: OfficeLostRow) => () => readOfficesLost(rootWith(LOST, lost([r])));
    expect(parse(lostRow())).not.toThrow();
    expect(parse(lostRow({ year: 2016 }))).toThrow('one of day and year');
    expect(parse(lostRow({ day: undefined }))).toThrow('one of day and year');
  });

  it('refuses a completion before the day a permit was filed', () => {
    const parse = (over: Partial<OfficeLostRow>) => () =>
      readOfficesLost(rootWith(LOST, lost([lostRow(over)])));
    const permits = ['201410239763', '201801229151'];
    const fault = '1 Example Street: 201801229151 completed 2017-11-20, before it was filed';
    expect(parse({ permits, day: '2017-11-20' })).toThrow(fault);
    expect(
      parse({ permits, day: '2017-11-20', permitDays: { [permits[1]]: '2017-11-20' } })
    ).toThrow(fault);
    expect(
      parse({ permits, day: '2017-11-20', permitDays: { [permits[0]]: '2017-11-20' } })
    ).not.toThrow();
    expect(parse({ permits: [permits[1]], day: '2018-01-22' })).not.toThrow();
    expect(parse({ permits: [permits[1]], day: undefined, year: 2017 })).toThrow(
      'before it was filed'
    );
    expect(parse({ permits: [permits[1]], day: undefined, year: 2018 })).not.toThrow();
    // The older numbers hold no day.
    expect(parse({ permits: ['9005201'], day: '1980-01-01' })).not.toThrow();
  });

  it('refuses a permit number of no known form', () => {
    const parse = (permit: string) => () =>
      readOfficesLost(rootWith(LOST, lost([lostRow({ permits: [permit] })])));
    expect(parse('9806086S')).not.toThrow();
    expect(parse('20120802634')).not.toThrow();
    expect(parse('2012080263')).toThrow('2012080263 is not a permit number');
    expect(parse('201208026344S')).toThrow('201208026344S is not a permit number');
  });

  it('holds the total to the rows', () => {
    const totals = [{ name: 'square feet', page: 4, printed: 100 }];
    expect(officesLostFaults(lost([lostRow()], totals))).toEqual([]);
    expect(officesLostFaults(lost([lostRow({ squareFeet: 99 })], totals))).toEqual([
      'square feet: rows 99, printed 100'
    ]);
  });
});

describe('downtownPlanFaults', () => {
  const office = {
    page: 44,
    project: 'A',
    address: '1 A',
    squareFeet: 5,
    zoning: 'C-3-O(SD)',
    year: 1984
  };
  const plan = (totals: PrintedTotal[]): DowntownPlan => ({
    document: { source: 'sfplanning-downtown-plan-2009', sha256: SHA },
    offices: [
      office,
      { ...office, zoning: 'SLR', year: 1985 },
      { ...office, year: 2009 },
      { ...office, year: 2010 }
    ],
    shops: [],
    hotels: [
      {
        page: 49,
        address: '1 B',
        year: 2001,
        zoning: 'C-3-R',
        rooms: 7,
        squareFeet: null,
        type: 'Convention',
        redevelopment: true
      }
    ],
    conversions: [],
    totals
  });
  const total = (name: string, printed: number): PrintedTotal => ({ name, page: 47, printed });

  it('leaves the building after 2009 out of the totals to 2009, and knows the downtown zones', () => {
    const totals = [
      total('offices 1965-2009 square feet', 15),
      total('offices 1985-2009 buildings', 2),
      total('offices in C-3 1965-2009 square feet', 10),
      total('offices in C-3 1985-2009 buildings', 1),
      total('hotels square feet', 0),
      total('hotels in C-3 rooms', 7)
    ];
    expect(downtownPlanFaults(plan(totals))).toEqual([]);
    expect(
      readDowntownPlan(rootWith('reference/known/downtown-plan-2009.json', plan(totals)))
    ).toEqual(plan(totals));
  });

  it('names a total the rows do not give', () => {
    expect(downtownPlanFaults(plan([total('offices 1985-2009 buildings', 1)]))).toEqual([
      'offices 1985-2009 buildings: rows 2, printed 1'
    ]);
  });
});
