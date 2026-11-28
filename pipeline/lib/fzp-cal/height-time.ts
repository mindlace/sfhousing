/**
 * Stage time by height band (building-choice spec, "Construction time by height band"; ruling F8):
 * per band of proposed stories, the Kaplan-Meier median of each model stage, `permitIssued` (issued
 * to first construction document) and `construction` (first construction document to completion),
 * counting open, exited and purge-censored spells as unfinished, over the pooled median of the same
 * stage. Thin or median-less bands merge, re-merging until every group has a median. A pure
 * function over the spells the transition tables are fitted on, joined to their histories on the
 * project id.
 */
import type { HeightTimeModel } from '../../../src/lib/sim/choice/types';
import { MONTH_DAYS } from '../../../src/lib/timelapse/time';
import type { Day, Provenance, Stage } from '../../../src/lib/timelapse/types';
import { isoOf } from '../../project-records/parse';
import { median } from '../../project-records/multiphase';
import { datasf } from './provenance';
import type { CalProfile, NormHistory, Spell } from './types';
import type { CalOutput } from './calibrate';

/** Band edges in proposed stories (builder's call, the raw pull's bands); 999 is any. */
export const HEIGHT_BANDS = [4, 7, 12, 20, 999] as const;

/** The index of the first edge at or above `stories`. */
export function bandIndex(edges: readonly number[], stories: number): number {
  const i = edges.findIndex((edge) => stories <= edge);
  return i < 0 ? edges.length - 1 : i;
}

/** A history's proposed stories and its stage entry days as recorded (before imputation). */
export interface StoriedHistory {
  stories: number;
  entered: Partial<Record<Stage, Day>>;
}

/** By history id, the histories that record at least 1 proposed story. */
export function storiedById(histories: readonly NormHistory[]): Map<string, StoriedHistory> {
  const m = new Map<string, StoriedHistory>();
  for (const h of histories) {
    const s = h.src.storiesProposed;
    if (s !== null && s >= 1) m.set(h.id, { stories: s, entered: h.src.entered });
  }
  return m;
}

/** The stage a timed stage ends in. */
const NEXT = {
  permitFiled: 'permitIssued',
  permitIssued: 'construction',
  construction: 'complete'
} as const satisfies Record<string, Stage>;

/**
 * Durations in days of the completed (`advance`) spells of `stage` entered in `[from, to]` whose
 * history records its stories, per band of `edges`. Censored spells and exits are left out, and so
 * is a spell whose start or end day the records do not hold (a gap the normalisation imputed,
 * which would time it at 0 days).
 */
export function completedByBand(
  spells: readonly Spell[],
  histories: ReadonlyMap<string, StoriedHistory>,
  stage: keyof typeof NEXT,
  edges: readonly number[],
  [from, to]: readonly [Day, Day]
): number[][] {
  const out = edges.map((): number[] => []);
  for (const s of spells) {
    if (s.stage !== stage || s.outcome !== 'advance' || s.e < from || s.e > to) continue;
    const h = histories.get(s.projectId);
    if (h === undefined) continue;
    if (h.entered[stage] === undefined || h.entered[NEXT[stage]] === undefined) continue;
    out[bandIndex(edges, h.stories)].push(s.x);
  }
  return out;
}

/** A spell's length in days; `done` when it ended in the next stage, else still unfinished. */
export interface TimedSpell {
  x: number;
  done: boolean;
}

/**
 * Every spell of `stage` entered in `[from, to]` by a storied history, per band of `edges`. An
 * `advance` is done and kept only when the history holds the stage's start and end days (as
 * `completedByBand`); any other outcome (censored, or an exit) is unfinished at its length and
 * kept when the history holds the stage's start day.
 */
export function spellsByBand(
  spells: readonly Spell[],
  histories: ReadonlyMap<string, StoriedHistory>,
  stage: 'permitIssued' | 'construction',
  edges: readonly number[],
  [from, to]: readonly [Day, Day]
): TimedSpell[][] {
  const out = edges.map((): TimedSpell[] => []);
  for (const s of spells) {
    if (s.stage !== stage || s.e < from || s.e > to) continue;
    const h = histories.get(s.projectId);
    if (h === undefined || h.entered[stage] === undefined) continue;
    const done = s.outcome === 'advance';
    if (done && h.entered[NEXT[stage]] === undefined) continue;
    out[bandIndex(edges, h.stories)].push({ x: s.x, done });
  }
  return out;
}

/**
 * The first event length at which the Kaplan-Meier estimate of still being in the stage is 0.5 or
 * less; null when it never is. Each distinct event length removes its events from the spells of
 * that length or longer: unfinished spells at an event's length are still at risk at that length
 * (events leave the risk set before unfinished spells do).
 */
export function survivalMedian(spells: readonly TimedSpell[]): number | null {
  const sorted = [...spells].sort((a, b) => a.x - b.x);
  let survival = 1;
  let i = 0;
  while (i < sorted.length) {
    const x = sorted[i].x;
    const atRisk = sorted.length - i;
    let events = 0;
    while (i < sorted.length && sorted[i].x === x) {
      if (sorted[i].done) events++;
      i++;
    }
    if (events === 0) continue;
    survival *= 1 - events / atRisk;
    if (survival <= 0.5 + 1e-12) return x;
  }
  return null;
}

const SCALE: Record<number, number> = { 2: 1e2, 4: 1e4, 6: 1e6 };
const round = (x: number, places: 2 | 4 | 6): number =>
  Math.round(x * SCALE[places]) / SCALE[places];

/** One band's figures in one stage: spell counts and medians in months (2 places). */
export interface HeightBandFit {
  upTo: number;
  stage: 'permitIssued' | 'construction';
  completed: number;
  unfinished: number;
  completedMedianMonths: number | null;
  fittedMedianMonths: number | null;
}

/**
 * The fit's figures: `bands` per edge of `HEIGHT_BANDS` before merging, `merged` as shipped, and
 * `merges` the merge entries the provenance lists (empty when none).
 */
export interface HeightTimeDiagnostics {
  bands: HeightBandFit[];
  merged: HeightBandFit[];
  merges: string[];
}

const diagnostics = new WeakMap<HeightTimeModel, HeightTimeDiagnostics>();

/** The figures `fitHeightTime` recorded for the model it returned; undefined for any other. */
export function heightTimeDiagnostics(model: HeightTimeModel): HeightTimeDiagnostics | undefined {
  return diagnostics.get(model);
}

const STAGES = ['permitIssued', 'construction'] as const;

function bandFit(
  upTo: number,
  stage: 'permitIssued' | 'construction',
  spells: readonly TimedSpell[]
): HeightBandFit {
  const done = spells.filter((s) => s.done).map((s) => s.x);
  const completedMedian = median(done);
  const fittedMedian = survivalMedian(spells);
  return {
    upTo,
    stage,
    completed: done.length,
    unfinished: spells.length - done.length,
    completedMedianMonths: completedMedian === null ? null : round(completedMedian / MONTH_DAYS, 2),
    fittedMedianMonths: fittedMedian === null ? null : round(fittedMedian / MONTH_DAYS, 2)
  };
}

/**
 * The height-band model with one step from `asOf`. Each stage's medians count unfinished spells
 * (open, exited and purge-censored) by Kaplan-Meier (`survivalMedian`). A band with fewer than
 * `cal.sizeMinN` completed spells in either stage, or with no fitted median in either stage,
 * merges into the band below; the first band, while no band below exists, merges into the one
 * above (the size model's rule). When either stage's pooled fitted median does not exist, or
 * every band is thin, one band at multiplier 1 whose months are the pooled fitted construction
 * median, or 0 (tier 4, invented) when that does not exist. `filedToIssued` reports the median
 * months of completed `permitFiled` spells (filing to issue) on the same bands; it is not
 * modelled. The fit's figures are recorded for `heightTimeDiagnostics`.
 */
export function fitHeightTime(
  spells: readonly Spell[],
  histories: readonly NormHistory[],
  cal: CalProfile,
  window: readonly [Day, Day],
  asOf: Day
): {
  model: HeightTimeModel;
  filedToIssued: { upTo: number; median: number; n: number }[];
} {
  const storied = storiedById(histories);
  const issued = spellsByBand(spells, storied, 'permitIssued', HEIGHT_BANDS, window);
  const built = spellsByBand(spells, storied, 'construction', HEIGHT_BANDS, window);
  const byStage = { permitIssued: issued, construction: built };
  const filed = completedByBand(spells, storied, 'permitFiled', HEIGHT_BANDS, window);
  const isoWindow: [string, string] = [isoOf(window[0]), isoOf(window[1])];
  const sources = [datasf('permits'), datasf('planningProjects')];
  const of = <T>(xs: T[][], bands: readonly number[]) => bands.flatMap((i) => xs[i]);
  const completed = (xs: readonly TimedSpell[]) => xs.filter((s) => s.done).length;
  const rawBands = STAGES.flatMap((stage) =>
    HEIGHT_BANDS.map((upTo, i) => bandFit(upTo, stage, byStage[stage][i]))
  );

  // A member set ships as a band when both stages hold sizeMinN completed spells and a median.
  const hasMedian = (bands: readonly number[]) =>
    STAGES.every((stage) => survivalMedian(of(byStage[stage], bands)) !== null);
  const fits = (bands: readonly number[]) =>
    STAGES.every((stage) => completed(of(byStage[stage], bands)) >= cal.sizeMinN) &&
    hasMedian(bands);
  const groups: { upTo: number; bands: number[] }[] = [];
  let carry: number[] = [];
  const merged: string[] = [];
  for (let b = 0; b < HEIGHT_BANDS.length; b++) {
    const members = [...carry, b];
    const own = issued[b].length + built[b].length > 0;
    if (fits(members)) {
      groups.push({ upTo: HEIGHT_BANDS[b], bands: members });
      carry = [];
    } else if (groups.length > 0) {
      const last = groups[groups.length - 1];
      last.upTo = HEIGHT_BANDS[b];
      last.bands.push(...members);
      if (own) merged.push(`${HEIGHT_BANDS[b]} into the band below`);
      // A group that loses its median by the merge merges again by the same rule: into the group
      // below, the first into the band above (it rejoins the carry). All bands together are the
      // pooled spells, whose medians exist whenever bands are fitted at all.
      while (groups.length > 0 && !hasMedian(groups[groups.length - 1].bands)) {
        const top = groups.pop()!;
        const low = top.bands[0] === 0 ? 1 : HEIGHT_BANDS[top.bands[0] - 1] + 1;
        if (groups.length > 0) {
          const below = groups[groups.length - 1];
          merged.push(`${low} to ${top.upTo} into the band below (no median after merging)`);
          below.upTo = top.upTo;
          below.bands.push(...top.bands);
        } else {
          merged.push(`${low} to ${top.upTo} into the band above (no median after merging)`);
          carry = top.bands;
        }
      }
    } else {
      carry = members;
      if (own) merged.push(`${HEIGHT_BANDS[b]} into the band above`);
    }
  }

  const allBands = HEIGHT_BANDS.map((_, i) => i);
  const n = [...issued, ...built].reduce((a, xs) => a + xs.length, 0);
  const pooledIssued = survivalMedian(issued.flat());
  const pooledBuilt = survivalMedian(built.flat());
  const filedRow = (upTo: number, bands: readonly number[]) => {
    const xs = of(filed, bands);
    const m = median(xs);
    return m === null ? [] : [{ upTo, median: round(m / MONTH_DAYS, 2), n: xs.length }];
  };
  const shipped = (gs: readonly { upTo: number; bands: number[] }[]) =>
    STAGES.flatMap((stage) => gs.map((g) => bandFit(g.upTo, stage, of(byStage[stage], g.bands))));
  const countsText = (gs: readonly { upTo: number; bands: number[] }[]) =>
    gs
      .map(
        (g) =>
          `up to ${g.upTo}: ` +
          STAGES.map((stage) => {
            const xs = of(byStage[stage], g.bands);
            const done = completed(xs);
            return `${stage} ${done} completed and ${xs.length - done} unfinished`;
          }).join(', ')
      )
      .join('; ');
  const medianText =
    'the medians count unfinished spells (open, exited and purge-censored) at their observed length by Kaplan-Meier, the first length at which the estimate of still being in the stage is 0.5 or less';

  if (pooledIssued === null || pooledBuilt === null || groups.length === 0) {
    // One band, its multiplier 1 by definition; its months the pooled fitted construction median.
    const one = [{ upTo: 999, bands: allBands }];
    const months = pooledBuilt === null ? 0 : round(pooledBuilt / MONTH_DAYS, 4);
    const reason =
      pooledIssued === null || pooledBuilt === null
        ? `the pooled estimate never reaches 0.5 in ${STAGES.filter((s) => survivalMedian(byStage[s].flat()) === null).join(' and ')}`
        : `fewer than SIZE_MIN_N = ${cal.sizeMinN} completed spells or no median in every band`;
    const fallback: Provenance =
      pooledBuilt === null
        ? {
            tier: 4,
            label:
              'Stage time by height: one band, multiplier 1 (invented: no construction median)',
            sources,
            method: `${reason} for spells with recorded stories entered in ${isoWindow[0]} to ${isoWindow[1]}, so one band at multiplier 1 and 0 construction months (invented); ${medianText}; ${countsText(one)}`,
            ...(n > 0 ? { n, window: isoWindow } : {})
          }
        : {
            tier: 0,
            label: `SF building permits ${isoWindow[0].slice(0, 4)}–${isoWindow[1].slice(0, 4)}: stage time, one band (tier 0)`,
            sources,
            method: `${reason}, so one band: multiplier 1 by definition, construction months the pooled fitted median of ${built.flat().length} construction spells; ${medianText}; ${countsText(one)}`,
            n,
            window: isoWindow
          };
    const model: HeightTimeModel = {
      upTo: [999],
      steps: [
        {
          from: asOf,
          value: { permitIssued: [1], construction: [1], constructionMonths: [months] }
        }
      ],
      provenance: fallback
    };
    // The fallback ships one band: no merge of shipped bands happened (the provenance lists none).
    diagnostics.set(model, { bands: rawBands, merged: shipped(one), merges: [] });
    return { model, filedToIssued: filedRow(999, allBands) };
  }

  // Every shipped group has a median in both stages (the merge above); fail loudly if not.
  const fitted = (xs: TimedSpell[]): number => {
    const m = survivalMedian(xs);
    if (m === null) throw new Error('height band without a median');
    return m;
  };
  // A pooled median of 0 days (every interval recorded on one day) scales nothing: multiplier 1.
  const ratio = (xs: TimedSpell[], pooled: number) =>
    pooled > 0 ? round(fitted(xs) / pooled, 6) : 1;
  const permitIssued = groups.map((g) => ratio(of(issued, g.bands), pooledIssued));
  const construction = groups.map((g) => ratio(of(built, g.bands), pooledBuilt));
  const constructionMonths = groups.map((g) => round(fitted(of(built, g.bands)) / MONTH_DAYS, 4));
  const filedToIssued = groups.flatMap((g) => filedRow(g.upTo, g.bands));
  const mergedText =
    merged.length > 0 ? `thin bands merged (${merged.join('; ')})` : 'no thin bands';

  const model: HeightTimeModel = {
    upTo: groups.map((g) => g.upTo),
    steps: [{ from: asOf, value: { permitIssued, construction, constructionMonths } }],
    provenance: {
      tier: 0,
      label: `SF building permits ${isoWindow[0].slice(0, 4)}–${isoWindow[1].slice(0, 4)}: stage time by height band (tier 0)`,
      sources,
      method: `per band of proposed stories (edges ${HEIGHT_BANDS.join(', ')}, the raw pull's bands, builder's call; 999 = any), the median spell of each stage over that stage's pooled median: permitIssued (issued to first construction document) on ${issued.flat().length} spells, construction (first construction document to completion) on ${built.flat().length}; spells entered in ${isoWindow[0]} to ${isoWindow[1]}; ${medianText}; histories without proposed stories and spells whose start or end the records do not hold left out, no-FCD completions have no spell (ruling P1); a band with fewer than SIZE_MIN_N = ${cal.sizeMinN} completed spells or no median in either stage merges into its lower neighbour, the first into its upper one; ${mergedText}; constructionMonths is the band's construction median in months; ${countsText(groups)}`,
      n,
      window: isoWindow
    }
  };
  diagnostics.set(model, { bands: rawBands, merged: shipped(groups), merges: [...merged] });
  return { model, filedToIssued };
}

const UNAVAILABLE =
  'Per-band counts and medians are not available for this model (it was not fitted in this run).';
const OUTSIDE =
  "Outside: Terner Labs' simulator assumes 14, 18 and 24 months for low, mid and high-rise (tier 3); nothing reads it.";
const TABLE_HEAD = [
  '| up to (stories) | stage | completed | unfinished | completed median (months) | fitted median (months) |',
  '| --- | --- | ---: | ---: | ---: | ---: |'
];
const cell = (x: number | null) => (x === null ? '—' : String(x));
const fitRow = (b: HeightBandFit) =>
  `| ${b.upTo} | ${b.stage} | ${b.completed} | ${b.unfinished} | ${cell(b.completedMedianMonths)} | ${cell(b.fittedMedianMonths)} |`;

/** The height-band fit's lines for the calibration report; it only prints, nothing is adjusted. */
export function heightTimeReportExtra(out: CalOutput): string[] {
  const model = out?.calibration?.heightTime;
  if (!model) return [UNAVAILABLE, OUTSIDE];
  const fitted = heightTimeDiagnostics(model);
  const lines: string[] = [];
  let construction: (number | null)[];
  if (fitted) {
    lines.push(
      'Height bands, per band and stage (before merging):',
      '',
      ...TABLE_HEAD,
      ...fitted.bands.map(fitRow),
      '',
      'Bands as shipped (after merging):',
      '',
      ...TABLE_HEAD,
      ...fitted.merged.map(fitRow)
    );
    if (fitted.merges.length > 0) lines.push('', `Merged: ${fitted.merges.join('; ')}.`);
    construction = fitted.merged
      .filter((b) => b.stage === 'construction')
      .map((b) => b.fittedMedianMonths);
  } else {
    const value = model.steps[0]?.value;
    construction = value ? [...value.constructionMonths] : [];
    lines.push(
      'Bands as shipped (after merging):',
      '',
      '| up to (stories) | permitIssued multiplier | construction multiplier | construction months |',
      '| --- | ---: | ---: | ---: |',
      ...model.upTo.map(
        (upTo, i) =>
          `| ${upTo} | ${value?.permitIssued[i] ?? '—'} | ${value?.construction[i] ?? '—'} | ${value?.constructionMonths[i] ?? '—'} |`
      ),
      '',
      UNAVAILABLE
    );
  }
  const rises = construction.every(
    (m, i) => i === 0 || (m !== null && m > (construction[i - 1] ?? NaN))
  );
  if (construction.length > 1 && !rises) {
    lines.push(
      '',
      'Construction medians do not rise from the lowest shipped band to the highest; nothing is adjusted.'
    );
  }
  lines.push('', OUTSIDE);
  return lines;
}
