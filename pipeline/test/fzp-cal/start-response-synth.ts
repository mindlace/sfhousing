// A synthetic panel for the start model's response to prices (start-response plan, Task 3): lots
// with their own options, one panel row per lot and roll year, per-year cost multiples from a
// seeded generator, and a seeded sparse set of starts. The hazard's response to value over cost
// is not drawn here: a test that needs one draws its own timeline from the returned pieces
// (the panel through `withChoiceFeatures` and `yearPricesContext` at the lagged prices).
import { mulberry32 } from '../../../src/lib/generator/seed';
import type { OptionTable } from '../../../src/lib/data/option-table';
import {
  choiceModel,
  heightTime as shippedHeightTime,
  opt,
  shippedPrices,
  table
} from '../../../src/lib/sim/choice/test/model';
import type {
  ChoiceModel,
  HeightTimeModel,
  Option,
  PriceStep
} from '../../../src/lib/sim/choice/types';
import { eraPrices } from '../../lib/fzp-cal/era-market';
import {
  PANEL_FEATURES,
  PANEL_MONTHS,
  type InitiationEvents,
  type PanelSource,
  type PanelYearRow
} from '../../lib/fzp-cal/panel';
import type { FeatureId } from '../../../src/lib/timelapse/types';

/** A lot's options: Type V to 6 stories, Type III 4 to 8 and Type I 8 to 12. */
function lotOptions(k: number): Option[] {
  const out: Option[] = [];
  for (let s = 1; s <= 12; s++) {
    if (s <= 6) out.push(opt('V', 'walkup', s, Math.round(s * k)));
    if (s >= 4 && s <= 8) out.push(opt('III', 'midrise', s, Math.round(s * k * 1.2)));
    if (s >= 8) out.push(opt('I', 'midrise', s, Math.round(s * k * 1.4)));
  }
  return out;
}

const FIRST_PANEL_YEAR = 2007;
const MONTHLY_START_CHANCE = 0.004;

export function synthStartPanel(o: {
  lots: number;
  years: [number, number];
  lagYears: 0 | 1 | 2;
  seed: number;
}): {
  panel: PanelSource;
  panelOptions: OptionTable;
  choice: ChoiceModel;
  heightTime: HeightTimeModel;
  events: InitiationEvents;
  pricesOfYear(year: number): PriceStep;
} {
  const rng = mulberry32(o.seed);
  const [first, last] = o.years;
  const firstPriced = first - o.lagYears;

  // one cost multiple per year from first - lagYears to last, in 0.6 .. 1.6, value ratio 1
  const multiple = new Map<number, number>();
  for (let y = firstPriced; y <= last; y++) multiple.set(y, 0.6 + rng());
  const base = shippedPrices();
  const pricesOfYear = (year: number): PriceStep => {
    const y = Math.min(last, Math.max(firstPriced, year));
    return eraPrices(base, { value: 1, cost: multiple.get(y)! });
  };

  const rows = Array.from({ length: o.lots }, () => ({
    options: lotOptions(4 + Math.floor(rng() * 12)),
    locationValue: 0.8 + rng()
  }));
  const panelOptions = table(rows);
  const ids = rows.map((_, i) => `L${String(i).padStart(5, '0')}`);
  // every feature NaN: the choice's four come from `withChoiceFeatures`, the rest are set below
  const features = (): Record<FeatureId, number> =>
    Object.fromEntries([...PANEL_FEATURES, 'choiceMargin'].map((f) => [f, NaN])) as Record<
      FeatureId,
      number
    >;
  const yearRows = (): PanelYearRow[] =>
    ids.map((id, lot) => ({
      mapblklot: id,
      hostableBase: true,
      imputed: 0,
      features: {
        ...features(),
        existingUnits: 2,
        lotAreaM2: 300,
        yearBuilt: 1925,
        improvementShare: 0.25,
        rentControlLikely: 0,
        landUseClass: 1
      },
      choice: {
        optionRow: lot,
        baseStories: 12,
        baseCap: null,
        existingUnits: 2,
        existingStories: 1
      }
    }));
  const years: number[] = [];
  for (let y = first; y <= last; y++) years.push(y);
  const panel: PanelSource = { years, read: async () => yearRows() };

  // a seeded sparse set of starts; a lot's months after its start are covered
  const timeline: InitiationEvents['timeline'] = new Map();
  const placed: InitiationEvents['placed'] = new Map();
  ids.forEach((id) => {
    const t = new Int8Array(PANEL_MONTHS);
    let started = false;
    for (let m = 0; m < PANEL_MONTHS; m++) {
      if (m < (first - FIRST_PANEL_YEAR) * 12 || m >= (last + 1 - FIRST_PANEL_YEAR) * 12) continue;
      if (started) t[m] = -1;
      else if (rng() < MONTHLY_START_CHANCE) {
        t[m] = 1;
        started = true;
        placed.set(`${id}|${m}`, { cohort: 'private', homes: 20, stories: 5, type: 'V' });
      }
    }
    timeline.set(id, t);
  });
  const events: InitiationEvents = {
    timeline,
    noPermit: 0,
    noParcel: 0,
    noStart: 0,
    outOfRange: 0,
    eventsCovered: 0,
    placed
  };

  return {
    panel,
    panelOptions,
    choice: choiceModel(0.5),
    heightTime: shippedHeightTime,
    events,
    pricesOfYear
  };
}
