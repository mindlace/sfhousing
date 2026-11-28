// The record check's funding lines (money-limited unit): a current-law world run held to the
// federal record. The lines are appended to the check's own, before its exit code.
import { FIXTURE_LABEL } from '../../pipeline/lib/fzp-cal/ctcac';
import { WAIT_EXPIRY_MONTHS } from '../../src/lib/sim/finance/instruments';
import { dayOf } from '../../src/lib/sim/world/dates';
import { monthOfDay } from '../../src/lib/sim/world/months';
import { NO_DAY, ORIGIN_SIM, type World } from '../../src/lib/sim/world/types';
import { MONTH_DAYS, type Day } from '../../src/lib/timelapse/time';
import { STAGE_ORDER, type Calibration, type FundingRecord } from '../../src/lib/timelapse/types';
import type { CheckLine, WorldRun } from '../record-check';

// The record values below are not in the calibration's record:
// - 17 months: the mean wait after a failed first application (tier 3, the money-limited plan's
//   literature reading).
// - 1.02: 5,835 credit-financed homes over 5,702 fully affordable completions of 2018 to 2025
//   (DataSF Housing Production, tier 2).
const MEAN_WAIT_MONTHS = 17;
const FEDERAL_SHARE_OF_AWARDS = 1.02;

const STAGES = STAGE_ORDER.length;
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');

export interface FundingWindow {
  years: [number, number, number];
  from: Day; // 1 January of the first year
  to: Day; // 31 December of the third
}

/** The first three calendar years that start after asOf. */
export function fundingWindow(asOf: Day): FundingWindow {
  const first = new Date(asOf * 86_400_000).getUTCFullYear() + 1;
  return {
    years: [first, first + 1, first + 2],
    from: dayOf(first, 1, 1),
    to: dayOf(first + 2, 12, 31)
  };
}

export interface FundedAward {
  row: number;
  applied: Day;
  awarded: Day; // the row's earliest entered stage day
  homes: number;
  programmes: string[];
}

/** Every simulated, funded, affordable row of the world. */
export function fundedAwards(world: World): FundedAward[] {
  const p = world.projects;
  const out: FundedAward[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.origin[row] !== ORIGIN_SIM || p.kind[row] !== 1 || p.funded[row] !== 1) continue;
    let awarded = NO_DAY;
    for (let s = 0; s < STAGES; s++) {
      const d = p.entered[row * STAGES + s];
      if (d !== NO_DAY && (awarded === NO_DAY || d < awarded)) awarded = d;
    }
    if (awarded === NO_DAY) continue;
    out.push({
      row,
      applied: p.applied[row],
      awarded,
      homes: p.units[row],
      programmes: p.programmes[row] === '' ? [] : p.programmes[row].split(',')
    });
  }
  return out;
}

const mk = (
  check: string,
  status: CheckLine['status'],
  sim: number | null,
  simN: number,
  target: number | null,
  tol: number | null,
  n: number | null
): CheckLine => ({ check, status, sim, simN, target, tol, n });

export function fundingCheckLines(run: WorldRun, cal: Calibration): CheckLine[] {
  const funding = cal.baselineFunding;
  const record: FundingRecord | undefined = funding?.check.record;
  if (!funding || !record)
    return [mk('funding: record absent', 'report', null, 0, null, null, null)];
  const win = fundingWindow(cal.asOf);
  const thirdDecember = monthOfDay(cal.asOf, win.to);
  const world = run.world;
  if (world.month < thirdDecember)
    throw new Error(
      `funding checks need model month ${thirdDecember}; the run reached ${world.month}`
    );
  const fixture = record.provenance[0]?.label.startsWith(FIXTURE_LABEL) ?? false;
  const status = (s: CheckLine['status']): CheckLine['status'] => (fixture ? 'report' : s);

  const all = fundedAwards(world);
  const inWindow = all.filter((a) => a.awarded >= win.from && a.awarded <= win.to);
  const poolOf = new Map(funding.programmes.map((g) => [g.id, g.pool]));
  const kindOf = new Map(funding.pools.map((q) => [q.id, q.kind]));
  const poolsOf = (a: FundedAward): Set<string> =>
    new Set(a.programmes.flatMap((g) => (poolOf.has(g) ? [poolOf.get(g)!] : [])));
  const federal = (a: FundedAward): boolean =>
    [...poolsOf(a)].some((q) => kindOf.get(q) === 'federal');
  const sum = (as: FundedAward[]): number => as.reduce((t, a) => t + a.homes, 0);

  const lines: CheckLine[] = [];

  // Federal-backed homes a year: the record's range is per year, the midpoint ± half-width.
  const [lo, hi] = record.federalHomesThreeYearRange;
  const fedAwards = inWindow.filter(federal);
  const perYear = sum(fedAwards) / 3;
  lines.push(
    mk(
      'funding: federal-backed homes a year',
      status(perYear >= lo && perYear <= hi ? 'pass' : 'miss'),
      perYear,
      fedAwards.length,
      (lo + hi) / 2,
      (hi - lo) / 2,
      record.provenance[0]?.n ?? null
    )
  );

  // Waits, in months.
  const waits = inWindow.map((a) => (a.awarded - a.applied) / MONTH_DAYS);
  const longest = waits.length ? Math.max(...waits) : null;
  const limit = WAIT_EXPIRY_MONTHS.value + 1;
  lines.push(
    mk(
      'funding: longest wait, months (at most)',
      longest === null ? 'report' : status(longest <= limit ? 'pass' : 'miss'),
      longest,
      waits.length,
      limit,
      null,
      null
    )
  );
  lines.push(
    mk(
      'funding: mean wait, months',
      'report',
      waits.length ? waits.reduce((t, w) => t + w, 0) / waits.length : null,
      waits.length,
      MEAN_WAIT_MONTHS,
      null,
      null
    )
  );

  // Homes waiting at the third December: the line's waiting homes plus awarded homes not yet
  // started or ended.
  const line = world.line as unknown as { waitHomes: Int32Array; waitThrough: number };
  const p = world.projects;
  const pending = all.filter((a) => {
    if (a.awarded > win.to) return false;
    const built = p.entered[a.row * STAGES + CONSTRUCTION];
    if (built !== NO_DAY && built <= win.to) return false;
    const end = p.endDay[a.row];
    return end === NO_DAY || end > win.to;
  });
  const waiting = line.waitHomes[Math.min(thirdDecember, line.waitThrough)] + sum(pending);
  const [first, second] = record.waitingHomes;
  if (first) {
    const out = waiting < first.homes / 2 || waiting > first.homes * 2;
    lines.push(
      mk(
        `funding: homes waiting, third December${out ? ' (outside half to double)' : ''}`,
        'report',
        waiting,
        pending.length,
        first.homes,
        null,
        first.projects
      )
    );
  }
  if (second)
    lines.push(
      mk(
        'funding: homes waiting, third December, against December 2025',
        'report',
        waiting,
        pending.length,
        second.homes,
        null,
        second.projects
      )
    );

  // Pools in awards.
  const total = sum(inWindow);
  let federalSeen = false;
  for (const pool of funding.pools) {
    const mine = inWindow.filter((a) => poolsOf(a).has(pool.id));
    const isFirstFederal = pool.kind === 'federal' && !federalSeen;
    if (pool.kind === 'federal') federalSeen = true;
    lines.push(
      mk(
        `funding: awarded homes with ${pool.id}`,
        'report',
        total > 0 ? sum(mine) / total : null,
        mine.length,
        isFirstFederal ? FEDERAL_SHARE_OF_AWARDS : null,
        null,
        null
      )
    );
  }
  return lines;
}
