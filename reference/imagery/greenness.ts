import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';

/**
 * The satellite filter: which Sentinel-2 passes of a large site a reader may use. Greenness is
 * the mean NDVI over the site's lots and over the control ground beside it (fetch.py writes it);
 * a pass is dropped for cloud, for control ground unlike its neighbours' or for a site greener
 * than the ground beside it can make it.
 */

export interface Pass {
  day: string;
  image: string;
  link: string;
  siteGreenness: number;
  /** The mean over the control points. */
  controlGreenness: number;
  /** Each control point's greenness, in order; null where it has none. */
  controlPoints: (number | null)[];
  cloudShare: number;
}

export interface PassJudged extends Pass {
  /** Site over control; null when the control has no greenness. */
  ratio: number | null;
  kept: boolean;
  why: 'cloud' | 'control-outlier' | 'impossible' | null;
}

/**
 * Tuned on La Salle (site 4591D144), 2017 to 2026 (R23). The control's greenness swings from
 * about 0.28 in summer to 0.78 in winter within weeks, so a 45-day median dropped a dozen sound
 * passes at season turns; 20 days drops the smoke-hazed pass of 1 October 2020 and few others.
 */
export const GREENNESS_RULES = {
  /** Share of the site's pixels under cloud, cloud shadow or cirrus. */
  maxCloudShare: 0.05,
  /** Days either side of a pass whose kept passes give the control's median. */
  controlWindowDays: 20,
  /** Largest departure in NDVI of the control from that median. */
  controlDeparture: 0.15,
  /** Largest ratio of site to control greenness a pass may show. */
  maxRatio: 1.3
};

const DAY_MS = 86_400_000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** NDVI lies within -1 to 1; a value outside it is an error of the scene, such as the offset
 * taken twice off Sentinel-2C's early scenes (marked not corrected though they are). */
const possible = (p: Pass): boolean =>
  Math.abs(p.siteGreenness) <= 1 && Math.abs(p.controlGreenness) <= 1;

/** A pass's control is judged only against at least this many neighbours. */
const MIN_NEIGHBOURS = 2;

/**
 * The control outliers among `candidates` (possible, cloud-free passes in day order), worst
 * first: the pass whose control departs furthest from the median of its neighbours within
 * `controlWindowDays` (at least two, outliers already found left out) goes, and the rest are
 * judged again, until none departs by more than `controlDeparture`. So one hazy neighbour cannot
 * drop a sound pass, and two lone passes cannot drop each other.
 */
function controlOutliers(candidates: Pass[], rules: typeof GREENNESS_RULES): Set<Pass> {
  const out = new Set<Pass>();
  const days = new Map(candidates.map((p) => [p, dayNumber(p.day)]));
  for (;;) {
    let worst: { pass: Pass; departure: number } | null = null;
    for (const p of candidates) {
      if (out.has(p)) continue;
      const at = days.get(p) as number;
      const beside = candidates.filter(
        (q) =>
          q !== p &&
          !out.has(q) &&
          Math.abs((days.get(q) as number) - at) <= rules.controlWindowDays
      );
      if (beside.length < MIN_NEIGHBOURS) continue;
      const departure = Math.abs(
        p.controlGreenness - median(beside.map((q) => q.controlGreenness))
      );
      if (departure > rules.controlDeparture && (!worst || departure > worst.departure))
        worst = { pass: p, departure };
    }
    if (!worst) return out;
    out.add(worst.pass);
  }
}

/**
 * Every pass in day order, judged in four steps: greenness outside -1 to 1, site or control, is
 * impossible; over `maxCloudShare` is cloud; a control outlier among the possible, cloud-free
 * passes (`controlOutliers`); then a ratio over `maxRatio`, or no ratio, is impossible.
 */
export function judgePasses(passes: Pass[], rules = GREENNESS_RULES): PassJudged[] {
  const sorted = [...passes].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const clear = sorted.filter((p) => possible(p) && p.cloudShare <= rules.maxCloudShare);
  const outliers = controlOutliers(clear, rules);
  return sorted.map((p) => {
    const ratio = p.controlGreenness > 0 ? p.siteGreenness / p.controlGreenness : null;
    const judged = (why: PassJudged['why']): PassJudged => ({
      ...p,
      ratio,
      kept: why === null,
      why
    });
    if (!possible(p)) return judged('impossible');
    if (p.cloudShare > rules.maxCloudShare) return judged('cloud');
    if (outliers.has(p)) return judged('control-outlier');
    if (ratio === null || ratio > rules.maxRatio) return judged('impossible');
    return judged(null);
  });
}

/**
 * R34's numbers. The clearing is sought only inside the bracket the reader's own aerial photos
 * give, and each control point alone: a pass is judged against the same months of earlier years
 * at that point, so a control that dries in summer with the site counts the drying as normal.
 */
export const CLEARING_RULES = {
  /** First after: a kept pass at least this share below its baseline... */
  fallShare: 0.2,
  /** ...with every kept pass of this many days after it also that far below theirs. */
  holdDays: 120,
  /** The baseline: the median ratio of kept passes in the same month and this many months
   * either side, in earlier years. */
  monthSpread: 1
};

/** Two days: the last aerial photo with plants and the first with bare ground or work seen. */
export interface Bracket {
  from: string;
  to: string;
}

/** An aerial reading as the bracket needs it: a site file's, or a reader's with labels. */
export interface AerialReading {
  source: string;
  day?: string;
  ground: string;
  work: string;
  buildings: string[] | null;
}

const NO_BRACKET = 'no aerial photo with plants before one with bare ground or work seen';

/** Sentinel-2 starts in 2017: a bracket must close in a photo of this year or later. */
const FIRST_BRACKET_YEAR = 2018;

/**
 * The bracket from one role's aerial readings (R37): the first pair of neighbouring usable
 * photos, the earlier with plants and the later with bare ground or work seen, whose later photo
 * is of 2018 or after. A photo reads as its whole-site reading, or as more than half of the
 * buildings; one whose every reading is `cannot-tell` is not usable and is passed over; any
 * other photo (an old or a finished building, a mix) breaks the pair.
 */
export function aerialBracket(
  readings: AerialReading[],
  buildingCount: number
): { bracket: Bracket | null; reason: string | null } {
  const byDay = new Map<string, AerialReading[]>();
  for (const r of readings)
    if (r.source === 'naip' && r.day) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const mostly = (rs: AerialReading[], ground: string): boolean => {
    if (rs.some((r) => r.buildings === null && r.ground === ground)) return true;
    const named = new Set(rs.filter((r) => r.ground === ground).flatMap((r) => r.buildings ?? []));
    return buildingCount > 0 && named.size > buildingCount / 2;
  };
  const state = (rs: AerialReading[]): 'cleared' | 'planted' | 'unusable' | 'other' => {
    if (rs.some((r) => r.work === 'seen') || mostly(rs, 'bare')) return 'cleared';
    if (mostly(rs, 'overgrown')) return 'planted';
    if (rs.every((r) => r.ground === 'cannot-tell')) return 'unusable';
    return 'other';
  };
  const usable = [...byDay.keys()]
    .sort()
    .map((day) => ({ day, state: state(byDay.get(day) as AerialReading[]) }))
    .filter((p) => p.state !== 'unusable');
  for (let i = 1; i < usable.length; i++) {
    const [before, after] = [usable[i - 1], usable[i]];
    if (
      before.state === 'planted' &&
      after.state === 'cleared' &&
      Number(after.day.slice(0, 4)) >= FIRST_BRACKET_YEAR
    )
      return { bracket: { from: before.day, to: after.day }, reason: null };
  }
  return { bracket: null, reason: NO_BRACKET };
}

export interface PointClearing {
  /** 1 for the first control point. */
  point: number;
  lastBefore: PassJudged | null;
  firstAfter: PassJudged | null;
  /** The point's ratio at each of the two passes. */
  ratios: [number | null, number | null];
  /** Kept passes in the bracket with no baseline (no earlier pass in their months), skipped. */
  skipped: string[];
  reason: string | null;
}

export interface SatelliteClearing {
  /** The earliest last-before and the latest first-after over the points; null when any point
   * gives none. */
  clearing: { lastBefore: PassJudged; firstAfter: PassJudged } | null;
  points: PointClearing[];
  reason: string | null;
}

const monthOf = (day: string): number => Number(day.slice(5, 7));
const monthGap = (a: number, b: number): number => Math.min(Math.abs(a - b), 12 - Math.abs(a - b));

/** The clearing inside `bracket`, judged at each control point alone (R34). */
export function satelliteClearing(
  judged: PassJudged[],
  bracket: Bracket | null,
  rules = CLEARING_RULES
): SatelliteClearing {
  if (bracket === null)
    return { clearing: null, points: [], reason: 'no bracket from the aerial readings' };
  const kept = judged
    .filter((p) => p.kept)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const count = Math.max(0, ...kept.map((p) => p.controlPoints.length));
  if (count === 0)
    return { clearing: null, points: [], reason: 'sentinel.csv has no control point columns' };
  const inBracket = (p: PassJudged): boolean => p.day >= bracket.from && p.day <= bracket.to;
  const points: PointClearing[] = [];
  for (let k = 0; k < count; k++) {
    const ratio = (p: PassJudged): number | null => {
      const c = p.controlPoints[k];
      return c !== null && c !== undefined && c > 0 ? p.siteGreenness / c : null;
    };
    // Only passes before the bracket's start, of earlier years (R37): the fall itself never
    // enters a baseline.
    const baseline = (p: PassJudged): number | null => {
      const year = p.day.slice(0, 4);
      const same = kept
        .filter(
          (q) =>
            q.day < bracket.from &&
            q.day.slice(0, 4) < year &&
            monthGap(monthOf(q.day), monthOf(p.day)) <= rules.monthSpread
        )
        .map(ratio)
        .filter((r): r is number => r !== null);
      return same.length > 0 ? median(same) : null;
    };
    const fallen = (p: PassJudged): boolean => {
      const r = ratio(p);
      const b = baseline(p);
      return r !== null && b !== null && r <= (1 - rules.fallShare) * b;
    };
    const judgeable = (p: PassJudged): boolean => ratio(p) !== null && baseline(p) !== null;
    // A hold with no judgeable kept pass in its days fails: nothing shows the fall lasted.
    const held = (p: PassJudged): boolean => {
      const at = dayNumber(p.day);
      const next = kept.filter(
        (q) => dayNumber(q.day) > at && dayNumber(q.day) - at <= rules.holdDays && judgeable(q)
      );
      return next.length > 0 && next.every(fallen);
    };
    const skipped = kept.filter((p) => inBracket(p) && !judgeable(p)).map((p) => p.day);
    const firstAfter = kept.find((p) => inBracket(p) && fallen(p) && held(p)) ?? null;
    const share = `${Math.round(rules.fallShare * 100)}%`;
    if (firstAfter === null) {
      points.push({
        point: k + 1,
        lastBefore: null,
        firstAfter: null,
        ratios: [null, null],
        skipped,
        reason: `no kept pass in the bracket ${share} below its months, held ${rules.holdDays} days`
      });
      continue;
    }
    const lastBefore =
      kept
        .filter((p) => inBracket(p) && p.day < firstAfter.day)
        .reverse()
        .find((p) => {
          const r = ratio(p);
          const b = baseline(p);
          return r !== null && b !== null && r > (1 - rules.fallShare) * b;
        }) ?? null;
    points.push({
      point: k + 1,
      lastBefore,
      firstAfter,
      ratios: [lastBefore ? ratio(lastBefore) : null, ratio(firstAfter)],
      skipped,
      reason: lastBefore
        ? null
        : `no kept pass in the bracket before ${firstAfter.day} less than ${share} below its months`
    });
  }
  const failed = points.find((p) => p.reason !== null);
  if (failed) return { clearing: null, points, reason: `point ${failed.point}: ${failed.reason}` };
  const lastBefore = points
    .map((p) => p.lastBefore as PassJudged)
    .reduce((a, b) => (b.day < a.day ? b : a));
  const firstAfter = points
    .map((p) => p.firstAfter as PassJudged)
    .reduce((a, b) => (b.day > a.day ? b : a));
  return { clearing: { lastBefore, firstAfter }, points, reason: null };
}

/** The passes to read: the clearing's two ends, or none. */
export function proposedPasses(c: SatelliteClearing): PassJudged[] {
  return c.clearing ? [c.clearing.lastBefore, c.clearing.firstAfter] : [];
}

const HEADER = /^day,image,link,site_greenness,control_greenness((?:,control_\d+)*),cloud_share$/;
const HEADER_TEXT = 'day,image,link,site_greenness,control_greenness,control_<n>...,cloud_share';

/** fetch.py's `sentinel.csv`; CannotRun on another header or a row that does not read. */
export function readPasses(csvPath: string): Pass[] {
  let text: string;
  try {
    text = readFileSync(csvPath, 'utf8');
  } catch (e) {
    throw new CannotRun(`${csvPath}: cannot read (${(e as Error).message})`);
  }
  const [header, ...rows] = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const match = header === undefined ? null : HEADER.exec(header);
  const names = match ? match[1].split(',').filter((n) => n !== '') : [];
  if (!match || names.some((n, i) => n !== `control_${i + 1}`))
    throw new CannotRun(`${csvPath}: header is not ${HEADER_TEXT}`);
  return rows.map((row, i) => {
    const cells = row.split(',');
    const [day, image, link, site, control] = cells;
    const points = cells.slice(5, 5 + names.length).map(Number);
    const pass: Pass = {
      day,
      image,
      link,
      siteGreenness: Number(site),
      controlGreenness: Number(control),
      controlPoints: points.map((n) => (Number.isNaN(n) ? null : n)),
      cloudShare: Number(cells[5 + names.length])
    };
    const numbers = [pass.siteGreenness, pass.controlGreenness, pass.cloudShare];
    if (
      cells.length !== 6 + names.length ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !image ||
      !link ||
      numbers.some((n) => !Number.isFinite(n))
    )
      throw new CannotRun(`${csvPath}: row ${i + 2} does not read: ${row}`);
    return pass;
  });
}

const fixed = (n: number, digits: number, width: number): string => n.toFixed(digits).padEnd(width);

/** A role's own sentinel.csv for a site (R30). */
export const sentinelPath = (cacheDir: string, site: string, role: string): string =>
  join(cacheDir, site, role, 'sentinel.csv');

/**
 * `imagery greenness <site> --role <role>`: every pass of the role's own sentinel.csv, judged,
 * then the passes proposed. 0 printed, 2 no file or one that does not read.
 */
export function greennessCommand(o: {
  cacheDir: string;
  site: string;
  role: string;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  let passes: Pass[];
  try {
    passes = readPasses(sentinelPath(o.cacheDir, o.site, o.role));
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(`${e.message}\n  run reference/imagery/fetch.py with --sentinel --role ${o.role} first`);
    return 2;
  }
  const judged = judgePasses(passes);
  o.out('day         ratio  site   control  cloud  judged           image');
  for (const p of judged)
    o.out(
      [
        p.day.padEnd(12),
        (p.ratio === null ? '-' : p.ratio.toFixed(2)).padEnd(7),
        fixed(p.siteGreenness, 3, 7),
        fixed(p.controlGreenness, 3, 9),
        fixed(p.cloudShare, 3, 7),
        (p.why ?? 'kept').padEnd(17),
        p.image
      ].join('')
    );
  o.out(`${judged.length} passes, ${judged.filter((p) => p.kept).length} kept`);
  const readingsPath = join(o.cacheDir, o.site, o.role, 'readings.json');
  let bracket: Bracket | null = null;
  let why: string;
  try {
    const file = JSON.parse(readFileSync(readingsPath, 'utf8')) as { readings?: AerialReading[] };
    const sitePath = join(o.cacheDir, 'sites', `${o.site}.json`);
    let count = 0;
    try {
      count =
        (JSON.parse(readFileSync(sitePath, 'utf8')) as { buildings?: unknown[] }).buildings
          ?.length ?? 0;
    } catch {
      count = 0;
    }
    const r = aerialBracket(Array.isArray(file.readings) ? file.readings : [], count);
    bracket = r.bracket;
    why = r.reason ?? '';
  } catch {
    why = `no ${o.role}/readings.json`;
  }
  if (bracket === null) {
    o.out(`bracket: none: ${why}`);
    o.out('clearing: none proposed');
    return 0;
  }
  o.out(`bracket: ${bracket.from} to ${bracket.to}`);
  const c = satelliteClearing(judged, bracket);
  const at = (p: PassJudged | null, r: number | null): string =>
    p ? `${p.day} (${r === null ? '-' : r.toFixed(2)})` : 'none';
  for (const p of c.points) {
    if (p.skipped.length > 0)
      o.out(
        `point ${p.point}: ${p.skipped.length} passes in the bracket skipped, no baseline` +
          ` (${p.skipped[0]} first)`
      );
    o.out(
      p.reason === null
        ? `point ${p.point}: last before ${at(p.lastBefore, p.ratios[0])},` +
            ` first after ${at(p.firstAfter, p.ratios[1])}`
        : `point ${p.point}: none: ${p.reason}`
    );
  }
  o.out(
    c.clearing
      ? `clearing: last before ${c.clearing.lastBefore.day}, first after ${c.clearing.firstAfter.day}`
      : `clearing: none: ${c.reason}`
  );
  return 0;
}
