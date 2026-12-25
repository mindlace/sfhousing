// The effect audit (A1): which policy effects the model gives, and which of them a verdict says
// are real or the owner has ruled a stated limit: the runs' rows by subject and horizon, the
// flags, their keys and the rules that answer them.
import type { Offender } from '../money-monotone';
import type { BuildingType } from '../../src/lib/sim/choice/types';
import { utcParts } from '../../src/lib/fzp/time';
import { addMonths, firstOfMonth, isoOf } from '../../src/lib/sim/world/dates';
import type { Day } from '../../src/lib/timelapse/time';
import type { KeptFall, ProjectKind } from '../../src/lib/timelapse/types';

export type LotClass =
  'same' | 'retimed' | 'earlier' | 'later' | 'planOnly' | 'comparisonOnly' | 'resized';

export interface EffectRow {
  subject: string;
  horizon: string;
  net: number;
  funded: number;
  affordable: number;
  waiting: number;
  byClass: Record<LotClass, { lots: number; homes: number }>;
  byType: Record<'V' | 'III' | 'I', number>;
}

export type FlagKind =
  'no-effect' | 'below-comparison' | 'money-drop' | 'kept-fall' | 'off-differs';

export interface Flag {
  key: string;
  subject: string;
  kind: FlagKind;
  horizon: string;
  homes: number;
}

export interface Verdict {
  key: string;
  mechanism: string;
  evidence: string;
  tier: 0 | 1 | 2 | 3 | 4;
  /** A stated limit: a flagged effect the owner has ruled a known limit of the model, tier 4. */
  limit?: true;
  ruled: string;
  /** The key of the simulation (`manifest.groups.simulation`) the flag was traced on. */
  simulation: string;
}

export interface AuditProject {
  id: string;
  first: Day;
  homes: number;
  existing: number;
  stories: number | null;
  type: BuildingType | null;
  kind: ProjectKind;
  funded: boolean;
  construction: Day | null;
  completed: Day | null;
}

export interface AuditRun {
  projects: AuditProject[];
  series: { net: number[]; funded: number[]; affordable: number[]; waiting: number[] };
}

export interface AuditRuns {
  dataset: string;
  /** The key of the dataset's simulation; null for a dataset that names none. */
  simulation: string | null;
  asOf: Day;
  comparison: AuditRun;
  subjects: { subject: string; run: AuditRun }[];
  allOff: { subject: string; run: AuditRun }[];
  drops: Offender[];
  keptFalls: KeptFall[];
}

export const TOLERANCE = 5;
export const HORIZON_YEARS = [2030, 2035, 2040, 2050, 2060] as const;
export const LOT_CLASSES: readonly LotClass[] = [
  'same',
  'retimed',
  'earlier',
  'later',
  'planOnly',
  'comparisonOnly',
  'resized'
];

/** A defect in the audit's own inputs, never a finding about the model. */
export class AuditDefect extends Error {}

/** First day of each series index's month, n entries: the score statics' months[0..n-1]. */
export function seriesMonths(asOf: Day, n: number): Day[] {
  const first = firstOfMonth(asOf);
  return Array.from({ length: n }, (_, i) => addMonths(first, i));
}

/** 'YYYY-MM' of a month's first day. */
export function monthName(first: Day): string {
  return isoOf(first).slice(0, 7);
}

/** Each horizon's name and series index, in time order. */
export function horizonsOf(asOf: Day, n: number): { horizon: string; index: number }[] {
  const months = seriesMonths(asOf, n);
  const start = utcParts(firstOfMonth(asOf));
  const out: { horizon: string; index: number }[] = [];
  for (const y of HORIZON_YEARS) {
    const index = (y - start.y) * 12 + (12 - start.m);
    if (index >= 0 && index < n) out.push({ horizon: monthName(months[index]), index });
  }
  const last = n - 1;
  if (last >= 0 && !out.some((h) => h.index === last)) {
    out.push({ horizon: monthName(months[last]), index: last });
  }
  return out;
}

/** What a project adds to the net homes on a day. */
export function partAt(p: AuditProject, day: Day): number {
  if (p.completed !== null && p.completed <= day) return p.homes;
  if (p.construction !== null && p.construction <= day) return -p.existing;
  return 0;
}

/** Each index's sum of parts, read at the last day of the index's month. */
export function partsSeries(projects: readonly AuditProject[], asOf: Day, n: number): number[] {
  return seriesMonths(asOf, n).map((m) => {
    const day = addMonths(m, 1) - 1;
    return projects.reduce((a, p) => a + partAt(p, day), 0);
  });
}

export function classOf(
  plan: AuditProject | undefined,
  comparison: AuditProject | undefined
): LotClass {
  if (!plan) return 'comparisonOnly';
  if (!comparison) return 'planOnly';
  if (plan.first < comparison.first) return 'earlier';
  if (plan.first > comparison.first) return 'later';
  if (plan.homes !== comparison.homes) return 'resized';
  if (plan.construction !== comparison.construction || plan.completed !== comparison.completed) {
    return 'retimed';
  }
  return 'same';
}

function checkParts(who: string, run: AuditRun, asOf: Day): void {
  const n = run.series.net.length;
  const parts = partsSeries(run.projects, asOf, n);
  const months = seriesMonths(asOf, n);
  for (let i = 0; i < n; i++) {
    if (parts[i] !== run.series.net[i]) {
      throw new AuditDefect(
        `${who}: net ${run.series.net[i]} is not its projects' ${parts[i]} in ${monthName(months[i])}`
      );
    }
  }
}

const emptyClasses = () =>
  Object.fromEntries(LOT_CLASSES.map((c) => [c, { lots: 0, homes: 0 }])) as EffectRow['byClass'];

export function auditOf(runs: AuditRuns): { rows: EffectRow[]; flags: Flag[] } {
  const { asOf, comparison } = runs;
  checkParts('comparison', comparison, asOf);
  for (const s of runs.subjects) checkParts(s.subject, s.run, asOf);
  for (const s of runs.allOff) checkParts(`${s.subject} (all off)`, s.run, asOf);
  const n = comparison.series.net.length;
  const months = seriesMonths(asOf, n);
  const horizons = horizonsOf(asOf, n);
  const cmpById = new Map(comparison.projects.map((p) => [p.id, p]));
  const rows: EffectRow[] = [];
  for (const { subject, run } of runs.subjects) {
    const planById = new Map(run.projects.map((p) => [p.id, p]));
    const ids = [...new Set([...planById.keys(), ...cmpById.keys()])];
    for (const { horizon, index } of horizons) {
      const day = addMonths(months[index], 1) - 1;
      const byClass = emptyClasses();
      const byType: EffectRow['byType'] = { V: 0, III: 0, I: 0 };
      for (const id of ids) {
        const plan = planById.get(id);
        const cmp = cmpById.get(id);
        const pp = plan ? partAt(plan, day) : 0;
        const cp = cmp ? partAt(cmp, day) : 0;
        const cell = byClass[classOf(plan, cmp)];
        cell.lots += 1;
        cell.homes += pp - cp;
        if (plan?.type) byType[plan.type] += pp;
        if (cmp?.type) byType[cmp.type] -= cp;
      }
      const net = run.series.net[index] - comparison.series.net[index];
      const sum = LOT_CLASSES.reduce((a, c) => a + byClass[c].homes, 0);
      if (sum !== net) {
        throw new AuditDefect(
          `${subject}: classes sum to ${sum}, net effect is ${net} in ${horizon}`
        );
      }
      rows.push({
        subject,
        horizon,
        net,
        funded: run.series.funded[index] - comparison.series.funded[index],
        affordable: run.series.affordable[index] - comparison.series.affordable[index],
        waiting: run.series.waiting[index] - comparison.series.waiting[index],
        byClass,
        byType
      });
    }
  }
  return {
    rows,
    flags: flagsOf(
      runs,
      rows,
      horizons.map((h) => h.horizon)
    )
  };
}

/** A flag's key: subject, kind and horizon joined by colons, every space a hyphen. */
export function flagKey(subject: string, kind: FlagKind, horizon: string): string {
  return `${subject}:${kind}:${horizon}`.replace(/ /g, '-');
}

/** A money drop's subject: the presets it had, then the preset added, in the report's order. */
export function moneySubject(o: Offender): string {
  return `money:${o.from.join('+')}>${o.added}`;
}

function flagOf(subject: string, kind: FlagKind, horizon: string, homes: number): Flag {
  return { key: flagKey(subject, kind, horizon), subject, kind, horizon, homes };
}

const SERIES = ['net', 'funded', 'affordable', 'waiting'] as const;

/** The first month an all-off run's series differ from the comparison's, and the worst gap. */
function offDiffers(subject: string, run: AuditRun, cmp: AuditRun, months: Day[]): Flag | null {
  const n = Math.max(run.series.net.length, cmp.series.net.length);
  let first = -1;
  let worst = 0;
  for (let i = 0; i < n; i++) {
    for (const k of SERIES) {
      const d = (run.series[k][i] ?? 0) - (cmp.series[k][i] ?? 0);
      if (d === 0) continue;
      if (first < 0) first = i;
      if (Math.abs(d) > Math.abs(worst)) worst = d;
    }
  }
  return first < 0 ? null : flagOf(subject, 'off-differs', monthName(months[first]), worst);
}

function flagsOf(runs: AuditRuns, rows: readonly EffectRow[], horizonNames: string[]): Flag[] {
  const flags: Flag[] = [];
  const last = horizonNames[horizonNames.length - 1];
  for (const r of rows) {
    if (r.horizon === last && Math.abs(r.net) <= TOLERANCE) {
      flags.push(flagOf(r.subject, 'no-effect', r.horizon, r.net));
    }
    if (r.net < -TOLERANCE) flags.push(flagOf(r.subject, 'below-comparison', r.horizon, r.net));
  }
  for (const o of runs.drops) {
    flags.push(flagOf(moneySubject(o), 'money-drop', `${o.reading} ${o.year}`, o.after - o.before));
  }
  for (const k of runs.keptFalls) {
    flags.push(flagOf('start-model', 'kept-fall', `${k.feature} ${k.atBin}`, 0));
  }
  const months = seriesMonths(runs.asOf, runs.comparison.series.net.length);
  for (const a of runs.allOff) {
    const f = offDiffers(a.subject, a.run, runs.comparison, months);
    if (f) flags.push(f);
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return flags.sort(
    (a, b) => cmp(a.subject, b.subject) || cmp(a.kind, b.kind) || cmp(a.horizon, b.horizon)
  );
}

/** A stated limit: `limit` true at tier 4. */
export function isStatedLimit(v: Verdict): boolean {
  return v.limit === true && v.tier === 4;
}

/**
 * An entry answers a key for a simulation when the key and the simulation are the same and it is a
 * verdict at tier 3 or better or a stated limit. None answers for a dataset without the key of its
 * simulation (null).
 */
export function verdictMatches(v: Verdict, key: string, simulation: string | null): boolean {
  if (v.key !== key || v.simulation !== simulation) return false;
  return isStatedLimit(v) || (v.limit === undefined && v.tier <= 3);
}

/** The entry that answers a key for the simulation, if any. */
export function answerOf(
  key: string,
  verdicts: readonly Verdict[],
  simulation: string | null
): Verdict | undefined {
  return verdicts.find((v) => verdictMatches(v, key, simulation));
}

export function auditExit(
  flags: Flag[],
  verdicts: readonly Verdict[],
  simulation: string | null
): 0 | 1 {
  return flags.every((f) => answerOf(f.key, verdicts, simulation)) ? 0 : 1;
}

const flagsText = (n: number) => `${n} flag${n === 1 ? '' : 's'}`;

/**
 * The flags' answers: the verdicts, then the stated limits apart, each with its count of flags
 * and one line per mechanism and citation; then the count of flags with neither.
 */
export function answerLines(
  flags: readonly Flag[],
  verdicts: readonly Verdict[],
  simulation: string | null
): string[] {
  const verdictGroups = new Map<string, number>();
  const limitGroups = new Map<string, number>();
  let byVerdict = 0;
  let byLimit = 0;
  let none = 0;
  for (const f of flags) {
    const v = answerOf(f.key, verdicts, simulation);
    if (!v) {
      none += 1;
    } else if (isStatedLimit(v)) {
      byLimit += 1;
      const g = `${v.mechanism} (${v.evidence})`;
      limitGroups.set(g, (limitGroups.get(g) ?? 0) + 1);
    } else {
      byVerdict += 1;
      const g = `tier ${v.tier}: ${v.mechanism} (${v.evidence})`;
      verdictGroups.set(g, (verdictGroups.get(g) ?? 0) + 1);
    }
  }
  return [
    `Verdicts: ${flagsText(byVerdict)}`,
    ...[...verdictGroups].map(([g, n]) => `  ${flagsText(n)}, ${g}`),
    `Stated limits: ${flagsText(byLimit)}`,
    ...[...limitGroups].map(([g, n]) => `  ${flagsText(n)}: ${g}`),
    `Unanswered: ${flagsText(none)}`
  ];
}

export interface WorstProject {
  id: string;
  lotClass: LotClass;
  plan: AuditProject | null;
  comparison: AuditProject | null;
  difference: number;
}

/** The n projects whose plan part less comparison part at `day` is most negative; ties by id. */
export function worstProjects(
  comparison: AuditRun,
  plan: AuditRun,
  day: Day,
  n = 10
): WorstProject[] {
  const planById = new Map(plan.projects.map((p) => [p.id, p]));
  const cmpById = new Map(comparison.projects.map((p) => [p.id, p]));
  const out: WorstProject[] = [];
  for (const id of new Set([...planById.keys(), ...cmpById.keys()])) {
    const p = planById.get(id);
    const c = cmpById.get(id);
    const difference = (p ? partAt(p, day) : 0) - (c ? partAt(c, day) : 0);
    if (difference < 0) {
      out.push({ id, lotClass: classOf(p, c), plan: p ?? null, comparison: c ?? null, difference });
    }
  }
  out.sort((a, b) => a.difference - b.difference || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out.slice(0, n);
}

const dayText = (d: Day | null) => (d === null ? '-' : isoOf(d));

function projectText(p: AuditProject | null): string {
  if (!p) return '-';
  return (
    `first ${dayText(p.first)} construction ${dayText(p.construction)} ` +
    `completed ${dayText(p.completed)} homes ${p.homes}`
  );
}

/** A policy, round or every-policy flag's class line, type line and worst projects; [] for the rest. */
export function flagDetailLines(runs: AuditRuns, rows: readonly EffectRow[], flag: Flag): string[] {
  if (flag.kind !== 'no-effect' && flag.kind !== 'below-comparison') return [];
  const subject = runs.subjects.find((s) => s.subject === flag.subject);
  const row = rows.find((r) => r.subject === flag.subject && r.horizon === flag.horizon);
  if (!subject || !row) return [];
  const n = runs.comparison.series.net.length;
  const h = horizonsOf(runs.asOf, n).find((x) => x.horizon === flag.horizon);
  if (!h) return [];
  const day = addMonths(seriesMonths(runs.asOf, n)[h.index], 1) - 1;
  const classes = LOT_CLASSES.map(
    (c) => `${c} ${row.byClass[c].lots} lots ${row.byClass[c].homes} homes`
  ).join('; ');
  const types = (['V', 'III', 'I'] as const).map((t) => `${t} ${row.byType[t]}`).join('; ');
  const worst = worstProjects(runs.comparison, subject.run, day).map(
    (w) =>
      `  ${w.id} ${w.lotClass} ${w.difference}: plan ${projectText(w.plan)} | ` +
      `comparison ${projectText(w.comparison)}`
  );
  return [`  classes: ${classes}`, `  types: ${types}`, ...worst];
}

/** This simulation's verdicts and limits that answer no flag; reuses the one matching helper. */
export function unmatchedVerdicts(
  flags: readonly Flag[],
  verdicts: readonly Verdict[],
  simulation: string | null
): Verdict[] {
  return verdicts.filter(
    (v) => v.simulation === simulation && !flags.some((f) => verdictMatches(v, f.key, simulation))
  );
}

export const CONTROLLER_2045 = { low: 8504, high: 14646 } as const;

export const OUTSIDE_BOUNDS: readonly { place: string; bound: string; source: string }[] = [
  {
    place: 'Auckland',
    bound: 'Broad upzoning ~doubled construction, ~5% of stock',
    source: 'Greenaway-McGrevy'
  },
  {
    place: 'Urban Institute panel',
    bound: '+0.8% supply over 3–9 yrs vs 1–2.5%/yr for by-right',
    source: 'Urban Institute panel vs AEI critique'
  },
  {
    place: 'Houston',
    bound: '34k townhouses 2007–2020, ~0.5% of SFH parcels redeveloped',
    source: 'Houston lot-size reform'
  },
  {
    place: 'SB 9',
    bound: 'Near-zero uptake vs 700k "feasible"',
    source: 'Terner "SB 9 Turns One"'
  }
];

export interface ReportInput {
  planEffect2045: number;
  zoning: { subject: string; horizon: string; effect: number; law: number }[];
  money: { subject: string; horizon: string; funded: number; net: number }[];
  longest: { subject: string; secs: number } | null;
}

const group = (n: number) => n.toLocaleString('en-US');
const signed = (n: number) => (n >= 0 ? '+' : '') + group(n);

export function reportLines(x: ReportInput): string[] {
  const lines = [
    `Plan effect Dec 2045: ${group(x.planEffect2045)} homes, beside the Controller's ` +
      `${group(CONTROLLER_2045.low)} to ${group(CONTROLLER_2045.high)} units by 2045 ` +
      `(the Controller's own two scenarios)`
  ];
  for (const z of x.zoning) {
    const share = z.law === 0 ? 'n/a' : `${((100 * z.effect) / z.law).toFixed(1)}%`;
    lines.push(
      `Zoning ${z.subject} at ${z.horizon}: ${signed(z.effect)} homes, ` +
        `${share} of current law's ${group(z.law)}`
    );
  }
  for (const b of OUTSIDE_BOUNDS) {
    lines.push(`Outside bound, ${b.place}: ${b.bound} (${b.source}; landscape survey)`);
  }
  for (const m of x.money) {
    lines.push(
      `Money ${m.subject} at ${m.horizon}: ${signed(m.funded)} funded homes, ${signed(m.net)} homes`
    );
  }
  if (x.longest) lines.push(`Longest run: ${x.longest.subject}, ${x.longest.secs.toFixed(1)} s`);
  return lines;
}
