// The standing conditions of accepted record-check misses that are read in code (ruling
// closing-29; closing spec, § sec-design-checks). An accepted entry with a condition stays
// accepted only while its line misses short and the condition holds on the run; otherwise the line
// stays a miss and prints that it needs an owner's question. Each condition reads the run's rows
// as the record check reads them (`SimProject`) and the other lines of the same check.
import { HEIGHT_BANDS, bandIndex } from '../../pipeline/lib/fzp-cal/height-time';
import { LIMIT_BUCKETS } from '../../pipeline/lib/building-records';
import { median } from '../../pipeline/project-records/multiphase';
import { BACKING_CITY, ORIGIN_SIM, type World } from '../../src/lib/sim/world/types';
import type { InFlightProject } from '../../src/lib/timelapse/projects';
import type { Day } from '../../src/lib/timelapse/time';
import type { AffordableModel } from '../../src/lib/timelapse/types';
import type { CheckLine, SimProject, SimStats } from '../record-check';

/** One call site: its stories and homes. */
export interface CallSite {
  stories: number;
  homes: number;
}

/** What a standing condition reads of the record check's run. */
export interface StandingRun {
  /** Every simulated row of the run (`simProjectsOf`). */
  projects: readonly SimProject[];
  /** The check's window of days. */
  window: [Day, Day];
  /** `simStats` over the run's market rows alone, on the same window. */
  market: SimStats;
  /** The calibration's site draw; null when it fits none (or has no affordable model). */
  siteDraw: AffordableModel['siteDraw'];
  /** The recorded call sites with stories on record (`recordCallSitesOf`). */
  recordCallSites: readonly CallSite[];
}

/** A condition's reading: whether it holds, its figures, and the question when it does not. */
export interface Standing {
  holds: boolean;
  notes: string[];
  /** Why the line needs an owner's question; null when the condition holds. */
  question: string | null;
}

export type StandingCondition = (
  line: CheckLine,
  run: StandingRun,
  lines: readonly CheckLine[]
) => Standing;

/**
 * A row the City's site call bought: City-backed and simulated (as `money-measure`'s sites by year
 * count them).
 */
export function isCallSite(p: World['projects'], row: number): boolean {
  return p.origin[row] === ORIGIN_SIM && p.backing[row] === BACKING_CITY;
}

/**
 * The recorded call sites of `projects.json` (`affordable.origin` 'call') with stories on record.
 */
export function recordCallSitesOf(projects: readonly InFlightProject[]): CallSite[] {
  return projects
    .filter((p) => p.affordable?.origin === 'call' && p.stories !== null)
    .map((p) => ({ stories: p.stories!, homes: p.units }));
}

/** The line misses with the simulation below the records. */
export function missesShort(l: CheckLine): boolean {
  return l.sim !== null && l.target !== null && l.sim < l.target;
}

const homes = (x: number): string => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const share = (x: number): string => x.toFixed(3);
const ratio = (x: number): string => x.toFixed(3);

const notShort = (l: CheckLine): Standing => ({
  holds: false,
  notes: [],
  question: `the line misses long, not short (sim ${l.sim ?? 'none'}, records ${l.target ?? '—'})`
});

/**
 * Ruling closing-27, its condition as closing-29 states it: `homes per project ≤ upTo stories`
 * stays while the line misses short and both parts hold. The market part: the run's market rows
 * of the band, alone, have a median of homes under the line's floor (records − tolerance). The City
 * part: `siteDraw` is null, the run has call sites in the ten years, and they are fewer in the band
 * than the record's by share, or smaller there by median homes. Both parts pick their rows by the
 * day the line itself uses: the permit issued in the window (`simStats`' `homesPerProject`).
 * With no call site issued in the window the City part fails.
 */
export function homesPerProjectParts(upTo: number): StandingCondition {
  const band = HEIGHT_BANDS.indexOf(upTo as (typeof HEIGHT_BANDS)[number]);
  if (band < 0) throw new Error(`standing-conditions: ${upTo} is no height band's edge`);
  return (line, run) => {
    if (!missesShort(line)) return notShort(line);
    const notes: string[] = [];
    // The market part.
    const floor = line.target! - (line.tol ?? 0);
    const m = run.market.homesPerProject.find((b) => b.upTo === upTo);
    const marketHolds = m !== undefined && m.n > 0 && m.median < floor;
    notes.push(
      m === undefined || m.n === 0
        ? `market rows of the band: none, floor ${homes(floor)}`
        : `market rows of the band: median ${homes(m.median)} (n ${m.n}), ` +
            `${marketHolds ? 'under' : 'not under'} the floor ${homes(floor)}`
    );
    // The City part.
    const [from, to] = run.window;
    const inBand = (s: CallSite) => bandIndex(HEIGHT_BANDS, s.stories) === band;
    const runSites: CallSite[] = run.projects
      .filter((p) => p.callSite && p.issued !== null && p.issued >= from && p.issued <= to)
      .map((p) => ({ stories: p.stories, homes: p.units }));
    const runIn = runSites.filter(inBand);
    const recIn = run.recordCallSites.filter(inBand);
    const runShare = runSites.length === 0 ? 0 : runIn.length / runSites.length;
    const recShare =
      run.recordCallSites.length === 0 ? null : recIn.length / run.recordCallSites.length;
    const runMedian = median(runIn.map((s) => s.homes));
    const recMedian = median(recIn.map((s) => s.homes));
    const fewer = runSites.length > 0 && recShare !== null && runShare < recShare;
    const smaller = runMedian !== null && recMedian !== null && runMedian < recMedian;
    const drawNull = run.siteDraw === null;
    const none = runSites.length === 0;
    const cityHolds = drawNull && !none && (fewer || smaller);
    notes.push(`siteDraw ${drawNull ? 'null' : 'fitted'}`);
    const runLabel = none ? 'none issued in the window' : `${runIn.length} of ${runSites.length}`;
    notes.push(
      `call sites in the band: run ${runLabel} (${share(runShare)}), ` +
        `record ${recIn.length} of ${run.recordCallSites.length} ` +
        `(${recShare === null ? '—' : share(recShare)}), ${fewer ? 'fewer' : 'not fewer'}`
    );
    const runMed = runMedian === null ? '—' : homes(runMedian);
    const recMed = recMedian === null ? '—' : homes(recMedian);
    notes.push(
      `median homes there: run ${runMed}, record ${recMed}, ` +
        `${smaller ? 'smaller' : 'not smaller'}`
    );
    const fails = [
      ...(marketHolds ? [] : ['the market part fails']),
      ...(cityHolds
        ? []
        : [none ? 'the City part fails: no call site in the ten years' : 'the City part fails'])
    ];
    return {
      holds: fails.length === 0,
      notes,
      question: fails.length === 0 ? null : fails.join('; ')
    };
  };
}

/**
 * The bonus starts of the window, every bucket (the starts the over-limit lines count: a limit of
 * 1 or more, bonus room, built over the limit), that stand above their envelope's stories.
 */
function aboveEnvelope(run: StandingRun): SimProject[] {
  const [from, to] = run.window;
  return run.projects.filter(
    (p) =>
      p.start >= from &&
      p.start <= to &&
      p.limit >= 1 &&
      p.bonusRoom &&
      p.stories > p.limit &&
      (p.envelopeStories === null || p.stories > p.envelopeStories)
  );
}

/**
 * Ruling closing-28, its condition as closing-29 states it: `over limit ≤ upTo: median stories ÷
 * limit` stays while the line misses short and an affordable row of the bucket, at or under the
 * run's median, stands under the top of its lot's affordable bonus envelope (`envelopeStories`, the
 * engine's `bonusEnvelope`); with the standing conditions of `over limit ≤ 6: median stories ÷
 * limit` (closing-21): each of `shareChecks` (the share of starts over the limit, of this bucket
 * and of the ≤ 6 one, so both readings of "keeps the standing conditions" hold) passes or is a
 * report line, and no bonus start stands above its envelope's stories.
 */
export function affordableUnderEnvelope(
  upTo: number,
  shareChecks: readonly string[]
): StandingCondition {
  const bucket = LIMIT_BUCKETS.indexOf(upTo as (typeof LIMIT_BUCKETS)[number]);
  if (bucket < 0) throw new Error(`standing-conditions: ${upTo} is no limit bucket's edge`);
  return (line, run, lines) => {
    if (!missesShort(line)) return notShort(line);
    const [from, to] = run.window;
    const med = line.sim!;
    const under = run.projects.filter(
      (p) =>
        p.affordable &&
        p.start >= from &&
        p.start <= to &&
        p.limit >= 1 &&
        bandIndex(LIMIT_BUCKETS, p.limit) === bucket &&
        p.bonusRoom &&
        p.stories > p.limit &&
        p.stories / p.limit <= med + 1e-9 &&
        p.envelopeStories !== null &&
        p.stories < p.envelopeStories
    );
    const shares = shareChecks.map((check) => {
      const status = lines.find((l) => l.check === check)?.status ?? 'absent';
      return { text: `${check} ${status}`, holds: status === 'pass' || status === 'report' };
    });
    const above = aboveEnvelope(run);
    const notes = [
      under.length === 0
        ? `no affordable row at or under the median ${ratio(med)} under its envelope's top`
        : `affordable rows at or under the median ${ratio(med)} under their envelope's top: ` +
          under
            .map((p) => `row ${p.row}: ${p.stories} of a ${p.envelopeStories}-story envelope`)
            .join(', '),
      ...shares.map((x) => x.text),
      above.length === 1
        ? "1 bonus start above its envelope's stories"
        : `${above.length} bonus starts above their envelopes' stories`
    ];
    const fails = [
      ...(under.length > 0
        ? []
        : [
            "no affordable row of the bucket at or under the median stands under its envelope's top"
          ]),
      ...shares.filter((x) => !x.holds).map((x) => x.text),
      ...(above.length === 0 ? [] : [notes[notes.length - 1]])
    ];
    return {
      holds: fails.length === 0,
      notes,
      question: fails.length === 0 ? null : fails.join('; ')
    };
  };
}
