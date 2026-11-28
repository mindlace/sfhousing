import { describe, expect, it } from 'vitest';
import { todayHolds, type Outlook } from '$lib/sim/choice/types';
import { parseCalibration } from '$lib/timelapse/model';
import { parseProjectsFile } from '$lib/timelapse/projects';
import type { Calibration } from '$lib/timelapse/types';
import miniCalibrationJson from '../fixtures/mini-calibration.json';
import { miniFunding, miniMarket } from '../fixtures/mini-market';
import { miniOptions } from '../fixtures/mini-options';
import { miniCity } from '../fixtures/mini-parcels';
import { miniProjectsJson } from '../fixtures/mini-projects';
import { miniFzpInput } from '../test/mini';
import { monthFirstDay } from '../months';
import { buildSimInput } from './build';
import { marketSteps, residualPath } from './market';
import { applyOutlook, resolveOutlook } from './outlook';
import type { SimInput } from './types';

function withOutlooks(base: SimInput, extra: Outlook[] = []): SimInput {
  return {
    ...base,
    calibration: {
      ...base.calibration,
      outlooks: { default: 'today-holds', outlooks: [todayHolds(base.asOf), ...extra] }
    }
  };
}

describe('todayHolds', () => {
  it('is one residual change to 1 on model month 1, tier 4 owner’s assumption', () => {
    const o = todayHolds(100);
    expect(o.id).toBe('today-holds');
    expect(o.changes).toHaveLength(1);
    expect(o.changes[0]).toMatchObject({ what: 'residual', from: 101, to: 1 });
    expect(o.changes[0].from).toBe(monthFirstDay(100, 1));
    expect(o.changes[0].size.tier).toBe(4);
    expect(o.changes[0].size.label).toContain("owner's assumption");
    expect(o.changes[0].date).toEqual(o.changes[0].size);
  });
});

describe('applyOutlook', () => {
  const base = withOutlooks(miniFzpInput());

  it('returns the same object for an absent setting, today-holds and an empty custom one', () => {
    expect(applyOutlook(base, undefined)).toBe(base);
    expect(applyOutlook(base, { kind: 'named', outlook: 'today-holds' })).toBe(base);
    expect(applyOutlook(base, { kind: 'custom', changes: [] })).toBe(base);
  });

  it('returns the same object on a calibration with no outlook set', () => {
    const bare = miniFzpInput();
    expect(bare.calibration.outlooks).toBeUndefined();
    expect(applyOutlook(bare, undefined)).toBe(bare);
  });

  it('throws not implemented for a setting that changes something', () => {
    expect(() =>
      applyOutlook(base, {
        kind: 'custom',
        changes: [{ what: 'soft-costs', from: base.asOf + 1, to: 1.1 }]
      })
    ).toThrow('not implemented: applyOutlook');
  });

  it('throws for an unknown named outlook', () => {
    expect(() => applyOutlook(base, { kind: 'named', outlook: 'nope' })).toThrow(
      'unknown outlook: nope'
    );
  });

  it('throws not implemented for today-holds while persistence is not 1', () => {
    const faded: SimInput = {
      ...base,
      calibration: {
        ...base.calibration,
        market: { ...miniMarket(), persistence: { ...miniMarket().persistence, yearly: 0.5 } }
      }
    };
    expect(() => applyOutlook(faded, undefined)).toThrow('not implemented: applyOutlook');
  });
});

describe('resolveOutlook', () => {
  const base = withOutlooks(miniFzpInput());
  const parts = base.calibration.choice!.parts.parts;
  const ones = parts.map(() => 1);
  const month1 = monthFirstDay(base.asOf, 1);

  it('no change resolves to the dataset date alone, residual on the fitted fade', () => {
    const none = { days: [base.asOf], cost: [ones], value: [1], residual: [null] };
    expect(resolveOutlook(miniFzpInput().calibration, base.asOf, undefined)).toEqual({
      id: 'today-holds',
      ...none
    });
    expect(resolveOutlook(base.calibration, base.asOf, { kind: 'custom', changes: [] })).toEqual({
      id: 'custom',
      ...none
    });
  });

  it('today-holds resolves to the dataset date, then 1 times the residual from month 1', () => {
    const held = {
      days: [base.asOf, month1],
      cost: [ones, ones],
      value: [1, 1],
      residual: [null, 1]
    };
    expect(resolveOutlook(base.calibration, base.asOf, undefined)).toEqual({
      id: 'today-holds',
      ...held
    });
    expect(
      resolveOutlook(base.calibration, base.asOf, { kind: 'named', outlook: 'today-holds' })
    ).toEqual({ id: 'today-holds', ...held });
  });

  it('each day holds the latest change of each what at or before it', () => {
    const d2 = monthFirstDay(base.asOf, 13);
    expect(
      resolveOutlook(base.calibration, base.asOf, {
        kind: 'custom',
        changes: [
          { what: 'soft-costs', from: month1, to: 1.1 },
          { what: 'value', from: d2, to: 0.9 },
          { what: 'soft-costs', from: d2, to: 1.2 }
        ]
      })
    ).toEqual({
      id: 'custom',
      days: [base.asOf, month1, d2],
      cost: [ones, parts.map(() => 1.1), parts.map(() => 1.2)],
      value: [1, 1, 0.9],
      residual: [null, null, null]
    });
  });

  it('throws for an unknown named outlook', () => {
    expect(() =>
      resolveOutlook(base.calibration, base.asOf, { kind: 'named', outlook: 'nope' })
    ).toThrow('unknown outlook: nope');
  });
});

describe('residualPath', () => {
  it("is today's one step on the dataset date", () => {
    const m = miniMarket();
    expect(residualPath(m, 100, 'private')).toEqual([{ from: 100, logOdds: m.today.private }]);
    expect(residualPath(m, 100, 'all')).toEqual([{ from: 100, logOdds: m.today.all }]);
  });

  it('feeds buildSimInput the same steps as before', () => {
    const city = miniCity();
    const projects = parseProjectsFile(miniProjectsJson(), { onInvalid() {} });
    const m = miniMarket();
    const calibration: Calibration = {
      ...parseCalibration(structuredClone(miniCalibrationJson) as unknown),
      market: m,
      baselineFunding: miniFunding()
    };
    const files = { parcels: city.parcels, projects, calibration, options: miniOptions(city) };
    expect(buildSimInput(files).market).toEqual(marketSteps(m, projects.asOf, 'private'));
  });
});
