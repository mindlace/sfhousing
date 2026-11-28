import { dayFromUtc } from '$lib/fzp/time';
import { monthFirstDay } from '$lib/sim/world/months';
import { todayHolds, type CostParts, type Outlook, type OutlookSet } from '$lib/sim/choice/types';
import type { Day } from '$lib/timelapse/time';
import type { Calibration, MarketModel, Provenance } from '$lib/timelapse/types';

export const ASOF_2026: Day = dayFromUtc(2026, 11, 27);

function prov(tier: Provenance['tier'], label: string, sources: number): Provenance {
  return {
    tier,
    label,
    sources: Array.from({ length: sources }, (_, i) => ({
      label: `Source ${i + 1}`,
      url: `https://example.org/${i + 1}`
    })),
    method: 'Test fixture.'
  };
}

const CONTROLLER = prov(2, 'Controller forecast', 1);
const ASSUMED = prov(4, "owner's assumption", 0);

/** The test set: default `controller-low`; each day is `monthFirstDay(asOf, m)`. */
export function fixtureOutlooks(asOf: Day): OutlookSet {
  const controllerLow: Outlook = {
    id: 'controller-low',
    label: 'Controller, low growth',
    line: 'Home values grow slowly.',
    changes: [
      {
        what: 'value',
        from: monthFirstDay(asOf, 25),
        to: 1.07,
        size: CONTROLLER,
        date: CONTROLLER
      },
      { what: 'value', from: monthFirstDay(asOf, 73), to: 1.15, size: CONTROLLER, date: CONTROLLER }
    ]
  };
  const tariffsEnd: Outlook = {
    id: 'tariffs-end',
    label: 'Tariffs end',
    line: 'Materials cost less once tariffs end.',
    changes: [
      {
        what: 'materials',
        from: monthFirstDay(asOf, 15),
        to: 0.94,
        size: prov(3, 'Industry tariff study', 1),
        date: prov(4, "owner's assumption: January 2028", 0)
      }
    ]
  };
  const controllerHigh: Outlook = {
    id: 'controller-high',
    label: 'Controller, high growth',
    line: 'Home values grow fast and the slowdown ends.',
    changes: [
      { what: 'value', from: monthFirstDay(asOf, 25), to: 1.5, size: CONTROLLER, date: CONTROLLER },
      { what: 'residual', from: monthFirstDay(asOf, 61), to: 0, size: ASSUMED, date: ASSUMED }
    ]
  };
  return {
    default: 'controller-low',
    outlooks: [todayHolds(asOf), controllerLow, tariffsEnd, controllerHigh]
  };
}

const PARTS: CostParts = {
  parts: [
    { id: 'materials', label: 'Materials', provenance: prov(2, 'Materials', 1) },
    { id: 'labour', label: 'Labour', provenance: prov(2, 'Labour', 1) },
    { id: 'city-fees', label: 'City fees', provenance: prov(2, 'City fees', 1) },
    { id: 'soft-costs', label: 'Soft costs', provenance: prov(2, 'Soft costs', 1) }
  ],
  shares: {
    A: [0.3, 0.3, 0.2, 0.2],
    B: [0.3, 0.3, 0.2, 0.2],
    C: [0.3, 0.3, 0.2, 0.2],
    D: [0.3, 0.3, 0.2, 0.2],
    E: [0.3, 0.3, 0.2, 0.2]
  }
};

/** `base` with the test parts, the persistence and the outlook set (`outlooks: null` removes it). */
export function outlookCalibration(
  base: Calibration,
  opts: { persistence?: number; outlooks?: OutlookSet | null } = {}
): Calibration {
  const cal: Calibration = { ...base };
  if (base.choice) cal.choice = { ...base.choice, parts: PARTS };
  const market = (base.market ?? {}) as MarketModel;
  cal.market = {
    ...market,
    persistence: {
      yearly: opts.persistence ?? 0.7,
      standardError: 0,
      years: 0,
      provenance: prov(4, 'test persistence', 0)
    }
  };
  if (opts.outlooks === null) delete cal.outlooks;
  else cal.outlooks = opts.outlooks ?? fixtureOutlooks(base.asOf);
  return cal;
}
