import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Bound } from '../../enrichment/funding-schema';
import { parseFundingFile } from '../../enrichment/funding-schema';
import type { SourceDates } from '../../enrichment/funding-dates-schema';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import { baselineFunding, boundInflows, scheduleInflows } from '../../lib/fzp-cal/funding';
import { LIVE_CAL } from '../../lib/fzp-cal/config';
import { roundShares } from '../../lib/fzp-cal/round';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import { inflowArrivals } from '../../../src/lib/sim/world/rules/funding';
import {
  CORRECTED_BOUNDS,
  DISAGREEMENT_FAILS,
  FUNDING_DATES_PATH,
  PROP_C_RECORD,
  STATE_PROP_1_RECORD,
  fundingDatesOf,
  basisOf,
  boundSummary,
  boundsOf,
  disagreementSentence,
  fundingDatesFindings,
  fundingDatesLines,
  fundingDatesProblems,
  fundingDatesProblemsOf,
  fundingDatesReport,
  missingSentence,
  type FundingDatesView
} from '../../lib/fzp-cal/funding-dates';
import { dayOf } from '../../../src/lib/sim/world/dates';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import type { Pool } from '../../../src/lib/timelapse/types';
import { MOHCD_DAY } from './mini-cal-input';

const day = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return dayOf(y, m, d);
};
const CITE = {
  label: 'Source',
  url: 'https://example.org/x',
  page: 'p. 3',
  retrieved: '2026-11-01'
};
const BCITE = { ...CITE };
const entry = (basis: SourceDates['ends']['basis'], opening = false): SourceDates => ({
  arrives: { month: 7, day: 1, cite: CITE },
  opening: opening ? { dollars: 1234567, method: 'bond summary', tier: 1, cite: CITE } : null,
  ends: { basis, cite: CITE }
});
const remaining: Bound = {
  kind: 'remaining',
  dollars: 100,
  method: 'm',
  tier: 1,
  cite: BCITE
};
const none: Bound = { kind: 'none', reason: 'r', tier: 1, cite: BCITE };
const pool = (id: string, inflows: Pool['inflows']): Pool => ({
  id,
  kind: 'generalRevenue',
  label: id,
  inflows,
  debt: null,
  leverage: 1
});
const view = (over: Partial<FundingDatesView> = {}): FundingDatesView => ({
  asOf: day('2026-11-27'),
  entries: { a: entry('total'), b: entry('none') },
  bounds: { a: remaining, b: none },
  pools: [],
  ...over
});

describe('funding dates findings', () => {
  it('names a source with no entry', () => {
    const v = view({ entries: { a: entry('total') } });
    expect(fundingDatesFindings(v.entries, v.bounds).missing).toEqual(['b']);
    expect(fundingDatesProblemsOf(v)).toEqual([missingSentence('b')]);
    expect(missingSentence('b')).toBe('funding-dates.json has no entry for source b');
  });
  it('finds an entry saying none for a total', () => {
    const v = view({ entries: { a: entry('none'), b: entry('none') } });
    expect(fundingDatesFindings(v.entries, v.bounds).disagree).toEqual([
      { id: 'a', basis: 'none', kind: 'remaining' }
    ]);
  });
  it('gives a disagreement as a warning line while the sentence is not in force', () => {
    const v = view({ entries: { a: entry('none'), b: entry('none') } });
    const d = { id: 'a', basis: 'none' as const, kind: 'remaining' as const };
    expect(disagreementSentence(d)).toBe(
      'funding-dates.json says a ends by none, but funding.json gives it a bound of kind remaining'
    );
    expect(fundingDatesLines(v)).toContain(`- warning: ${disagreementSentence(d)}`);
    expect(fundingDatesProblemsOf(v)).toEqual(DISAGREEMENT_FAILS ? [disagreementSentence(d)] : []);
  });
  it('maps each bound kind to its basis', () => {
    expect(basisOf('ends')).toBe('date');
    expect(basisOf('remaining')).toBe('total');
    expect(basisOf('none')).toBe('none');
    const v = view();
    expect(fundingDatesFindings(v.entries, v.bounds).disagree).toEqual([]);
  });
  it('gives no problem without a file', () => {
    expect(fundingDatesProblemsOf(view({ entries: {} }))).toEqual([]);
  });
});

describe('funding dates report', () => {
  it('reports arrivals, openings, ends and two years of inflows', () => {
    const v = view({
      entries: { a: entry('total', true), b: entry('none') },
      pools: [
        pool('a', [
          { kind: 'once', day: day('2026-11-27'), dollars: 5 },
          { kind: 'once', day: day('2027-07-01'), dollars: 7 }
        ]),
        pool('b', [])
      ]
    });
    const lines = fundingDatesLines(v);
    expect(lines).toContain('- a inflows: 2026-11 $5; 2027-07 $7');
    expect(lines).toContain('- b inflows: none in two years');
    expect(lines).toContain(
      '- a: arrives 07-01 (Source, p. 3); opening $1,234,567 tier 1; ends by total (Source, p. 3)'
    );
    expect(lines).toContain(
      '- b: arrives 07-01 (Source, p. 3); opening none; ends by none (Source, p. 3)'
    );
  });
  it('reads a source with no entry', () => {
    const lines = fundingDatesLines(view({ entries: { a: entry('total') } }));
    expect(lines).toContain('- b: no entry (arrives on the dataset date, no opening)');
  });
  it('says the City debt record was not found', () => {
    const line =
      '- city-debt opening: the bond summary gives no issued and unspent amount; record not found';
    const b = { 'city-debt': none };
    expect(
      fundingDatesLines(view({ entries: { 'city-debt': entry('none') }, bounds: b }))
    ).toContain(line);
    expect(
      fundingDatesLines(view({ entries: { 'city-debt': entry('none', true) }, bounds: b }))
    ).not.toContain(line);
  });
});

describe('funding dates bounds and hooks', () => {
  it('boundsOf lists City, each state stream, federal', () => {
    const p = 'pipeline/enrichment/funding.json';
    const file = parseFundingFile(JSON.parse(readFileSync(p, 'utf8')), p);
    expect(Object.keys(boundsOf(file))).toEqual([
      ...file.city.sources.map((s) => s.id),
      ...file.state.streams.map((s) => s.id),
      file.federal.id
    ]);
  });
  it('the hooks read the calibration output', () => {
    const out = {
      profile: 'live',
      fundingDates: { a: entry('total') },
      fundingBounds: { a: remaining, b: none },
      calibration: { asOf: day('2026-11-27') }
    } as unknown as CalOutput;
    expect(fundingDatesProblems(out)).toEqual([missingSentence('b')]);
    expect(fundingDatesReport(out)).toContain(
      '- a: arrives 07-01 (Source, p. 3); opening none; ends by total (Source, p. 3)'
    );
  });
  it('fails a live build with no entries, naming every source', () => {
    const out = (profile: string) =>
      ({
        profile,
        fundingDates: {},
        fundingBounds: { a: remaining, b: none },
        calibration: { asOf: day('2026-11-27') }
      }) as unknown as CalOutput;
    expect(fundingDatesProblems(out('live'))).toEqual([missingSentence('a'), missingSentence('b')]);
    expect(fundingDatesReport(out('live'))).toEqual([]);
    expect(fundingDatesProblems(out('fixture'))).toEqual([]);
  });
});

describe('the live entries on the mini fixture', () => {
  const MINI = 'pipeline/test/fixtures/mini/enrichment/funding.json';
  const mini = () => parseFundingFile(JSON.parse(readFileSync(MINI, 'utf8')), MINI);
  const live = () => fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));
  const asOf = day('2026-11-27');
  const inflowsOf = (id: string, at = asOf) => {
    const file = mini();
    const source = file.city.sources.find((s) => s.id === id);
    if (!source) throw new Error(`no mini source ${id}`);
    const entry = live()[id];
    return boundInflows(
      source.bound,
      source.dollarsPerYear,
      at,
      entry.arrives,
      entry.opening?.dollars ?? 0
    );
  };
  const arrivals = (inflows: Pool['inflows'], at: number, horizon: number) =>
    inflows.flatMap((f) => inflowArrivals(f, at, horizon)).sort((a, b) => a - b);

  it('a City source first arrives on 2027-07-01', () => {
    const days = arrivals(inflowsOf('city-ocoh'), asOf, day('2030-12-31'));
    expect(days[0]).toBe(day('2027-07-01'));
    expect(days.filter((d) => d < day('2027-07-01'))).toEqual([]);
  });

  it('City debt has its opening on the dataset date', () => {
    const opening = live()['city-debt'].opening;
    const inflows = inflowsOf('city-debt');
    const bound = mini().city.sources.find((s) => s.id === 'city-debt')?.bound;
    if (opening) {
      expect(inflows[0]).toEqual({ kind: 'once', day: asOf, dollars: opening.dollars });
      const later = inflows.slice(1);
      expect(later.every((f) => f.kind === 'once' && f.day > asOf)).toBe(true);
      const sum = later.reduce((s, f) => s + (f.kind === 'once' ? f.dollars : 0), 0);
      expect(sum).toBe(bound?.kind === 'remaining' ? bound.dollars : NaN);
    } else {
      expect(arrivals(inflows, asOf, asOf)).toEqual([]);
    }
  });

  it('arrives on the dataset date when it is an arrival date', () => {
    const at = day('2027-07-01');
    const days = arrivals(inflowsOf('city-ocoh', at), at, day('2030-12-31'));
    expect(days[0]).toBe(at);
  });

  it("states Proposition C's record", () => {
    expect(PROP_C_RECORD).not.toBeNull();
    expect(PROP_C_RECORD?.approved).toBe(true);
    expect(PROP_C_RECORD?.certified).toBe(false);
    expect(fundingDatesLines(view())).toContain(
      '- Proposition C (2026): in current law (latest count, not yet certified; ' +
        'Department of Elections, November 3, 2026 Consolidated General Election, ' +
        'Summary Report 13 (23 November 2026), Measure C, p. 16)'
    );
  });

  it("states State Proposition 1's record", () => {
    expect(STATE_PROP_1_RECORD.passed).toBe(true);
    expect(STATE_PROP_1_RECORD.certified).toBe(false);
    const cite = STATE_PROP_1_RECORD.cite;
    expect(cite?.url).toBe('https://electionresults.sos.ca.gov/returns/ballot-measures');
    expect(cite?.retrieved).toBe('2026-11-28');
    expect(cite?.page).toBe('Proposition 1');
    expect(cite?.label).toContain('Secretary of State');
    expect(cite?.label).toContain('27 November 2026');
    const lines = fundingDatesLines(view());
    expect(lines).toContain(
      '- State Proposition 1 (2026): in force, modelled as state-prop-1-2026 (latest count, ' +
        `not yet certified; ${cite?.label}, ${cite?.page})`
    );
    const at = (s: string) => lines.findIndex((l) => l.startsWith(s));
    expect(at('- State Proposition 1')).toBe(at('- Proposition C') + 1);
  });

  it('gives a line for each state of the measure', () => {
    const cite = { ...CITE, label: 'SOS result', page: 'Prop 1' };
    expect(
      fundingDatesLines(view({ stateProp1: { passed: true, certified: true, cite } }))
    ).toContain(
      '- State Proposition 1 (2026): in force, modelled as state-prop-1-2026 (certified; SOS result, Prop 1)'
    );
    expect(
      fundingDatesLines(view({ stateProp1: { passed: false, certified: true, cite } }))
    ).toContain(
      '- State Proposition 1 (2026): not in force; the statewide result shows it did not pass (SOS result, Prop 1)'
    );
  });

  it('says so when the statewide result could not be read', () => {
    expect(
      fundingDatesLines(view({ stateProp1: { passed: null, certified: false, cite: null } }))
    ).toContain('- State Proposition 1 (2026): statewide result not read; not modelled');
  });
});

describe("Proposition C's increase on the live data", () => {
  const LIVE = 'pipeline/enrichment/funding.json';
  const file = () => parseFundingFile(JSON.parse(readFileSync(LIVE, 'utf8')), LIVE);
  const dates = () => fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));
  const ID = 'city-housing-trust-fund-2026';
  const asOf = day('2026-11-27');
  const RUNS: [string, number][] = [
    ['2028-07-01', 6_000_000],
    ['2029-07-01', 13_000_000],
    ['2030-07-01', 22_000_000],
    ['2031-07-01', 31_000_000],
    ['2032-07-01', 40_000_000],
    ['2033-07-01', 49_000_000],
    ['2034-07-01', 60_000_000]
  ];
  const source = () => {
    const s = file().city.sources.find((x) => x.id === ID);
    if (!s) throw new Error(`no live source ${ID}`);
    return s;
  };

  it("puts Proposition C's increase in current law", () => {
    const s = source();
    expect(s.kind).toBe('generalRevenue');
    expect(s.debt).toBeNull();
    expect(s.schedule?.map((r) => [r.from, r.dollarsPerYear])).toEqual(RUNS);
    expect(s.schedule?.slice(0, -1).every((r) => r.to === r.from)).toBe(true);
    const last = s.schedule![s.schedule!.length - 1];
    expect(last.to).toBe('2058-06-30');
    expect(s.dollarsPerYear).toBe(60_000_000);

    const paid = scheduleInflows(s.schedule!, asOf)
      .flatMap((f) =>
        inflowArrivals(f, asOf, day('2070-12-31')).map((d): [number, number] => [
          d,
          f.kind === 'yearly' ? f.dollarsPerYear : f.dollars
        ])
      )
      .sort((a, b) => a[0] - b[0]);
    const expected: [number, number][] = [
      ...RUNS.slice(0, -1).map(([iso, d]): [number, number] => [day(iso), d]),
      ...Array.from({ length: 2057 - 2034 + 1 }, (_, k): [number, number] => [
        day(`${2034 + k}-07-01`),
        60_000_000
      ])
    ];
    expect(paid).toEqual(expected);

    expect(s.bound.kind).toBe('ends');
    expect(s.bound.kind === 'ends' && s.bound.on).toBe(last.to);
    expect(s.bound.tier).toBe(2);
    const entry = dates()[ID];
    expect(entry.arrives).toMatchObject({ month: 7, day: 1 });
    expect(entry.opening).toBeNull();
    expect(entry.ends.basis).toBe('date');
    expect(entry.ends.cite).toEqual(s.bound.cite);
  });

  it('weighs the new source by its largest run', () => {
    const f = file();
    const out = baselineFunding(f, MOHCD_RAW, asOf, LIVE_CAL, dates(), MOHCD_DAY);
    const { perHome } = f;
    const uncovered = perHome.city + perHome.state + perHome.federal;
    const weight = f.city.sources.reduce((a, x) => a + x.dollarsPerYear, 0);
    const shares = roundShares([
      ...f.city.sources.map((x) => (perHome.city * x.dollarsPerYear) / weight),
      perHome.state,
      perHome.federal
    ]);
    const i = f.city.sources.findIndex((x) => x.id === ID);
    expect(i).toBe(f.city.sources.length - 1);
    const programme = out.baselineFunding.programmes.find((p) => p.pool === ID);
    expect(programme?.instrument).toEqual({ kind: 'grant', share: shares[i] });
    expect(shares[i]).toBe(
      Math.round(((perHome.city * 60_000_000) / weight / uncovered) * 1e6) / 1e6
    );
    const cityShares = out.report.rows.slice(0, f.city.sources.length).map((r) => r.share);
    const citySum = cityShares.reduce((a, b) => a + b, 0);
    expect(Math.abs(citySum - perHome.city / uncovered)).toBeLessThanOrEqual(
      f.city.sources.length * 0.5e-6
    );
    const row = out.report.rows.find((r) => r.pool === ID);
    expect(row?.impliedHomesPerYear).toBeNull();
  });
});

/** From the newline before `"state": {` to its matching close brace: the state group's value. */
function stateSpan(text: string): [number, number] {
  const start = text.indexOf('\n  "state": {');
  if (start < 0) throw new Error('no state group');
  return [start, closeOf(text, text.indexOf('{', start))];
}

/** The roster table (ruling conductor-17), with the comma before it; [0, 0] when absent. */
function rosterSpan(text: string): [number, number] {
  const start = text.indexOf(',\n  "roster": {');
  if (start < 0) return [0, 0];
  return [start, closeOf(text, text.indexOf('{', start))];
}

/** The index just past the brace that closes the one at `open`, skipping strings. */
function closeOf(text: string, open: number): number {
  let depth = 0;
  let inString = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  throw new Error(`no brace closes the one at ${open}`);
}
/** From `"bound": {` after the source's id to its matching close brace, inclusive. */
function boundSpan(text: string, id: string): [number, number] {
  const at = text.indexOf(`"id": "${id}"`);
  if (at < 0) throw new Error(`no source ${id}`);
  const start = text.indexOf('"bound": {', at);
  if (start < 0) throw new Error(`no bound after source ${id}`);
  return [start, closeOf(text, text.indexOf('{', start))];
}
/** From the comma before the source's opening brace to its closing brace, inclusive. */
function sourceSpan(text: string, id: string): [number, number] {
  const at = text.indexOf(`"id": "${id}"`);
  if (at < 0) throw new Error(`no source ${id}`);
  const open = text.lastIndexOf('{', at);
  const comma = text.lastIndexOf(',', open);
  if (open < 0 || comma < 0) throw new Error(`no comma before source ${id}`);
  return [comma, closeOf(text, open)];
}
/** The clause inside the source's note, exactly as given. */
function clauseSpan(text: string, id: string, clause: string): [number, number] {
  const at = text.indexOf(`"id": "${id}"`);
  if (at < 0) throw new Error(`no source ${id}`);
  const note = text.indexOf('"note": "', at);
  const end = note < 0 ? -1 : text.indexOf('",\n', note);
  const start = note < 0 ? -1 : text.indexOf(clause, note);
  if (start < 0 || start > end) throw new Error(`no clause '${clause}' in the note of ${id}`);
  return [start, start + clause.length];
}

/** The Housing Trust Fund note's clause giving its end: at Task 4's commit, and now. */
const HTF_END_CLAUSE = {
  before: 'running to 2043',
  after: 'extended to 2058 by Proposition C (2026)'
};

/**
 * SHA-256 of funding.json at the Task 4 commit (ffe8a455) with each corrected source's bound
 * span, the HTF note's end clause (`HTF_END_CLAUSE.before`) and the state value (`stateSpan`,
 * rewritten as a group of streams by the state-streams unit) cut, last to first; the new source
 * was absent there. Recompute: `git show ffe8a455:pipeline/enrichment/funding.json`, cut those
 * spans with boundSpan, clauseSpan and stateSpan, then `shasum -a 256` the rest.
 */
const FUNDING_JSON_UNBOUND_SHA256 =
  '2f96ac35ddf1da77d7fb43782441ef2c84f264c008108f65198cc44c36f0104d';

describe('the corrected bounds on the live data', () => {
  const LIVE = 'pipeline/enrichment/funding.json';
  const text = () => readFileSync(LIVE, 'utf8');
  const bounds = () => boundsOf(parseFundingFile(JSON.parse(text()), LIVE));
  const dates = () => fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));

  it('corrects each contradicted bound to its law', () => {
    expect(CORRECTED_BOUNDS.length).toBeGreaterThan(0);
    for (const c of CORRECTED_BOUNDS) {
      const bound = bounds()[c.id];
      const entry = dates()[c.id];
      expect(basisOf(bound.kind)).toBe(entry.ends.basis);
      expect(bound.cite).toEqual(entry.ends.cite);
      expect(boundSummary(bound)).not.toBe(c.before);
    }
  });

  it("ends the Housing Trust Fund on Proposition C's date", () => {
    expect(PROP_C_RECORD?.approved).toBe(true);
    const bound = bounds()['city-housing-trust-fund'];
    const file = parseFundingFile(JSON.parse(text()), LIVE);
    const runs = file.city.sources.find((s) => s.id === 'city-housing-trust-fund-2026')!.schedule!;
    expect(bound.kind).toBe('ends');
    expect(bound.kind === 'ends' && bound.on).toBe('2058-06-30');
    expect(bound.kind === 'ends' && bound.on).toBe(runs[runs.length - 1].to);
    expect(bound.tier).toBe(2);
  });

  it('changes no other byte of funding.json', () => {
    const t = text();
    const spans = [
      ...CORRECTED_BOUNDS.map((c) => boundSpan(t, c.id)),
      clauseSpan(t, 'city-housing-trust-fund', HTF_END_CLAUSE.after),
      sourceSpan(t, 'city-housing-trust-fund-2026'),
      stateSpan(t),
      rosterSpan(t)
    ].sort((a, b) => b[0] - a[0]);
    const cut = spans.reduce((s, [from, to]) => s.slice(0, from) + s.slice(to), t);
    expect(createHash('sha256').update(cut).digest('hex')).toBe(FUNDING_JSON_UNBOUND_SHA256);
  });

  it("gives the Housing Trust Fund's 2058 end in its note", () => {
    const file = parseFundingFile(JSON.parse(text()), LIVE);
    const note = file.city.sources.find((s) => s.id === 'city-housing-trust-fund')!.note;
    expect(note).toContain(HTF_END_CLAUSE.after);
    expect(note).not.toContain('2043');
  });

  it('finds no disagreement on the live data', () => {
    expect(fundingDatesFindings(dates(), bounds())).toEqual({ missing: [], disagree: [] });
  });

  it('fails on a disagreement', () => {
    expect(DISAGREEMENT_FAILS).toBe(true);
    const v = view({ entries: { a: entry('none'), b: entry('none') } });
    const d = { id: 'a', basis: 'none' as const, kind: 'remaining' as const };
    expect(fundingDatesProblemsOf(v)).toEqual([disagreementSentence(d)]);
    expect(fundingDatesLines(v)).toContain(`- warning: ${disagreementSentence(d)}`);
  });

  it('reports each correction', () => {
    const b = bounds();
    const lines = fundingDatesLines(view({ entries: dates(), bounds: b }));
    expect(CORRECTED_BOUNDS.length).toBeGreaterThan(0);
    for (const c of CORRECTED_BOUNDS) {
      const cite = b[c.id].cite;
      expect(lines).toContain(
        `- corrected ${c.id}: ${c.before} → ${boundSummary(b[c.id])} (${cite.label}, ${cite.page})`
      );
    }
  });
});

describe('the fixture dataset', () => {
  const FIXTURE_CAL = 'e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json';

  it('fixture-0 pays on the arrival dates', () => {
    const cal = parseCalibration(JSON.parse(readFileSync(FIXTURE_CAL, 'utf8')));
    const asOf = cal.asOf;
    expect(asOf).toBe(day('2026-10-10'));
    const pools = cal.baselineFunding?.pools ?? [];
    const pool = (id: string) => {
      const p = pools.find((q) => q.id === id);
      if (!p) throw new Error(`no fixture pool ${id}`);
      return p;
    };
    const horizon = day('2040-12-31');
    const arrivals = (p: Pool) =>
      p.inflows.flatMap((f) => inflowArrivals(f, asOf, horizon)).sort((a, b) => a - b);

    expect(arrivals(pool('city-ocoh'))[0]).toBe(day('2027-07-01'));

    const opening = fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')))[
      'city-debt'
    ].opening;
    const onAsOf = pool('city-debt').inflows.filter((f) => f.kind === 'once' && f.day === asOf);
    expect(onAsOf).toEqual(opening ? [{ kind: 'once', day: asOf, dollars: opening.dollars }] : []);

    if (PROP_C_RECORD?.approved) {
      const scheduled = arrivals(pool('city-housing-trust-fund-2026'));
      expect(scheduled.length).toBeGreaterThan(0);
      expect(scheduled.filter((d) => d < day('2028-07-01'))).toEqual([]);
    }
  });
});
