// The reward cards a win opens: one per newly offered policy, each with an icon, one figure read
// from the same sources the policy runs on, and a line from the catalogue (pure).
import { FIRST_DAY, LAST_DAY } from '$lib/sim/levers/finance';
import { inflowArrivals } from '$lib/sim/world/rules/funding';
import { fundingPresets } from '$lib/sim-page/funding-presets';
import {
  FEDERAL_SUPPORT_TERM_YEARS,
  GENERAL_FUND_TERM_YEARS,
  POOL_KIND_DEFAULTS,
  PUBLIC_BANK_HOUSING,
  REGIONAL_BOND_PRODUCTION,
  REVOLVING_FUND_SIZE
} from '$lib/sim-page/funding-sources';
import { resolvePreset } from '$lib/sim-page/timing';
import { BENCHMARK_PERMIT_DAYS, SB423_DEADLINE_DAYS } from '$lib/sim-page/timing-sources';
import type { Calibration } from '$lib/timelapse/types';
import type { PolicyKind } from '$lib/timeline/policy4';
import { KIND_LABEL } from '$lib/timeline/rows';
import { roundEntries, type PolicyKey, type RewardIcon, type RoundEntry } from './catalogue/rounds';
import type { GameState } from './state';

export interface CardFigure {
  /** Stories, days, years, a percent (0..100, never a 0..1 share), or dollars. */
  amount: number;
  /** Percent is written '0%'. */
  unit: 'stories' | 'days' | 'years' | 'percent' | 'dollars';
  /** A '+' before it. */
  added: boolean;
  /** ' a year' after it. */
  perYear: boolean;
}

export interface RewardCard {
  key: PolicyKey | 'every-policy';
  /** Null: the "Every policy" card. */
  kind: PolicyKind | null;
  kindName: string | null;
  title: string;
  icon: RewardIcon;
  /** Null: its source is missing in this calibration. */
  figure: CardFigure | null;
  line: string;
}

const count = (amount: number, unit: 'stories' | 'days' | 'years'): CardFigure => ({
  amount,
  unit,
  added: false,
  perYear: false
});

const dollars = (amount: number, added = false, perYear = false): CardFigure => ({
  amount,
  unit: 'dollars',
  added,
  perYear
});

/** A 0..1 share as the percent a figure shows. */
export const percentOf = (share: number): number => share * 100;

/** The entry's figure, or null when the source it reads is missing in this calibration. */
export function figureOf(entry: RoundEntry, cal: Calibration): CardFigure | null {
  const rule = entry.figure;
  if (rule === null) return null;
  switch (rule.tag) {
    case 'first-band-stories':
      return entry.kind === 'zoning' && entry.bands.length > 0
        ? count(entry.bands[0].stories, 'stories')
        : null;
    case 'sb423-small-days':
      return count(SB423_DEADLINE_DAYS.value.small, 'days');
    case 'benchmark-review-days':
      return count(BENCHMARK_PERMIT_DAYS.sanDiego.value, 'days');
    case 'discretionary-share': {
      const share = resolvePreset('noDiscretionary', cal).presetRouteShares?.discretionary;
      return share === undefined
        ? null
        : { amount: percentOf(share), unit: 'percent', added: false, perYear: false };
    }
    case 'bond-term-years': {
      const years = POOL_KIND_DEFAULTS.goBond.debt?.value?.termYears;
      return years === undefined ? null : count(years, 'years');
    }
    case 'general-revenue-term-years':
      return count(GENERAL_FUND_TERM_YEARS.value, 'years');
    case 'federal-support-term-years':
      return count(FEDERAL_SUPPORT_TERM_YEARS.value, 'years');
    case 'revolving-fund-size':
      return dollars(REVOLVING_FUND_SIZE.value);
    case 'regional-bond-production':
      return dollars(REGIONAL_BOND_PRODUCTION.value);
    case 'public-bank-five-years':
      return dollars(PUBLIC_BANK_HOUSING.value.reduce((sum, year) => sum + year, 0));
    case 'state-bond-total': {
      // The second bond's money to the City: every run the preset copies from the dataset's
      // STATE_BOND_STREAM, summed.
      const preset = fundingPresets(cal).find((p) => p.id === 'state-bond-next');
      if (preset === undefined || !preset.available) return null;
      const total = preset.pools
        .flatMap((pool) => pool.inflows)
        .reduce(
          (sum, f) =>
            sum +
            inflowArrivals(f, FIRST_DAY, LAST_DAY).length *
              (f.kind === 'once' ? f.dollars : f.dollarsPerYear),
          0
        );
      return dollars(total);
    }
  }
}

const SINGULAR = { stories: 'story', days: 'day', years: 'year' } as const;

/**
 * The figure as the card writes it. `shown` stands in for the amount while it counts up. Dollars
 * are millions at two significant figures, billions at one decimal from a billion up; counts take their unit, singular at one.
 */
export function figureText(figure: CardFigure, shown?: number): string {
  const n = shown ?? figure.amount;
  const lead = figure.added ? '+' : '';
  const tail = figure.perYear ? ' a year' : '';
  switch (figure.unit) {
    case 'dollars': {
      const rounded = Number(n.toPrecision(2));
      return rounded >= 1e9
        ? `${lead}$${Math.round(n / 1e8) / 10} billion${tail}`
        : `${lead}$${rounded / 1e6} million${tail}`;
    }
    case 'percent':
      return `${lead}${n}%${tail}`;
    default:
      return `${lead}${n} ${n === 1 ? SINGULAR[figure.unit] : figure.unit}${tail}`;
  }
}

const EVERY_POLICY: RewardCard = {
  key: 'every-policy',
  kind: null,
  kindName: null,
  title: 'Every policy',
  icon: 'every-policy',
  figure: null,
  line: 'Every lever is yours to add and edit.'
};

/**
 * After takeWin: the new round's entries as cards, the one "Every policy" card when this win
 * finished the game, none when it was finished before.
 */
export function rewardCards(before: GameState, after: GameState, cal: Calibration): RewardCard[] {
  if (before.finished) return [];
  if (after.finished) return [{ ...EVERY_POLICY }];
  return roundEntries(after.round).map((entry) => ({
    key: entry.key,
    kind: entry.kind,
    kindName: KIND_LABEL[entry.kind],
    title: entry.label,
    icon: entry.icon,
    figure: figureOf(entry, cal),
    line: entry.cardLine
  }));
}
