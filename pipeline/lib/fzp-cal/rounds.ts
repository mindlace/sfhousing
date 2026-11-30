// C2: the programmes with rounds, compiled from the rounds file (R2) beside the baseline pools and
// the CTCAC transcription's rows.
import path from 'node:path';
import type { Day } from '../../../src/lib/timelapse/time';
import type {
  Pool,
  Provenance,
  RoundProgramme,
  RoundSetting,
  RoundsModel
} from '../../../src/lib/timelapse/types';
import {
  heldList,
  type ProgrammeRecord,
  type RoundRecord,
  type RoundsFile
} from '../../enrichment/rounds-schema';
import { CTCAC_PROJECTS_LABEL, CTCAC_PROJECTS_URL, type CtcacAward } from '../../sources/ctcac';
import { FIXTURE_LABEL } from './ctcac';
import { num, share } from './num';
import { round6 } from './round';
import { ACCEPTED_CASES, type AcceptedCase } from './rounds-accepted';
import { CalibrationError } from './types';

/** The pool whose award construction waits for: the bond and 4% credit programme. */
export const CLOSING_POOL = 'federal-tax-credits';
/** The pool a State pool a policy adds is read as more of. */
export const ADDED_STATE = 'state-prop-1-2026';
/** Fewer decided San Francisco applications than this take the statewide share. */
export const MIN_DECIDED = 10;

/** pipeline/enrichment/rounds.json and pipeline/test/fixtures/mini/enrichment/rounds.json. */
export const ROUNDS_JSON: { live: string; fixture: string } = {
  live: path.resolve(import.meta.dirname, '../../enrichment/rounds.json'),
  fixture: path.resolve(import.meta.dirname, '../../test/fixtures/mini/enrichment/rounds.json')
};

/** The cross-check's accepted cases: the live rulings, and none for the fixture's own rounds. */
export const ACCEPTED: { live: readonly AcceptedCase[]; fixture: readonly AcceptedCase[] } = {
  live: ACCEPTED_CASES,
  fixture: []
};

export interface RoundCounts {
  applications: number;
  decided: number;
  awarded: number;
}

/** fixture: every provenance tier 4, its label starting FIXTURE_LABEL. */
export interface CompileCtx {
  asOf: Day;
  fixture: boolean;
}

/** The cross-check's result (ctcacCheck computes it; roundsReport prints it). */
export interface CtcacCheck {
  /** One sentence per mismatch, each naming both rows (or "no row" for the missing side). */
  mismatches: string[];
  /** One sentence per accepted case found, printed as accepted. */
  accepted: string[];
  /** One sentence per 4% award whose bond row is undecided (its round's list not held). */
  undecided: string[];
}

const MS_PER_DAY = 86_400_000;
const dateOf = (d: Day): Date => new Date(d * MS_PER_DAY);
const isoOf = (d: Day): string => dateOf(d).toISOString().slice(0, 10);

/** The first year of the 4% rows the bond rounds are checked against. */
const BOND_ROWS_FROM = 2021;
const CTCAC_SOURCE = { label: CTCAC_PROJECTS_LABEL, url: CTCAC_PROJECTS_URL };

/** The programme's rounds whose award day is on or after the rulesFrom round's. */
export function roundsFrom(rounds: readonly RoundRecord[], rulesFrom: string): RoundRecord[] {
  const from = rounds.find((r) => r.id === rulesFrom);
  if (!from) throw new CalibrationError(`rounds: rulesFrom ${rulesFrom} is no round of the list`);
  return rounds.filter((r) => r.awarded >= from.awarded);
}

export function sfCounts(rounds: readonly RoundRecord[]): RoundCounts {
  const counts: RoundCounts = { applications: 0, decided: 0, awarded: 0 };
  for (const r of rounds) {
    for (const row of r.sanFrancisco) {
      counts.applications++;
      if (row.awarded !== null) counts.decided++;
      if (row.awarded === true) counts.awarded++;
    }
  }
  return counts;
}

/** Award day less due day over the rounds giving both: the median, half up; null with none. */
export function medianLead(rounds: readonly RoundRecord[]): number | null {
  const leads = rounds
    .filter((r) => r.applicationsDue !== null)
    .map((r) => r.awarded - r.applicationsDue!)
    .sort((a, b) => a - b);
  if (leads.length === 0) return null;
  const mid = leads.length >> 1;
  if (leads.length % 2 === 1) return leads[mid];
  return Math.round((leads[mid - 1] + leads[mid]) / 2);
}

/** Month and day of each round of the last full year before asOf's year; throws CalibrationError. */
export function yearlyOf(p: ProgrammeRecord, asOf: Day): { month: number; day: number }[] {
  const asOfYear = dateOf(asOf).getUTCFullYear();
  const byYear = new Map<number, RoundRecord[]>();
  for (const r of p.rounds) {
    const year = dateOf(r.awarded).getUTCFullYear();
    if (year >= asOfYear) continue;
    byYear.set(year, [...(byYear.get(year) ?? []), r]);
  }
  const years = [...byYear.keys()].sort((a, b) => b - a);
  const full = years.find((y) => byYear.get(y)!.every(heldList));
  if (full === undefined) {
    throw new CalibrationError(
      `rounds: ${p.pool} has no year before ${asOfYear} with every round's award list held`
    );
  }
  return byYear
    .get(full)!
    .sort((a, b) => a.awarded - b.awarded)
    .map((r) => ({
      month: dateOf(r.awarded).getUTCMonth() + 1,
      day: dateOf(r.awarded).getUTCDate()
    }));
}

/** 'CA-2021-760' -> 'CA-21-760'; a number already in the State's form is returned as is. */
export function stateApplicationOf(application: string): string {
  const m = /^([A-Z]+)-(\d{4})-(.+)$/.exec(application);
  return m ? `${m[1]}-${m[2].slice(2)}-${m[3]}` : application;
}

/**
 * The transcription's 4% rows from 2021 on, one per application keyed by stateApplicationOf,
 * stateAward summed over the application's rows (CA-2021-588 has five site rows).
 */
export function bondCtcacAwards(ctcac: readonly CtcacAward[]): Map<string, CtcacAward> {
  const out = new Map<string, CtcacAward>();
  for (const a of ctcac) {
    if (a.credit !== '4%' || a.year < BOND_ROWS_FROM) continue;
    const key = stateApplicationOf(a.application);
    const seen = out.get(key);
    out.set(key, seen ? { ...seen, stateAward: seen.stateAward + a.stateAward } : { ...a });
  }
  return out;
}

/** Of the ridden programme's SF awards from rulesFrom, those whose bondCtcacAwards entry has stateAward > 0. */
export function stateCreditOdds(
  on: ProgrammeRecord,
  rulesFrom: string,
  ctcac: readonly CtcacAward[]
): { awarded: number; decided: number } {
  const credits = bondCtcacAwards(ctcac);
  let awarded = 0;
  let decided = 0;
  for (const r of roundsFrom(on.rounds, rulesFrom)) {
    for (const row of r.sanFrancisco) {
      if (row.awarded !== true) continue;
      decided++;
      if ((credits.get(stateApplicationOf(row.application))?.stateAward ?? 0) > 0) awarded++;
    }
  }
  return { awarded, decided };
}

/** True for a State-form application number ('CA-21-760'); an unnumbered row is '<round id>#<n>'. */
const hasStateNumber = (application: string): boolean => /^[A-Z]+-\d{2}-/.test(application);

const outcomeOf = (awarded: boolean | null): string =>
  awarded === true ? 'awarded' : awarded === false ? 'not awarded' : 'undecided';

/**
 * The bond rounds' San Francisco rows (CLOSING_POOL, applications of BOND_ROWS_FROM on) held to the
 * transcription's 4% rows. A credit award whose bond row is undecided is listed, not a mismatch;
 * one whose bond row is not awarded, or that has none, and an awarded bond row with no credit
 * award, are mismatches unless an accepted case names the application and round.
 */
export function ctcacCheck(
  file: RoundsFile,
  awards: readonly CtcacAward[],
  accepted: readonly AcceptedCase[]
): CtcacCheck {
  const check: CtcacCheck = { mismatches: [], accepted: [], undecided: [] };
  const credits = bondCtcacAwards(awards);
  const rows = new Map<string, { round: string; row: RoundRecord['sanFrancisco'][number] }[]>();
  const bond = file.programmes.find((p) => p.id === CLOSING_POOL);
  for (const r of bond?.rounds ?? []) {
    if (dateOf(r.awarded).getUTCFullYear() < BOND_ROWS_FROM) continue;
    for (const row of r.sanFrancisco) {
      const key = stateApplicationOf(row.application);
      rows.set(key, [...(rows.get(key) ?? []), { round: r.id, row }]);
    }
  }
  const bondText = (e: { round: string; row: RoundRecord['sanFrancisco'][number] }): string =>
    `bond row ${e.round} ${e.row.application} ${e.row.name} ${outcomeOf(e.row.awarded)}` +
    (hasStateNumber(e.row.application) ? '' : ' (no State application number)');
  const used = new Set<AcceptedCase>();
  // rounds: the bond rounds the case may name; empty when there is no bond row.
  const fail = (application: string, rounds: readonly string[], sentence: string) => {
    const known = accepted.find(
      (c) =>
        stateApplicationOf(c.application) === application &&
        (rounds.length === 0 || rounds.includes(c.round))
    );
    if (!known) {
      check.mismatches.push(sentence);
      return;
    }
    used.add(known);
    check.accepted.push(
      `accepted: ${known.application} in ${known.round}: the list says ${known.list}, the ` +
        `workbook says ${known.workbook} (${known.reason})`
    );
  };
  for (const [key, a] of credits) {
    const held = rows.get(key) ?? [];
    const sentence = `CTCAC row ${a.application} (${a.year}, ${a.project}) against `;
    if (held.some((e) => e.row.awarded === true)) continue;
    const open = held.find((e) => e.row.awarded === null);
    if (open) {
      check.undecided.push(
        `${a.application} (${a.year}, ${a.project}) has a 4% award; ${bondText(open)}, its list not held`
      );
      continue;
    }
    fail(
      key,
      held.map((e) => e.round),
      `${sentence}${held.length === 0 ? 'no bond row' : held.map(bondText).join('; ')}.`
    );
  }
  for (const [key, held] of rows) {
    if (credits.has(key)) continue;
    for (const e of held) {
      if (e.row.awarded !== true) continue;
      fail(key, [e.round], `${bondText(e)} against no CTCAC row.`);
    }
  }
  for (const c of accepted) {
    if (used.has(c)) continue;
    check.mismatches.push(
      `accepted case ${c.application} in ${c.round} matches no disagreement of the lists and the workbook (stale).`
    );
  }
  return check;
}

/** One sentence per State or federal pool named by no programme or by two, and per programme naming another pool. */
export function roundPoolProblems(file: RoundsFile, pools: readonly Pool[]): string[] {
  const roundPools = pools.filter((p) => p.kind === 'state' || p.kind === 'federal');
  const ids = new Set(roundPools.map((p) => p.id));
  const problems: string[] = [];
  for (const pool of roundPools) {
    const naming = file.programmes.filter((p) => p.pool === pool.id).map((p) => p.id);
    if (naming.length === 0) {
      problems.push(
        `The ${pool.kind} pool ${pool.id} is named by no programme of the rounds file.`
      );
    } else if (naming.length > 1) {
      problems.push(
        `The ${pool.kind} pool ${pool.id} is named by ${naming.length} programmes: ` +
          `${naming.join(', ')}.`
      );
    }
  }
  for (const p of file.programmes) {
    if (!ids.has(p.pool)) {
      problems.push(`The programme ${p.id} names ${p.pool}, which is no State or federal pool.`);
    }
  }
  return problems;
}

function uniqueSources(
  sources: { label: string; url: string }[]
): { label: string; url: string }[] {
  const seen = new Set<string>();
  return sources
    .map(({ label, url }) => ({ label, url }))
    .filter((s) => {
      const key = `${s.label}\n${s.url}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function provenanceOf(
  p: ProgrammeRecord,
  ctx: CompileCtx,
  method: string,
  sources: { label: string; url: string }[],
  n: number,
  rounds: readonly RoundRecord[]
): Provenance {
  const days = rounds.map((r) => r.awarded);
  const window: [string, string] =
    days.length > 0
      ? [isoOf(Math.min(...days)), isoOf(Math.max(...days))]
      : [isoOf(ctx.asOf), isoOf(ctx.asOf)];
  return {
    tier: ctx.fixture ? 4 : 2,
    label: ctx.fixture ? `${FIXTURE_LABEL}${p.label} rounds` : `${p.label}: rounds on record`,
    sources: uniqueSources(sources),
    method,
    n,
    window
  };
}

const PARTS =
  'The rounds and the odds counts are tier 0, from the State’s applicant and award lists; ' +
  'yearly is tier 2, the days of the last year whose every award list is held, repeated; ' +
  'the caps and the deadline are tier 1, from the State’s regulations and notices';

/** A cap entry whose source label opens "Tier 2" is an inference, not a notice or regulation. */
const capInferences = (p: ProgrammeRecord): string =>
  p.caps
    .filter((c) => /^tier 2\b/i.test(c.source.label))
    .map((c) => `, except the cap from ${isoOf(c.from)} is tier 2, an inference`)
    .join('');

const BOND_CAPS =
  ' The caps end with the rules of December 2025, whose cap is 30% of a project’s cost basis; ' +
  'the model does not compute that basis, so no cap applies from them.';

interface OddsCount {
  awarded: number;
  decided: number;
  /** True when the counts are the statewide awards over applications of the held rounds. */
  statewide: boolean;
}

/** The odds the compile writes over these rounds: San Francisco's, or under 10 decided the statewide share. */
function writtenOdds(rounds: readonly RoundRecord[]): OddsCount {
  const sf = sfCounts(rounds);
  if (sf.decided >= MIN_DECIDED)
    return { awarded: sf.awarded, decided: sf.decided, statewide: false };
  return statewideOdds(rounds);
}

function statewideOdds(rounds: readonly RoundRecord[]): OddsCount {
  const held = rounds.filter(heldList);
  return {
    awarded: held.reduce((s, r) => s + r.statewide!.awards, 0),
    decided: held.reduce((s, r) => s + r.statewide!.applications, 0),
    statewide: true
  };
}

function compileHolder(
  p: ProgrammeRecord,
  bondLead: number | null,
  ctx: CompileCtx
): RoundProgramme {
  const from = roundsFrom(p.rounds, p.rulesFrom);
  const written = writtenOdds(from);
  const odds = { awarded: written.awarded, decided: written.decided };
  const oddsLine = written.statewide
    ? `San Francisco has ${sfCounts(from).decided} decided applications from ${p.rulesFrom}, ` +
      `fewer than ${MIN_DECIDED}, so odds are the statewide share: ${odds.awarded} awards of ` +
      `${odds.decided} applications over the ${from.filter(heldList).length} held rounds from ` +
      `${p.rulesFrom}`
    : `odds are San Francisco’s ${odds.awarded} awarded of ${odds.decided} decided applications ` +
      `from ${p.rulesFrom}`;
  if (odds.decided === 0) {
    throw new CalibrationError(
      `rounds: ${p.pool} has no decided application from ${p.rulesFrom}, in San Francisco or statewide`
    );
  }
  const lead = medianLead(p.rounds) ?? bondLead;
  if (lead === null) {
    throw new CalibrationError(
      `rounds: ${p.pool} has no round giving both days and the bond programme has no lead to take`
    );
  }
  const leadLine =
    medianLead(p.rounds) === null
      ? `leadDays ${lead} is the bond programme’s: no round gives both days`
      : `leadDays ${lead} is the median of award day less applications due`;
  const method =
    `${PARTS}${capInferences(p)}. ${oddsLine}. ${leadLine}.` +
    (p.pool === CLOSING_POOL ? BOND_CAPS : '');
  return {
    pool: p.pool,
    label: p.label,
    closes: p.pool === CLOSING_POOL,
    rides: null,
    recorded: p.rounds.filter((r) => r.awarded > ctx.asOf).map((r) => r.awarded),
    yearly: yearlyOf(p, ctx.asOf),
    leadDays: lead,
    odds,
    caps: p.caps.map((c) => ({ from: c.from, dollars: c.dollars })),
    startWithin: p.startWithin
      ? { days: p.startWithin.days, extension: p.startWithin.extension }
      : null,
    provenance: provenanceOf(
      p,
      ctx,
      method,
      [
        ...p.rounds.map((r) => r.source),
        ...p.caps.map((c) => c.source),
        ...(p.startWithin ? [p.startWithin.source] : [])
      ],
      odds.decided,
      from
    )
  };
}

function compileRider(
  p: ProgrammeRecord,
  on: ProgrammeRecord,
  ctcac: readonly CtcacAward[],
  ctx: CompileCtx
): RoundProgramme {
  const how = p.rides!.how;
  const from = roundsFrom(on.rounds, p.rulesFrom);
  let odds = { awarded: 0, decided: 0 };
  let method: string;
  let sources: { label: string; url: string }[] = from.map((r) => r.source);
  if (how === 'with') {
    odds = stateCreditOdds(on, p.rulesFrom, ctcac);
    if (odds.decided === 0) {
      throw new CalibrationError(
        `rounds: ${p.pool} rides with ${on.pool}, which has no San Francisco award from ` +
          `${p.rulesFrom} to count`
      );
    }
    method =
      `Applied for in ${on.pool}’s rounds, with it: it holds no round, calendar, lead, caps or ` +
      `deadline of its own. Its odds (tier 0) are the ${on.pool} San Francisco awards from ` +
      `${p.rulesFrom} that carry a State credit in the CTCAC workbook: ${odds.awarded} of ` +
      `${odds.decided}.`;
    sources = [...sources, CTCAC_SOURCE];
  } else {
    method =
      `Applied for in ${on.pool}’s rounds, behind it: it holds no round, calendar, lead, caps ` +
      `or deadline of its own, and takes ${on.pool}’s odds at run time, so its own are 0 of 0.`;
  }
  return {
    pool: p.pool,
    label: p.label,
    closes: false,
    rides: { on: on.pool, how },
    recorded: [],
    yearly: [],
    leadDays: 0,
    odds,
    caps: [],
    startWithin: null,
    provenance: provenanceOf(p, ctx, method, sources, odds.decided, from)
  };
}

/**
 * ctcac: the transcription's rows (the live one or the fixture's); accepted: the cross-check's
 * ruled cases. Any mismatch between the bond rounds and the transcription fails the build.
 */
export function compileRounds(
  file: RoundsFile,
  pools: readonly Pool[],
  ctcac: readonly CtcacAward[],
  ctx: CompileCtx,
  accepted: readonly AcceptedCase[]
): RoundsModel {
  const problems = roundPoolProblems(file, pools);
  if (problems.length > 0) throw new CalibrationError(`rounds: ${problems.join(' ')}`);
  if (ctcac.length === 0) {
    throw new CalibrationError('rounds: the CTCAC transcription has no rows to read');
  }
  const { mismatches } = ctcacCheck(file, ctcac, accepted);
  if (mismatches.length > 0) throw new CalibrationError(`rounds: ${mismatches.join(' ')}`);
  const byId = new Map(file.programmes.map((p) => [p.id, p]));
  const bond = byId.get(CLOSING_POOL);
  const bondLead = bond ? medianLead(bond.rounds) : null;
  const programmes = file.programmes.map((p) => {
    if (p.rides === null) return compileHolder(p, bondLead, ctx);
    const on = byId.get(p.rides.on);
    if (!on) throw new CalibrationError(`rounds: ${p.pool} rides on ${p.rides.on}, no programme`);
    return compileRider(p, on, ctcac, ctx);
  });
  return {
    programmes,
    addedState: ADDED_STATE,
    settings: {
      default: TODAY_HOLDS,
      list: file.settings.map((s) => compileSetting(s, bond, ctx))
    }
  };
}

/** The settings the compile knows; every other id fails the build. */
const TODAY_HOLDS = 'today-holds';
const CRUNCH_2021 = 'crunch-2021';

/** The design's figures for bonds with the 4% credit (spec §sec-design-checks). */
export const DESIGN_BOND_FIGURES = {
  applications: 77,
  awarded: 38,
  notAwarded: 35,
  undecided: 4,
  before: { awarded: 2, decided: 21 },
  from: { awarded: 36, decided: 52 },
  crunch: 0.137566
} as const;

/** The State's own stated total of a round, where it differs from the final list's rows; cited. */
export const STATE_TOTALS: Readonly<
  Record<string, { projects: number; source: { label: string; url: string; page: string } }>
> = {
  // 71 rows; nine allocations were returned before the year's end and eight awarded from the
  // waiting list, so the TOTALS cell reads 62 PROJECTS.
  'federal-tax-credits-2021-r3': {
    projects: 62,
    source: {
      label: 'CDLAC 2021 Round 3 Final List of Awards, TOTALS cell',
      url: 'https://www.treasurer.ca.gov/sites/default/files/cdlac/09_Final_List_of_Awards.pdf',
      page: 'p.4'
    }
  },
  // 68 awards; fifteen are supplemental allocations ("N/A - Supplemental"), which are no
  // applications for an award, so the round's awards are the other 53.
  'federal-tax-credits-2022-r1': {
    projects: 68,
    source: {
      label: 'CDLAC 2022 Round 1 Final List of Awards, TOTAL AWARDS',
      url:
        'https://www.treasurer.ca.gov/sites/default/files/2025-12/' +
        '11_Qualified_Residential_Rental_Projects_Round_1_Final_List_of_Awards.pdf',
      page: 'p.2'
    }
  },
  // 24 awards: the Council's table ("Revised week of August 19, 2024", "Approved at the August
  // 22, 2024 Strategic Growth Council meeting") lists 24 projects, three marked "Council Award",
  // as the score file does; the staff report recommends 21.
  'state-ahsc-2024-r8': {
    projects: 21,
    source: {
      label:
        'SGC, AHSC Round 8 Project Awards staff report (Item 6, August 22, 2024), "21 projects"',
      url: 'https://www.sgc.ca.gov/meetings-events/council/2024/08-22/docs/20240822-Item6_StaffReport.pdf',
      page: 'p.1'
    }
  }
};

/**
 * Bond rounds read from the held sheet because no final list was found, and why. Every bond
 * round's final list was found on its CDLAC program-year page; 2026 round 3 has no list of
 * awards yet, so its rows are undecided and it is not read from a sheet.
 */
export const NO_FINAL_LIST: readonly { round: string; note: string }[] = [];

/**
 * The City calls not transcribed and why (funding-rounds surveys/evidence-city.md §B): each
 * document that is no call for building money for new affordable homes. Every call found for such
 * money is in the rounds file.
 */
export const CITY_CALLS_LEFT_OUT: readonly { call: string; why: string }[] = [
  {
    call: 'Housing for a Healthy California PSH RFP (2021)',
    why:
      'no call for new homes: its "Project Type: Rehabilitation of under-utilized permanent ' +
      'supportive housing" (MOHCD HHC RFP of April 29, 2021, p.2)'
  },
  {
    call: 'Interim-use RFPs (180 Jones, 600 7th, 967 Mission)',
    why: 'no call for building money: they lease vacant sites for uses until construction'
  },
  {
    call: '2022 9% tax credit queue RFP',
    why: "no call for building money: it ranks projects for San Francisco's 9% credit set-aside"
  },
  {
    call: '2024 Prop A bond programmes',
    why: "no call: the bond's spending programmes, its first issuance lent to pipeline projects"
  },
  {
    call: '2025 Prop A RFI, victims and survivors housing',
    why: 'no call for new affordable homes: an unscored request for information on transitional housing'
  },
  {
    call: '2026 Affordable Housing Opportunity Fund NOFA (Prop G)',
    why: 'no call for building money: rent-subsidy grants to existing affordable sites'
  },
  {
    call: '2026 Midtown Park Apartments RFQ',
    why: 'no call for new homes: the rehabilitation of a 140-unit City-owned property'
  }
];

function oddsWords(o: OddsCount): string {
  return o.statewide
    ? `${o.awarded} awards of ${o.decided} applications statewide`
    : `San Francisco’s ${o.awarded} awarded of ${o.decided} decided`;
}

/** The crunch multiple with the two counts it is made of. */
function crunchCounts(bond: ProgrammeRecord): {
  before: OddsCount;
  today: OddsCount;
  multiple: number;
} {
  const from = roundsFrom(bond.rounds, bond.rulesFrom);
  const fromIds = new Set(from.map((r) => r.id));
  const earlier = bond.rounds.filter((r) => !fromIds.has(r.id));
  const today = writtenOdds(from);
  const before = today.statewide
    ? statewideOdds(earlier)
    : { ...sfCounts(earlier), statewide: false };
  if (before.decided === 0) {
    throw new CalibrationError(
      `rounds: ${bond.pool} has no decided application before ${bond.rulesFrom} ` +
        `(${today.statewide ? 'statewide' : 'in San Francisco'}) to set the crunch multiple`
    );
  }
  if (today.awarded === 0) {
    throw new CalibrationError(
      `rounds: ${bond.pool} has 0 awarded from ${bond.rulesFrom}, so the crunch multiple ` +
        'has no odds to divide by'
    );
  }
  const multiple = round6(before.awarded / before.decided / (today.awarded / today.decided));
  return { before, today, multiple };
}

/**
 * The bond odds of the rounds before rulesFrom over the odds the compile writes from it (the
 * statewide share when that is what it writes, and the same rule over the rounds before), round6.
 * Throws CalibrationError naming the pool when no decided round comes before rulesFrom, or when
 * today's awarded is 0.
 */
export function crunchMultiple(bond: ProgrammeRecord): number {
  return crunchCounts(bond).multiple;
}

function compileSetting(
  s: RoundsFile['settings'][number],
  bond: ProgrammeRecord | undefined,
  ctx: CompileCtx
): RoundSetting {
  let multiples: Record<string, number>;
  let method: string;
  let n = 0;
  let window: [string, string] = [isoOf(ctx.asOf), isoOf(ctx.asOf)];
  if (s.id === TODAY_HOLDS) {
    multiples = {};
    method = 'No multiple: every programme’s odds are those of its rounds from rulesFrom.';
  } else if (s.id === CRUNCH_2021) {
    if (!bond) {
      throw new CalibrationError(`rounds: setting ${s.id} needs the ${CLOSING_POOL} programme`);
    }
    const { before, today, multiple } = crunchCounts(bond);
    multiples = { [CLOSING_POOL]: multiple };
    method =
      `The ${CLOSING_POOL} odds (tier 0) of the rounds before ${bond.rulesFrom}, ` +
      `${oddsWords(before)}, over those from it, ${oddsWords(today)}: a multiple of ` +
      `${num(multiple)}, rounded to six places. Every other programme is at 1.`;
    n = before.decided + today.decided;
    const days = bond.rounds.map((r) => r.awarded);
    if (days.length > 0) window = [isoOf(Math.min(...days)), isoOf(Math.max(...days))];
  } else {
    throw new CalibrationError(`rounds: setting ${s.id} is none the compile has a rule for`);
  }
  return {
    id: s.id,
    label: s.label,
    line: s.line,
    multiples,
    provenance: {
      tier: ctx.fixture ? 4 : 2,
      label: ctx.fixture ? `${FIXTURE_LABEL}${s.label}` : s.label,
      sources: [{ label: s.source.label, url: s.source.url }],
      method,
      n,
      window
    }
  };
}

function figureLine(name: string, build: string, design: string): string {
  return `  - ${name}: build ${build}, design ${design}: ${build === design ? 'matches' : 'differs'}`;
}

/** The notes the report prints beside the rounds: the State's own totals and the held sheets read. */
export interface RoundListNotes {
  stateTotals: typeof STATE_TOTALS;
  noFinalList: typeof NO_FINAL_LIST;
}

function statewideLine(r: RoundRecord, notes: RoundListNotes): string {
  if (!r.statewide) return `  - ${r.id}: list not held`;
  const total = notes.stateTotals[r.id];
  const stated = total
    ? ` (the State's total: ${total.projects} projects, ${total.source.label}, ${total.source.page})`
    : '';
  return (
    `  - ${r.id}: statewide ${r.statewide.awards}${stated} awards of ` +
    `${r.statewide.applications} applications ` +
    `(${share(r.statewide.awards, r.statewide.applications)})`
  );
}

function programmeLines(p: ProgrammeRecord, model: RoundsModel, notes: RoundListNotes): string[] {
  const written = model.programmes.find((x) => x.pool === p.pool);
  const head = `- ${p.label} (${p.pool})`;
  if (p.rides) {
    const how =
      p.rides.how === 'with'
        ? 'asked for in the same application and won with it; its odds are the ridden ' +
          'programme’s San Francisco awards that carry its money'
        : 'a further source of the same programme, paid when the other has nothing on offer; ' +
          'it takes the other’s odds at run time';
    const odds = written
      ? `; odds written: ${written.odds.awarded} of ${written.odds.decided}`
      : '';
    return [`${head}: rides ${p.rides.how} ${p.rides.on}, ${how}${odds}`];
  }
  const all = sfCounts(p.rounds);
  const lines = [
    `${head}: ${p.rounds.length} round${p.rounds.length === 1 ? '' : 's'}; San Francisco applications ${all.applications}, ` +
      `decided ${all.decided}, awarded ${all.awarded}, undecided ${all.applications - all.decided}`
  ];
  if (written) {
    const from = roundsFrom(p.rounds, p.rulesFrom);
    const basis = writtenOdds(from).statewide
      ? `the statewide share (San Francisco has ${sfCounts(from).decided} decided, ` +
        `fewer than ${MIN_DECIDED})`
      : 'San Francisco’s';
    lines.push(
      `  - odds written: ${written.odds.awarded} of ${written.odds.decided}, ${basis}, ` +
        `from ${p.rulesFrom}`
    );
  }
  for (const r of p.rounds) lines.push(statewideLine(r, notes));
  return lines;
}

function bondLines(bond: ProgrammeRecord, model: RoundsModel): string[] {
  const d = DESIGN_BOND_FIGURES;
  const all = sfCounts(bond.rounds);
  const from = roundsFrom(bond.rounds, bond.rulesFrom);
  const fromIds = new Set(from.map((r) => r.id));
  const before = sfCounts(bond.rounds.filter((r) => !fromIds.has(r.id)));
  const today = sfCounts(from);
  const crunch = model.settings.list.find((s) => s.id === CRUNCH_2021)?.multiples[CLOSING_POOL];
  return [
    `- ${bond.pool}: the build's San Francisco figures, from the final lists, beside the design's`,
    figureLine('applications', String(all.applications), String(d.applications)),
    figureLine('awarded', String(all.awarded), String(d.awarded)),
    figureLine('not awarded', String(all.decided - all.awarded), String(d.notAwarded)),
    figureLine('undecided', String(all.applications - all.decided), String(d.undecided)),
    figureLine(
      `before ${bond.rulesFrom}`,
      `${before.awarded} of ${before.decided}`,
      `${d.before.awarded} of ${d.before.decided}`
    ),
    figureLine(
      `from ${bond.rulesFrom}`,
      `${today.awarded} of ${today.decided}`,
      `${d.from.awarded} of ${d.from.decided}`
    ),
    figureLine('crunch multiple', num(crunch), num(d.crunch))
  ];
}

/**
 * The section's lines; affordable-fit adds the heading and passes
 * check = ctcacCheck(file, rows, ACCEPTED.live) on a live build, with the live transcription's
 * rows, or ctcacCheck(file, rows, ACCEPTED.fixture) on a fixture build, with the fixture's rows.
 */
export function roundsReport(
  file: RoundsFile,
  model: RoundsModel,
  ctx: CompileCtx,
  check: CtcacCheck,
  notes: RoundListNotes = { stateTotals: STATE_TOTALS, noFinalList: NO_FINAL_LIST }
): string[] {
  const lines = file.programmes.flatMap((p) => programmeLines(p, model, notes));
  const bond = file.programmes.find((p) => p.id === CLOSING_POOL);
  if (bond && !ctx.fixture) lines.push('', ...bondLines(bond, model));
  const list = (items: readonly string[]) =>
    items.length === 0 ? ['  - none'] : items.map((s) => `  - ${s}`);
  lines.push(
    '',
    '- CTCAC cross-check, accepted cases (the row follows the round’s list):',
    ...list(check.accepted),
    '- 4% credit awards whose bond row is undecided (the round’s list not held):',
    ...list(check.undecided)
  );
  if (!ctx.fixture) {
    const held = '- Bond rounds read from the held sheet, their final list not found';
    if (notes.noFinalList.length === 0) lines.push('', `${held}: none`);
    else {
      lines.push('', `${held}:`, ...notes.noFinalList.map((r) => `  - ${r.round}: ${r.note}`));
    }
    if (CITY_CALLS_LEFT_OUT.length === 0) lines.push('', '- City calls left out: none');
    else {
      lines.push(
        '',
        '- City calls left out:',
        ...CITY_CALLS_LEFT_OUT.map((c) => `  - ${c.call}: ${c.why}`)
      );
    }
  }
  return lines;
}
