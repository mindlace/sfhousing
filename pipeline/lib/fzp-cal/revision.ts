/**
 * `RevisionModel` (T4c; stage-calibration spec §4.9): how often a project resizes before
 * construction, and by how much. A pure function over the qualifying, normalised histories; the
 * ratio clamp is the registered rule `sc.revision.ratio-clamp` (§4.4a), and a pair whose count was
 * carried back from a later record is left out (`sc.revision.carried-excluded`, partner ruling).
 */
import { isoOf } from '../../project-records/parse';
import { isoToDay } from '../../project-records/multiphase';
import { PR } from '../quality-rules/pr';
import { binIndex } from '../../../src/lib/timelapse/model';
import {
  STAGE_ORDER,
  type Day,
  type RevisionModel,
  type Stage
} from '../../../src/lib/timelapse/types';
import { datasf } from './provenance';
import { round6, roundShares } from './round';
import type { CalProfile, NormHistory, RuleTally } from './types';
import { PLANNING_START } from './window';
import type { CalOutput } from './calibrate';

/** Ratio histogram edges (tier 4); they include 1 so shrink and grow shares are separable. */
export const REVISION_EDGES = [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3];
const RATIO_MIN = REVISION_EDGES[0];
const RATIO_MAX = REVISION_EDGES[REVISION_EDGES.length - 1];
const BINS = REVISION_EDGES.length - 1;

type AtStage = 'permitFiled' | 'permitIssued';

/**
 * project-records' Ruling U1 (pipeline/project-records/derive.ts `history`): a history carrying
 * pr.units.filed-zero or pr.units.split-filed has its `unitsAt.filed` copied from its next
 * recorded count, not observed. Partner ruling ("Exclude from resize estimate"): a pair that reads
 * that count is left out. The refile-links spec (In flight) leaves out the same pair of a history
 * carrying pr.units.site-part, whose Planning count is a larger site's than its permits', and of
 * one carrying pr.units.addition, whose counts may each be the added units or the building's.
 */
const CARRY_RULES: readonly string[] = [
  PR.unitsFiledZero,
  PR.unitsSplitFiled,
  PR.unitsSitePart,
  PR.unitsAddition
];
const CARRIED_STAGE: Stage = 'filed';

const carriedPair = (h: NormHistory, t: { previous: Stage; next: Stage }): boolean =>
  (t.previous === CARRIED_STAGE || t.next === CARRIED_STAGE) &&
  h.src.quality.some((q) => CARRY_RULES.includes(q));

/** The two revision entries, in output order (T4d records units for three stages only). */
const PAIR_TYPES: {
  at: AtStage;
  previous: Stage;
  next: Stage;
  completedOnly: boolean;
}[] = [
  { at: 'permitFiled', previous: 'filed', next: 'permitFiled', completedOnly: false },
  { at: 'permitIssued', previous: 'permitFiled', next: 'complete', completedOnly: true }
];

/** One counted pair of home counts (spec §4.9). */
export interface RevisionPair {
  id: string;
  at: AtStage;
  revised: boolean;
  /** clamped next ÷ previous */
  ratio: number;
  /** the history carries pr.history.refiled */
  tied: boolean;
}

/** A counted pair with its counts and its history's first recorded day, for the figures. */
interface CountedPair extends RevisionPair {
  previous: number;
  next: number;
  firstDay: Day;
}

/** A history's earliest stage entered, in `STAGE_ORDER`. */
function firstStage(h: NormHistory): Stage | null {
  return STAGE_ORDER.find((s) => h.eff[s] !== undefined) ?? null;
}

const bin = (ratio: number) => Math.min(binIndex(REVISION_EDGES, ratio), BINS - 1);

/** The ratio histogram of `pairs`' revised members; no revised pair: a point mass at "no change". */
function ratioProbs(pairs: readonly RevisionPair[]): number[] {
  const counts = new Array<number>(BINS).fill(0);
  let revised = 0;
  for (const p of pairs) {
    if (!p.revised) continue;
    counts[bin(p.ratio)]++;
    revised++;
  }
  if (revised === 0) counts[bin(1)] = 1;
  return roundShares(counts);
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const clampRatio = (ratio: number) => Math.min(Math.max(ratio, RATIO_MIN), RATIO_MAX);

const isTied = (h: NormHistory) => h.src.quality.includes(PR.historyRefiled);

/** The latest effective day a history entered. */
const latestDay = (h: NormHistory): Day | undefined => {
  const days = Object.values(h.eff).filter((day): day is Day => day !== undefined);
  return days.length === 0 ? undefined : Math.max(...days);
};

/**
 * A pair's two counts and the day that places it in the window. A tied history (pr.history.refiled)
 * with no permit count reads its permitFiled pair to the later record's proposed units, placed on
 * the history's latest entered day (the history records no day for the later filing, and its
 * latest day is on or after it).
 */
function pairCounts(
  h: NormHistory,
  t: (typeof PAIR_TYPES)[number]
): { previous: number | undefined; next: number | undefined; day: Day | undefined } {
  const previous = h.src.unitsAt[t.previous];
  const next = h.src.unitsAt[t.next];
  if (t.at === 'permitFiled' && next === undefined && isTied(h)) {
    return { previous, next: h.src.planningProposed?.units ?? undefined, day: latestDay(h) };
  }
  // the later stage's entry day; a completed history's end day stands in for `complete`
  const day =
    h.eff[t.next] ?? (h.end.kind === 'complete' && t.next === 'complete' ? h.end.day : undefined);
  return { previous, next, day };
}

function countPairs(
  norm: readonly NormHistory[],
  asOf: Day
): {
  pairs: CountedPair[];
  clamped: string[];
  excluded: string[];
  windowed: number;
  revised: number;
} {
  const from = isoToDay(PLANNING_START);
  const pairs: CountedPair[] = [];
  const clamped: string[] = [];
  const excluded: string[] = [];
  let revised = 0;
  let windowed = 0;

  for (const h of [...norm].sort((a, b) => compare(a.id, b.id))) {
    const first = firstStage(h);
    const firstDay = first === null ? undefined : h.eff[first];
    const tied = isTied(h);
    for (const t of PAIR_TYPES) {
      if (t.completedOnly && h.end.kind !== 'complete') continue;
      const { previous, next, day } = pairCounts(h, t);
      if (previous === undefined || next === undefined || !(previous >= 1 && next >= 1)) continue;
      if (day === undefined || day < from || day > asOf) continue;
      // a project's first stage is never revised (its proposal is revisions[0])
      if (first === t.at) continue;
      windowed++;
      if (carriedPair(h, t)) {
        excluded.push(`${h.id}:${t.at}`);
        continue;
      }
      // a history with no entered stage (a completion placed by its end day) bands by that day
      const base = { id: h.id, at: t.at, tied, previous, next, firstDay: firstDay ?? day };
      if (previous === next) {
        pairs.push({ ...base, revised: false, ratio: 1 });
        continue;
      }
      const raw = next / previous;
      const ratio = clampRatio(raw);
      revised++;
      if (ratio !== raw) clamped.push(`${h.id}:${t.at}`);
      pairs.push({ ...base, revised: true, ratio });
    }
  }
  clamped.sort(compare);
  excluded.sort(compare);
  return { pairs, clamped, excluded, windowed, revised };
}

/**
 * The fit's counted pairs in id order, then pair-type order; `clamped` and `excluded` (carried
 * pairs) sample `<id>:<stage>`, sorted; `windowed` counts pairs before the carried exclusion and
 * `revised` the counted pairs whose counts differ.
 */
export function revisionPairs(
  norm: readonly NormHistory[],
  asOf: Day
): {
  pairs: RevisionPair[];
  clamped: string[];
  excluded: string[];
  windowed: number;
  revised: number;
} {
  const counted = countPairs(norm, asOf);
  return {
    ...counted,
    pairs: counted.pairs.map(({ id, at, revised, ratio, tied }) => ({
      id,
      at,
      revised,
      ratio,
      tied
    }))
  };
}

/** Figures on the fit's pairs for the calibration report (refile-links spec). */
export interface RevisionDiagnostics {
  /** pair and changed-size counts per pair type, all histories and without tied ones */
  pairs: {
    at: RevisionPair['at'];
    all: number;
    allChanged: number;
    untied: number;
    untiedChanged: number;
  }[];
  /** by five-year band of first recorded day, ascending */
  bands: {
    /** band start year */
    from: number;
    all: BandFigures;
    untied: BandFigures;
  }[];
}

interface BandFigures {
  /** projects with a counted pair */
  projects: number;
  /** share of those projects that changed size; null with no project */
  changedShare: number | null;
  /** median change of the projects that changed size; null with none */
  medianChange: number | null;
}

/** The figures recorded for each model `revisionModel` returned. */
const DIAGNOSTICS = new WeakMap<RevisionModel, RevisionDiagnostics>();

/** The figures the fit recorded for this model object (a WeakMap lookup), else undefined. */
export function revisionDiagnostics(model: RevisionModel): RevisionDiagnostics | undefined {
  return DIAGNOSTICS.get(model);
}

const BAND_YEARS = 5;

function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface ProjectChange {
  band: number;
  tied: boolean;
  changed: boolean;
  change: number;
}

function bandFigures(projects: readonly ProjectChange[]): BandFigures {
  const changed = projects.filter((p) => p.changed);
  return {
    projects: projects.length,
    changedShare: projects.length === 0 ? null : changed.length / projects.length,
    medianChange: median(changed.map((p) => p.change))
  };
}

function diagnosticsOf(pairs: readonly CountedPair[]): RevisionDiagnostics {
  const rows = PAIR_TYPES.map((t) => {
    const own = pairs.filter((p) => p.at === t.at);
    const untied = own.filter((p) => !p.tied);
    return {
      at: t.at,
      all: own.length,
      allChanged: own.filter((p) => p.revised).length,
      untied: untied.length,
      untiedChanged: untied.filter((p) => p.revised).length
    };
  });
  // pairs arrive grouped by history, in pair-type order
  const byProject = new Map<string, CountedPair[]>();
  for (const p of pairs) {
    const own = byProject.get(p.id);
    if (own) own.push(p);
    else byProject.set(p.id, [p]);
  }
  const projects: ProjectChange[] = [...byProject.values()].map((own) => {
    const year = Number(isoOf(own[0].firstDay).slice(0, 4));
    return {
      band: year - (year % BAND_YEARS),
      tied: own[0].tied,
      changed: own.some((p) => p.revised),
      change: clampRatio(own[own.length - 1].next / own[0].previous)
    };
  });
  const bands = [...new Set(projects.map((p) => p.band))]
    .sort((a, b) => a - b)
    .map((from) => {
      const inBand = projects.filter((p) => p.band === from);
      return { from, all: bandFigures(inBand), untied: bandFigures(inBand.filter((p) => !p.tied)) };
    });
  return { pairs: rows, bands };
}

/**
 * The revision model (spec §4.9), the `sc.revision.ratio-clamp` tally (`fired` clamped pairs, `of`
 * revised pairs) and the `sc.revision.carried-excluded` tally (`fired` pairs left out because
 * their earlier count was carried back, `of` the windowed pairs before that exclusion); both
 * `sample` `<id>:<stage>`.
 */
export function revisionModel(
  norm: NormHistory[],
  asOf: Day,
  cal: CalProfile
): { revision: RevisionModel; clamp: RuleTally; carried: RuleTally } {
  const window: [string, string] = [PLANNING_START, isoOf(asOf)];
  const { pairs, clamped, excluded, windowed, revised: revisedPairs } = countPairs(norm, asOf);
  const clamp: RuleTally = { fired: clamped.length, of: revisedPairs, sample: clamped };
  const carried: RuleTally = { fired: excluded.length, of: windowed, sample: excluded };

  const pooledOk = pairs.length >= cal.revMinN;
  const rungs: string[] = [];
  let evidence = false;
  const at: RevisionModel['at'] = PAIR_TYPES.map((t) => {
    const own = pairs.filter((p) => p.at === t.at);
    let use: RevisionPair[] | null = null;
    let rung: string;
    if (own.length >= cal.revMinN) {
      use = own;
      rung = `${own.length} pairs, own`;
    } else if (pooledOk) {
      use = pairs;
      rung = `${own.length} pairs, fewer than REV_MIN_N = ${cal.revMinN}, so all ${pairs.length} pairs pooled`;
    } else {
      rung = `${own.length} pairs and ${pairs.length} pooled, fewer than REV_MIN_N = ${cal.revMinN}: no revision evidence, probability 0 (tier 4)`;
    }
    rungs.push(`${t.at} ${rung}`);
    if (use === null) {
      return {
        stage: t.at,
        probability: 0,
        ratio: { edges: [...REVISION_EDGES], probs: ratioProbs([]) }
      };
    }
    evidence = true;
    const revised = use.filter((p) => p.revised).length;
    return {
      stage: t.at,
      probability: round6(revised / use.length),
      ratio: { edges: [...REVISION_EDGES], probs: ratioProbs(use) }
    };
  });

  const sources = [datasf('planningProjects'), datasf('permits'), datasf('unitCompletions')];
  const clampText = `${clamp.fired} of ${clamp.of} revised pairs clamped to ${RATIO_MIN}x to ${RATIO_MAX}x (sc.revision.ratio-clamp, tier 4)`;
  const carriedText = `${carried.fired} pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded)`;
  const common = `pairs: ${rungs.join('; ')}; permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in ${window[0]} to ${window[1]}; a project's first stage is never revised; ${carriedText}; revised means the counts differ; ratio bins ${REVISION_EDGES.join(', ')} (tier 4), a ratio of exactly ${RATIO_MAX} in the last bin; ${clampText}; probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)`;
  const revision: RevisionModel = {
    at,
    provenance: evidence
      ? {
          tier: 2,
          label: `SF Planning & permit records ${window[0].slice(0, 4)}–${window[1].slice(0, 4)}: resizing before construction (tier 2)`,
          sources,
          method: common,
          n: pairs.length,
          window
        }
      : {
          tier: 4,
          label: 'Resizing before construction: no revision evidence (tier 4)',
          sources,
          method: `no revision evidence: ${common}`,
          n: pairs.length,
          window
        }
  };
  DIAGNOSTICS.set(revision, diagnosticsOf(pairs));
  return { revision, clamp, carried };
}

const fixed3 = (x: number | null) => (x === null ? '—' : x.toFixed(3));

/**
 * The resize figures for section 6 of the calibration report: pairs and changed-size pairs with
 * and without tied (re-filed) histories, and by five-year band of first recorded day the share of
 * projects that changed size and the median change of those that did.
 */
export function revisionReportExtra(out: CalOutput): string[] {
  // no model to report on (an output without a calibration): no line
  const model = out.calibration?.revision;
  if (model === undefined) return [];
  const diag = revisionDiagnostics(model);
  if (diag === undefined) {
    return ['Resize figures by re-filing and by band are not available for this model.'];
  }
  const lines = ['| pairs | all histories | without tied histories |', '| --- | --- | --- |'];
  for (const r of diag.pairs) {
    lines.push(`| ${r.at} pairs | ${r.all} | ${r.untied} |`);
    lines.push(`| ${r.at} changed size | ${r.allChanged} | ${r.untiedChanged} |`);
  }
  lines.push(
    '',
    '| first recorded | projects with a counted pair | share that changed size | median change of those that changed | projects with a counted pair, without tied | share that changed size, without tied | median change of those that changed, without tied |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  );
  for (const b of diag.bands) {
    const cells = [b.all, b.untied].flatMap((f) => [
      String(f.projects),
      fixed3(f.changedShare),
      fixed3(f.medianChange)
    ]);
    lines.push(`| ${b.from}–${b.from + BAND_YEARS - 1} | ${cells.join(' | ')} |`);
  }
  return lines;
}
