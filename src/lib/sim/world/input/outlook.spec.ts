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
    ).toThrow('not implemented: resolveOutlook');
  });

  it('throws for an unknown named outlook', () => {
    expect(() => applyOutlook(base, { kind: 'named', outlook: 'nope' })).toThrow();
  });
});

describe('resolveOutlook', () => {
  const base = withOutlooks(miniFzpInput());
  const parts = base.calibration.choice!.parts.parts;

  it('a neutral setting resolves to the dataset date at 1, named by its id', () => {
    const neutral = {
      days: [base.asOf],
      cost: [parts.map(() => 1)],
      value: [1],
      residual: [null]
    };
    expect(resolveOutlook(base.calibration, base.asOf, undefined)).toEqual({
      id: 'today-holds',
      ...neutral
    });
    expect(resolveOutlook(miniFzpInput().calibration, base.asOf, undefined)).toEqual({
      id: 'today-holds',
      ...neutral
    });
    expect(resolveOutlook(base.calibration, base.asOf, { kind: 'custom', changes: [] })).toEqual({
      id: 'custom',
      ...neutral
    });
    expect(
      resolveOutlook(base.calibration, base.asOf, {
        kind: 'custom',
        changes: [{ what: 'value', from: base.asOf + 1, to: 1 }]
      })
    ).toEqual({ id: 'custom', ...neutral });
  });

  it('a residual to 1 changes something while persistence is not 1', () => {
    const cal: Calibration = {
      ...base.calibration,
      market: { ...miniMarket(), persistence: { ...miniMarket().persistence, yearly: 0.5 } }
    };
    expect(() => resolveOutlook(cal, base.asOf, undefined)).toThrow(
      'not implemented: resolveOutlook'
    );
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
