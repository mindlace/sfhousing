// The market baseline's one rule for which level the engine runs and the steps it is given
// (spec 4.9, F3). Pure; the engine reads the steps from `SimInput.market`.
import type { Day } from '$lib/timelapse/time';
import { monthFirstDay } from '../months';
import type { Calibration, MarketModel, MarketStep } from '$lib/timelapse/types';

const FADE_FLOOR = 0.1;
const FADE_MAX_YEARS = 40;
const FADE_MAX_STEPS = 10;

/** Today's market as the run's steps: one step at `asOf`, or none without a model. */
export function marketSteps(
  m: MarketModel | undefined,
  asOf: Day,
  level: 'all' | 'private'
): MarketStep[] {
  return m ? [{ from: asOf, logOdds: m.today[level] }] : [];
}

/**
 * S1: the residual path the run's market steps follow: today's level on the dataset date, then the
 * fitted fade by `persistence.yearly` (p): the level times p each year, in at most ten steps on
 * model month starts, reaching 0 once p^years falls under a tenth (capped at 40 years). Persistence
 * outside [0, 1] clamps; not finite reads as 1 (held). Powers are repeated multiplication.
 */
export function residualPath(m: MarketModel, asOf: Day, level: 'all' | 'private'): MarketStep[] {
  const today = m.today[level];
  const first: MarketStep = { from: asOf, logOdds: today };
  const raw = m.persistence.yearly;
  const p = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 1;
  if (p === 1 || today === 0) return [first];
  let years = 1;
  let power = p;
  while (power >= FADE_FLOOR && years < FADE_MAX_YEARS) {
    power *= p;
    years += 1;
  }
  const count = Math.min(years, FADE_MAX_STEPS);
  const steps = [first];
  for (let j = 1; j <= count; j++) {
    const month = 1 + Math.round((12 * years * j) / count);
    let held = today;
    for (let y = Math.floor((month - 1) / 12); y > 0; y--) held *= p;
    steps.push({ from: monthFirstDay(asOf, month), logOdds: j === count ? 0 : held });
  }
  return steps;
}

/**
 * F3: the one rule for the level the engine runs: 'private' exactly when `buildSimInput` also sets
 * `finance` from the calibration's baseline funding (F12), else 'all'.
 */
export function marketLevel(calibration: Calibration): 'all' | 'private' {
  return calibration.market !== undefined && calibration.baselineFunding !== undefined
    ? 'private'
    : 'all';
}

export const NO_MARKET_WARNING =
  'calibration.json: no market model; the run uses the 2007-2025 average market';

export const FUNDING_WITHOUT_MARKET_WARNING =
  'calibration.json: baselineFunding without a market model; the run has no funding';
