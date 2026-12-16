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

/**
 * Every pass in day order, judged in four steps: greenness outside -1 to 1, site or control, is
 * impossible; over `maxCloudShare` is cloud; then a control more than `controlDeparture` from the
 * median control of the other possible, cloud-free passes within `controlWindowDays` is a control
 * outlier (none beside it, none judged); then a ratio over `maxRatio`, or no ratio, is impossible.
 */
export function judgePasses(passes: Pass[], rules = GREENNESS_RULES): PassJudged[] {
  const sorted = [...passes].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const clear = sorted.filter((p) => possible(p) && p.cloudShare <= rules.maxCloudShare);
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
    const at = dayNumber(p.day);
    const beside = clear.filter(
      (q) => q !== p && Math.abs(dayNumber(q.day) - at) <= rules.controlWindowDays
    );
    if (
      beside.length > 0 &&
      Math.abs(p.controlGreenness - median(beside.map((q) => q.controlGreenness))) >
        rules.controlDeparture
    )
      return judged('control-outlier');
    if (ratio === null || ratio > rules.maxRatio) return judged('impossible');
    return judged(null);
  });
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

/**
 * `imagery greenness <site>`: every pass of `<cacheDir>/<site>/sentinel.csv`, judged. 0 printed,
 * 2 no file or one that does not read.
 */
export function greennessCommand(o: {
  cacheDir: string;
  site: string;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  let passes: Pass[];
  try {
    passes = readPasses(join(o.cacheDir, o.site, 'sentinel.csv'));
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(`${e.message}\n  run reference/imagery/fetch.py with --sentinel first`);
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
  return 0;
}
