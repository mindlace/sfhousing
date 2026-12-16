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
  controlGreenness: number;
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
 * R26 amended's numbers: the clearing and the regrowth are computed from the kept passes, and
 * the reader confirms them on the sheet and the aerial photos.
 */
export const SATELLITE_CHANGE_RULES = {
  /** Days before a pass whose kept ratios give the level before it (median). */
  beforeDays: 60,
  /** Last before: the last kept pass within this share of that level. */
  holdShare: 0.1,
  /** First after: a kept pass at least this share below the level... */
  fallShare: 0.2,
  /** ...with this many kept passes after it also below the level. */
  followers: 2,
  /** Regrowth: kept passes no more than this share below the same month's ratio before... */
  regrowthShare: 0.1,
  /** ...this many in a row. */
  regrowthRun: 2,
  /** Most days from the last before to the first after. */
  maxGapDays: 15
};

export interface SatelliteChanges {
  clearing: { lastBefore: PassJudged | null; firstAfter: PassJudged } | null;
  /**
   * Regrowth after the clearing: for each calendar year, its first run of `regrowthRun` kept
   * passes in a row that qualify and its last, both within the year.
   */
  regrowth: PassJudged[];
}

/** The first clearing among the kept passes, and the regrowth after it. */
export function satelliteChanges(
  judged: PassJudged[],
  rules = SATELLITE_CHANGE_RULES
): SatelliteChanges {
  const kept = judged
    .filter((p) => p.kept && p.ratio !== null)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const ratio = (p: PassJudged): number => p.ratio as number;
  let clearing: SatelliteChanges['clearing'] = null;
  let from = kept.length;
  for (let i = 0; i < kept.length && clearing === null; i++) {
    const p = kept[i];
    const at = dayNumber(p.day);
    const before = kept.filter(
      (q) => dayNumber(q.day) < at && at - dayNumber(q.day) <= rules.beforeDays
    );
    if (before.length === 0) continue;
    const level = median(before.map(ratio));
    if (ratio(p) > (1 - rules.fallShare) * level) continue;
    const next = kept.slice(i + 1, i + 1 + rules.followers);
    if (next.length < rules.followers || next.some((q) => ratio(q) >= level)) continue;
    const lastBefore =
      kept
        .slice(0, i)
        .reverse()
        .find((q) => Math.abs(ratio(q) - level) <= rules.holdShare * level) ?? null;
    if (lastBefore === null || at - dayNumber(lastBefore.day) > rules.maxGapDays) continue;
    clearing = { lastBefore, firstAfter: p };
    from = i + 1;
  }
  const regrowth: PassJudged[] = [];
  if (clearing) {
    const cut = (clearing.lastBefore ?? clearing.firstAfter).day;
    const earlier = kept.filter((q) => q.day <= cut && q !== clearing?.firstAfter);
    const monthLevel = (p: PassJudged): number | null => {
      const same = earlier.filter((q) => q.day.slice(5, 7) === p.day.slice(5, 7));
      return same.length > 0 ? median(same.map(ratio)) : null;
    };
    const after = kept.slice(from);
    const grown = after.map((p) => {
      const level = monthLevel(p);
      return level !== null && ratio(p) >= (1 - rules.regrowthShare) * level;
    });
    const byYear = new Map<string, PassJudged[][]>();
    for (let i = rules.regrowthRun - 1; i < after.length; i++) {
      const run = after.slice(i + 1 - rules.regrowthRun, i + 1);
      const year = run[0].day.slice(0, 4);
      if (!grown.slice(i + 1 - rules.regrowthRun, i + 1).every(Boolean)) continue;
      if (run.some((p) => p.day.slice(0, 4) !== year)) continue;
      byYear.set(year, [...(byYear.get(year) ?? []), run]);
    }
    for (const runs of byYear.values()) {
      const first = runs[0];
      const last = runs[runs.length - 1];
      regrowth.push(...first, ...last.filter((p) => !first.includes(p)));
    }
  }
  return { clearing, regrowth };
}

/** The passes to read: the clearing's two ends, then the regrowth, in day order. */
export function proposedPasses(changes: SatelliteChanges): PassJudged[] {
  const ends = changes.clearing
    ? [changes.clearing.lastBefore, changes.clearing.firstAfter].filter(
        (p): p is PassJudged => p !== null
      )
    : [];
  return [...ends, ...changes.regrowth];
}

const HEADER = 'day,image,link,site_greenness,control_greenness,cloud_share';

/** fetch.py's `sentinel.csv`; CannotRun on another header or a row that does not read. */
export function readPasses(csvPath: string): Pass[] {
  let text: string;
  try {
    text = readFileSync(csvPath, 'utf8');
  } catch (e) {
    throw new CannotRun(`${csvPath}: cannot read (${(e as Error).message})`);
  }
  const [header, ...rows] = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (header !== HEADER) throw new CannotRun(`${csvPath}: header is not ${HEADER}`);
  return rows.map((row, i) => {
    const [day, image, link, site, control, cloud] = row.split(',');
    const pass: Pass = {
      day,
      image,
      link,
      siteGreenness: Number(site),
      controlGreenness: Number(control),
      cloudShare: Number(cloud)
    };
    const numbers = [pass.siteGreenness, pass.controlGreenness, pass.cloudShare];
    if (
      row.split(',').length !== 6 ||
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
  const changes = satelliteChanges(judged);
  const shown = (p: PassJudged): string => `${p.day} (${(p.ratio as number).toFixed(2)})`;
  const { clearing } = changes;
  o.out(
    clearing
      ? `clearing: last before ${clearing.lastBefore ? shown(clearing.lastBefore) : 'none'},` +
          ` first after ${shown(clearing.firstAfter)}`
      : 'clearing: none proposed'
  );
  o.out(
    changes.regrowth.length > 0
      ? `regrowth: ${changes.regrowth.map(shown).join(', ')}`
      : 'regrowth: none proposed'
  );
  return 0;
}
