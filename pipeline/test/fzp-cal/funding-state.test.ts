// Each state stream compiled to a lapsing pool and one grant programme at its award per home
// (money-limited §sec-design-state, §sec-design-state-awards; funding-dates §sec-design-ends).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseFundingFile,
  streamMoney,
  type Cite,
  type FundingFile,
  type StateAwardRow,
  type StateGroup,
  type StateStream
} from '../../enrichment/funding-schema';
import {
  STATE_ARRIVES,
  stateStreamDateProblems,
  type SourceDates
} from '../../enrichment/funding-dates-schema';
import { baselineFunding, fundingBoundsOf, streamAwardsPerHome } from '../../lib/fzp-cal/funding';
import {
  FUNDING_DATES_PATH,
  fundingDatesFindings,
  fundingDatesOf
} from '../../lib/fzp-cal/funding-dates';
import { FIXTURE_CAL, LIVE_CAL } from '../../lib/fzp-cal/config';
import { round6, roundShares } from '../../lib/fzp-cal/round';
import { CalibrationError } from '../../lib/fzp-cal/types';
import { AMI_BANDS, MOHCD_PROGRAM, type AmiBand } from '../../lib/fzp-cal/funding';
import type { RawRow } from '../../project-records/types';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import { inflowArrivals } from '../../../src/lib/sim/world/rules/funding';
import type { Pool } from '../../../src/lib/timelapse/types';
import { MOHCD_DAY } from './mini-cal-input';

const LIVE_PATH = resolve(__dirname, '../../enrichment/funding.json');
const MINI_PATH = resolve(__dirname, '../fixtures/mini/enrichment/funding.json');
const load = (p: string): FundingFile => parseFundingFile(JSON.parse(readFileSync(p, 'utf8')), p);
const live = (): FundingFile => load(LIVE_PATH);
const mini = (): FundingFile => load(MINI_PATH);
const liveDates = (): Record<string, SourceDates> =>
  fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));

const day = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const AS_OF = day('2026-11-27');
const UNCOVERED = 861_525;
const poolOf = (pools: Pool[], id: string): Pool => {
  const p = pools.find((x) => x.id === id);
  if (p === undefined) throw new Error(`no pool ${id}`);
  return p;
};

function mohcdRow(id: string, units: string, bands: Partial<Record<AmiBand, string>>): RawRow {
  const row: RawRow = {
    project_id: id,
    general_housing_program: MOHCD_PROGRAM,
    project_type: 'New Construction',
    total_project_units: units,
    mohcd_affordable_units: units,
    ami_undeclared: '0'
  };
  for (const b of AMI_BANDS) row[b] = bands[b] ?? '0';
  return row;
}
const PER_BAND: RawRow[] = AMI_BANDS.map((b, i) => mohcdRow(`B${i}`, String(i + 1), { [b]: '1' }));

const CITE: Cite = {
  label: 'Synthetic award list',
  url: 'https://fixture.invalid/state',
  page: 'p. 1',
  retrieved: '2026-11-28'
};
const NONE = { kind: 'none' as const, reason: 'No end.', tier: 2 as const, cite: CITE };

function row(round: string, dollars: number, homes: number | null, year = 2024): StateAwardRow {
  return {
    round,
    year,
    projects: dollars > 0 ? [`Project of ${round}`] : [],
    dollars,
    statewideDollars: null,
    homes,
    homesFrom: homes === null ? null : 'list',
    cite: CITE
  };
}

const stream = (id: string, dollarsPerYear: number, awards: StateAwardRow[]): StateStream => ({
  id,
  label: `Stream ${id}`,
  dollarsPerYear,
  awards,
  tier: 2,
  method: `Method of ${id}.`,
  cite: CITE,
  bound: NONE
});

const A = () => stream('A', 1_000_000, [row('A1', 6_000_000, 50), row('A2', 4_000_000, 50)]);
const B = () => stream('B', 2_000_000, [row('B1', 5_000_000, null), row('B2', 1_000_000, null)]);
const C = () => stream('C', 3_000_000, [row('C1', 3_000_000, 20)]);

const synthetic = (streams: StateStream[] = [A(), B(), C()]): StateGroup => ({
  id: 'state',
  label: 'State',
  method: 'Synthetic group.',
  cites: [CITE],
  streams,
  ended: [
    {
      id: 'ended-x',
      label: 'Ended X',
      awards: [row('X1', 2_000_000, 10, 2020)],
      lastAward: '2022-08-31',
      cite: CITE
    }
  ]
});
const withGroup = (g: StateGroup): FundingFile => ({ ...live(), state: g });

describe('streamAwardsPerHome and the stream pools', () => {
  it('each stream compiles to a lapsing state pool and a grant at its award per home', () => {
    const awards = streamAwardsPerHome(synthetic());
    expect(awards.map((a) => a.id)).toEqual(['A', 'B', 'C']);
    expect(awards[0]).toEqual({
      id: 'A',
      perHome: 100_000,
      dollars: 10_000_000,
      homes: 100,
      fromMean: false
    });
    expect(awards[2]).toMatchObject({ id: 'C', perHome: 150_000, fromMean: false });
    const out = baselineFunding(withGroup(synthetic()), PER_BAND, AS_OF, LIVE_CAL, {}, MOHCD_DAY);
    const bf = out.baselineFunding;
    const pool = poolOf(bf.pools, 'A');
    expect(pool).toMatchObject({ id: 'A', kind: 'state', debt: null, leverage: 1 });
    expect('lapse' in pool).toBe(false);
    const prog = bf.programmes.find((p) => p.id === 'baseline-A');
    expect(prog?.pool).toBe('A');
    expect(prog?.instrument).toEqual({ kind: 'grant', share: 0.116073 });
    expect(bf.programmes.find((p) => p.id === 'baseline-C')?.instrument).toEqual({
      kind: 'grant',
      share: 0.17411
    });
  });

  it('a stream with no homes takes the homes-weighted mean of the others', () => {
    const awards = streamAwardsPerHome(synthetic());
    expect(awards[1].fromMean).toBe(true);
    expect(awards[1].perHome).toBe(13_000_000 / 120);
    const bf = baselineFunding(
      withGroup(synthetic()),
      PER_BAND,
      AS_OF,
      LIVE_CAL,
      {},
      MOHCD_DAY
    ).baselineFunding;
    expect(bf.programmes.find((p) => p.id === 'baseline-B')?.instrument).toEqual({
      kind: 'grant',
      share: 0.125746
    });
    const i = bf.pools.findIndex((p) => p.id === 'B');
    expect(bf.provenance[i].method).toContain('takes the homes-weighted mean');
  });

  it('a row whose homes are null leaves its dollars out too', () => {
    const a = A();
    a.awards.push(row('A3', 90_000_000, null));
    const [first] = streamAwardsPerHome(synthetic([a, C()]));
    expect(first).toMatchObject({ perHome: 100_000, dollars: 10_000_000, homes: 100 });
  });

  it('a row of 0 homes is left out and divides by nothing', () => {
    const a = stream('A', 1, [row('A1', 0, 0), row('A2', 4_000_000, 0)]);
    const awards = streamAwardsPerHome(synthetic([a, C()]));
    expect(awards[0]).toMatchObject({ fromMean: true, perHome: 150_000 });
    expect(awards.every((x) => Number.isFinite(x.perHome))).toBe(true);
  });

  it('no stream with homes fails the build', () => {
    expect(() => streamAwardsPerHome(synthetic([B()]))).toThrow(CalibrationError);
    expect(() => streamAwardsPerHome(synthetic([B()]))).toThrow(/state group/);
    expect(() =>
      baselineFunding(withGroup(synthetic([B()])), PER_BAND, AS_OF, LIVE_CAL, {}, MOHCD_DAY)
    ).toThrow(CalibrationError);
  });

  it('an ended programme adds no pool and no programme', () => {
    const bf = baselineFunding(
      withGroup(synthetic()),
      PER_BAND,
      AS_OF,
      LIVE_CAL,
      {},
      MOHCD_DAY
    ).baselineFunding;
    expect(bf.pools.some((p) => p.id === 'ended-x')).toBe(false);
    expect(bf.programmes.some((p) => p.pool === 'ended-x')).toBe(false);
    expect(bf.pools.filter((p) => p.kind === 'state').map((p) => p.id)).toEqual(['A', 'B', 'C']);
  });
});

describe('the live streams', () => {
  const out = () => baselineFunding(live(), PER_BAND, AS_OF, LIVE_CAL, liveDates(), MOHCD_DAY);

  it('the scheduled stream pays its runs and its closing run of 0 lapses what it holds', () => {
    const pool = poolOf(out().baselineFunding.pools, 'state-prop-1-2026');
    expect('lapse' in pool).toBe(false);
    expect(pool.kind).toBe('state');
    expect(pool.inflows).toEqual([
      ...[2028, 2029, 2030, 2031, 2032].map((y) => ({
        kind: 'yearly',
        from: day(`${y}-07-01`),
        to: day(`${y}-07-01`),
        dollarsPerYear: 80_773_858
      })),
      { kind: 'yearly', from: day('2033-07-01'), to: day('2033-07-01'), dollarsPerYear: 0 }
    ]);
    const last = pool.inflows[pool.inflows.length - 1];
    expect(inflowArrivals(last, AS_OF, day('2070-12-31'))).toEqual([day('2033-07-01')]);
  });

  it('the General Fund stream pays one run and lapses on its closing run', () => {
    const pool = poolOf(out().baselineFunding.pools, 'state-mhp-general-fund-2026');
    expect('lapse' in pool).toBe(false);
    expect(pool.inflows).toEqual([
      {
        kind: 'yearly',
        from: day('2028-07-01'),
        to: day('2028-07-01'),
        dollarsPerYear: 12_401_263
      },
      { kind: 'yearly', from: day('2029-07-01'), to: day('2029-07-01'), dollarsPerYear: 0 }
    ]);
  });

  it('a yearly stream with parts compiles from its dollarsPerYear', () => {
    const pool = poolOf(out().baselineFunding.pools, 'state-ahsc');
    expect(pool.inflows).toEqual([
      { kind: 'yearly', from: day('2027-07-01'), to: null, dollarsPerYear: 65_964_133 }
    ]);
    expect('lapse' in pool).toBe(false);
  });

  it('a run ended before the dataset date pays nothing; none left means no programme', () => {
    const at = (iso: string) =>
      baselineFunding(live(), PER_BAND, day(iso), LIVE_CAL, liveDates(), MOHCD_DAY).baselineFunding;
    const in2030 = poolOf(at('2030-01-01').pools, 'state-prop-1-2026');
    expect(in2030.inflows.map((f) => (f.kind === 'yearly' ? f.from : f.day))).toEqual(
      [2030, 2031, 2032, 2033].map((y) => day(`${y}-07-01`))
    );
    const bf2034 = at('2034-01-01');
    expect(poolOf(bf2034.pools, 'state-prop-1-2026').inflows).toEqual([]);
    expect(bf2034.programmes.some((p) => p.pool === 'state-prop-1-2026')).toBe(false);
  });

  it('City and federal shares are as before, and perHome.state prices nothing', () => {
    const f = live();
    const o = out();
    const { perHome } = f;
    const weight = f.city.sources.reduce((a, s) => a + s.dollarsPerYear, 0);
    const before = roundShares([
      ...f.city.sources.map((s) => (perHome.city * s.dollarsPerYear) / weight),
      perHome.state,
      perHome.federal
    ]);
    const expected = [...before.slice(0, f.city.sources.length), before[before.length - 1]];
    const shares = o.report.rows.filter((r) => r.kind !== 'state').map((r) => r.share);
    expect(shares).toEqual(expected);
    const stateShare = round6(perHome.state / UNCOVERED);
    for (const p of o.baselineFunding.programmes) {
      expect(p.instrument.kind === 'grant' && p.instrument.share).not.toBe(stateShare);
    }
    for (const a of streamAwardsPerHome(f.state)) {
      const p = o.baselineFunding.programmes.find((x) => x.pool === a.id);
      expect(p?.instrument).toEqual({ kind: 'grant', share: round6(a.perHome / UNCOVERED) });
    }
  });

  it('the implied homes a year leaves every state pool out', () => {
    const o = out();
    const implied = o.report.rows
      .filter((r) => r.kind !== 'state' && r.programme !== null && r.firstYear > 0)
      .map((r) => r.firstYear / (r.share * UNCOVERED));
    expect(o.report.check.impliedHomesPerYear).toBe(Math.floor(Math.min(...implied) + 0.5));
    const awards = streamAwardsPerHome(live().state);
    for (const s of live().state.streams) {
      const m = streamMoney(s);
      const money = m.dollarsPerYear ?? m.runDollars ?? 0;
      const perHome = awards.find((a) => a.id === s.id)!.perHome;
      const r = o.report.rows.find((x) => x.pool === s.id)!;
      expect(r.impliedHomesPerYear).toBe(Math.floor(money / perHome + 0.5));
    }
    // a synthetic perHome of 100,000 on state-ahsc: 65,964,133 / 100,000 = 659.64 → 660
    const f = live();
    const ahsc = f.state.streams[0];
    ahsc.awards = [row('Synthetic', 10_000_000, 100)];
    const synth = baselineFunding(f, PER_BAND, AS_OF, LIVE_CAL, liveDates(), MOHCD_DAY);
    expect(synth.report.rows.find((x) => x.pool === 'state-ahsc')?.impliedHomesPerYear).toBe(660);
  });

  it('fundingBoundsOf lists City, each stream, then federal', () => {
    const f = live();
    expect(Object.keys(fundingBoundsOf(f))).toEqual([
      ...f.city.sources.map((s) => s.id),
      'state-ahsc',
      'state-prop-1-2026',
      'state-mhp-general-fund-2026',
      'state-tax-credits',
      'federal-tax-credits'
    ]);
    expect(fundingBoundsOf(f)['state-ahsc']).toBe(f.state.streams[0].bound);
  });

  it('a stream entry not arriving 1 July fails', () => {
    expect(STATE_ARRIVES).toEqual({ month: 7, day: 1 });
    const dates = liveDates();
    dates['state-ahsc'] = {
      ...dates['state-ahsc'],
      arrives: { ...dates['state-ahsc'].arrives, month: 10, day: 1 }
    };
    const problems = stateStreamDateProblems(dates, live().state.streams);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('state-ahsc');
    expect(stateStreamDateProblems(liveDates(), live().state.streams)).toEqual([]);
    const run = () => baselineFunding(live(), PER_BAND, AS_OF, LIVE_CAL, dates, MOHCD_DAY);
    expect(run).toThrow(CalibrationError);
    expect(run).toThrow(problems[0]);
  });

  it('a run whose from is not on 1 July fails', () => {
    const s = live().state.streams[1];
    s.schedule![0].from = '2028-06-30';
    expect(stateStreamDateProblems({}, [s])).toHaveLength(1);
  });

  it('every live stream has a dates entry agreeing with its bound', () => {
    const dates = liveDates();
    const f = live();
    expect(fundingDatesFindings(dates, fundingBoundsOf(f))).toEqual({ missing: [], disagree: [] });
    expect(dates['state-ahsc'].ends.basis).toBe('none');
    expect(dates['state-tax-credits'].ends.basis).toBe('none');
    expect(dates['state-prop-1-2026'].ends.basis).toBe('date');
    expect(dates['state-mhp-general-fund-2026'].ends.basis).toBe('date');
    expect('state' in dates).toBe(false);
    for (const s of f.state.streams) {
      expect({ id: s.id, ...dates[s.id].arrives, cite: undefined }).toEqual({
        id: s.id,
        month: 7,
        day: 1,
        cite: undefined
      });
      expect(dates[s.id].ends.cite.url).toBe(s.bound.cite.url);
      expect(dates[s.id].ends.cite.page).toBe(s.bound.cite.page);
      expect(dates[s.id].opening).toBeNull();
    }
    const ids = Object.keys(dates);
    expect(ids.slice(ids.indexOf('state-ahsc'), ids.indexOf('state-ahsc') + 4)).toEqual(
      f.state.streams.map((s) => s.id)
    );
  });
});

describe('the provenance of the streams and the group', () => {
  const out = () => baselineFunding(live(), PER_BAND, AS_OF, LIVE_CAL, liveDates(), MOHCD_DAY);

  it('gives each stream an entry with its label, award per home, share and bound', () => {
    const o = out();
    const bf = o.baselineFunding;
    const f = live();
    const awards = streamAwardsPerHome(f.state);
    for (const s of f.state.streams) {
      const i = bf.pools.findIndex((p) => p.id === s.id);
      const p = bf.provenance[i];
      expect(p.tier).toBe(s.tier);
      expect(p.method.startsWith(s.method)).toBe(true);
      const a = awards.find((x) => x.id === s.id)!;
      expect(p.method).toContain(`$${Math.round(a.perHome).toLocaleString('en-US')} a home`);
      expect(p.n).toBe(s.awards.filter((r) => r.homes !== null && r.homes > 0).length);
      const years = s.awards.map((r) => r.year);
      expect(p.window).toEqual([`${Math.min(...years)}-01-01`, `${Math.max(...years)}-12-31`]);
      for (const r of s.awards) expect(p.sources.some((x) => x.url === r.cite.url)).toBe(true);
    }
    const label = (id: string) => bf.provenance[bf.pools.findIndex((p) => p.id === id)].label;
    expect(label('state-ahsc')).toBe(`${f.state.streams[0].label}: $66.0 million a year (no end)`);
    expect(label('state-prop-1-2026')).toBe(
      `${f.state.streams[1].label}: dated, 5 runs of $80,773,858 (ends 2032-07-01)`
    );
    expect(label('state-mhp-general-fund-2026')).toBe(
      `${f.state.streams[2].label}: dated, 1 run of $12,401,263 (ends 2028-07-01)`
    );
  });

  it('gives the group one tier 4 entry: order, ended, acquisitions and the cross-check', () => {
    const bf = out().baselineFunding;
    const g = bf.provenance.filter((p) => p.label === 'State money: the group');
    expect(g).toHaveLength(1);
    const m = g[0].method;
    expect(g[0].tier).toBe(4);
    expect(m).toContain(
      'Order (tier 4): state-ahsc, state-prop-1-2026, state-mhp-general-fund-2026, state-tax-credits.'
    );
    expect(m).toContain('Ended: state-2018-bonds, $255,761,707, last award 2024-04-15.');
    expect(m).toContain('Homekey Rounds 1 and 2: not read, left out.');
    expect(m).toMatch(/award rows 2018 to 2025, each round counted once: \$[\d,]+\./);
  });

  it('says acquisitions are left out when the group has none', () => {
    const f = live();
    delete f.state.acquisitions;
    const bf = baselineFunding(
      f,
      PER_BAND,
      AS_OF,
      LIVE_CAL,
      liveDates(),
      MOHCD_DAY
    ).baselineFunding;
    const g = bf.provenance.find((p) => p.label === 'State money: the group')!;
    expect(g.method).toContain('Acquisitions: left out.');
  });
});

describe('the mini build', () => {
  it('the mini build compiles every stream with no dates file', () => {
    const f = mini();
    const bf = baselineFunding(f, MOHCD_RAW, AS_OF, FIXTURE_CAL, {}, MOHCD_DAY).baselineFunding;
    expect(bf.pools.filter((p) => p.kind === 'state').map((p) => p.id)).toEqual(
      f.state.streams.map((s) => s.id)
    );
    expect(poolOf(bf.pools, 'state-ahsc').inflows).toEqual([
      { kind: 'yearly', from: AS_OF, to: null, dollarsPerYear: 3_000_000 }
    ]);
    expect(poolOf(bf.pools, 'state-prop-1-2026').inflows).toHaveLength(3);
    for (const s of f.state.streams) {
      expect(bf.programmes.some((p) => p.id === `baseline-${s.id}`)).toBe(true);
    }
  });
});
