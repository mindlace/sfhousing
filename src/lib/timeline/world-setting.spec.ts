import { describe, expect, it } from 'vitest';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { monthFirstDay } from '$lib/sim/world/months';
import { parseCalibration } from '$lib/timelapse/model';
import { PolicyFormatError } from '$lib/sim-page/policy';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import {
  parseWorldSetting,
  reconcileWorldSetting,
  worldWhats,
  type WorldSetting
} from './world-setting';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const day = (m: number) => monthFirstDay(ASOF_2026, m);
const ch = (what: string, m: number, to = 1.1) => ({ what, from: day(m), to });
const named = (outlook: string): WorldSetting => ({ kind: 'named', outlook });

function pathOf(v: unknown): string {
  try {
    parseWorldSetting(v, 'world');
  } catch (e) {
    if (e instanceof PolicyFormatError) return e.path;
    throw e;
  }
  return 'parsed';
}

describe('parseWorldSetting', () => {
  it('parses a named and a custom setting into new objects', () => {
    const n = named('tariffs-end');
    const p = parseWorldSetting(n, 'world');
    expect(p).toEqual(n);
    expect(p).not.toBe(n);
    expect(
      parseWorldSetting({ kind: 'custom', changes: [ch('materials', 15, 0.94)] }, 'world')
    ).toEqual({ kind: 'custom', changes: [ch('materials', 15, 0.94)] });
  });

  it('names the path of each fault', () => {
    expect(pathOf({ kind: 'named', outlook: 'x', extra: 1 })).toBe('world.extra');
    expect(pathOf({ kind: 'later', outlook: 'x' })).toBe('world.kind');
    expect(pathOf({ kind: 'named', outlook: 'Bad Id' })).toBe('world.outlook');
    expect(pathOf({ kind: 'custom', changes: 'x' })).toBe('world.changes');
    expect(
      pathOf({ kind: 'custom', changes: Array.from({ length: 25 }, () => ch('labour', 5)) })
    ).toBe('world.changes');
    expect(
      pathOf({
        kind: 'custom',
        changes: Array.from({ length: 13 }, (_, i) => ch('materials', i + 2))
      })
    ).toBe('world.changes[12].from');
    expect(pathOf({ kind: 'custom', changes: [ch('labour', 5), ch('labour', 5)] })).toBe(
      'world.changes[1].what'
    );
    expect(pathOf({ kind: 'custom', changes: [ch('labour', 6), ch('labour', 5)] })).toBe(
      'world.changes[1].from'
    );
    expect(pathOf({ kind: 'custom', changes: [ch('materials', 5, 5)] })).toBe(
      'world.changes[0].to'
    );
    expect(pathOf({ kind: 'custom', changes: [ch('residual', 5, 3)] })).toBe('world.changes[0].to');
    expect(pathOf({ kind: 'custom', changes: [ch('residual', 5, 0)] })).toBe('parsed');
    expect(pathOf({ kind: 'custom', changes: [{ what: 'Bad', from: day(5), to: 1 }] })).toBe(
      'world.changes[0].what'
    );
    expect(pathOf({ kind: 'custom', changes: [{ what: 'labour', from: 1.5, to: 1 }] })).toBe(
      'world.changes[0].from'
    );
    expect(
      pathOf({ kind: 'custom', changes: [{ what: 'labour', from: day(5), to: 1, x: 1 }] })
    ).toBe('world.changes[0].x');
  });
});

describe('reconcileWorldSetting', () => {
  it('drops a named id the set lacks, or any when there is no set', () => {
    expect(reconcileWorldSetting(named('gone'), cal, ASOF_2026)).toEqual({
      world: undefined,
      dropped: ['gone']
    });
    const clean = named('tariffs-end');
    expect(reconcileWorldSetting(clean, cal, ASOF_2026).world).toBe(clean);
    expect(reconcileWorldSetting(clean, cal, ASOF_2026).dropped).toEqual([]);
    const bare = outlookCalibration({ ...mini, asOf: ASOF_2026 }, { outlooks: null });
    expect(reconcileWorldSetting(clean, bare, ASOF_2026)).toEqual({
      world: undefined,
      dropped: ['tariffs-end']
    });
  });

  it('leaves no world and nothing dropped for no world', () => {
    expect(reconcileWorldSetting(undefined, cal, ASOF_2026)).toEqual({
      world: undefined,
      dropped: []
    });
  });

  it('drops a custom change whose what the dataset lacks, naming it', () => {
    expect(
      reconcileWorldSetting(
        { kind: 'custom', changes: [ch('lumber', 15), ch('materials', 15, 0.94)] },
        cal,
        ASOF_2026
      )
    ).toEqual({
      world: { kind: 'custom', changes: [ch('materials', 15, 0.94)] },
      dropped: ['lumber Jan 2028']
    });
  });

  it('snaps a day to its month start and drops month 0', () => {
    expect(
      reconcileWorldSetting(
        { kind: 'custom', changes: [{ what: 'materials', from: day(15) + 10, to: 0.94 }] },
        cal,
        ASOF_2026
      ).world
    ).toEqual({ kind: 'custom', changes: [ch('materials', 15, 0.94)] });
    const r = reconcileWorldSetting(
      { kind: 'custom', changes: [{ what: 'materials', from: ASOF_2026, to: 0.9 }] },
      cal,
      ASOF_2026
    );
    expect(r.world).toBeUndefined();
    expect(r.dropped).toHaveLength(1);
  });

  it('keeps the later of two changes of one what on one day', () => {
    const r = reconcileWorldSetting(
      {
        kind: 'custom',
        changes: [
          { what: 'materials', from: day(15), to: 0.9 },
          { what: 'materials', from: day(15) + 5, to: 0.8 }
        ]
      },
      cal,
      ASOF_2026
    );
    expect(r.world).toEqual({ kind: 'custom', changes: [ch('materials', 15, 0.8)] });
    expect(r.dropped).toEqual(['materials Jan 2028']);
  });

  it('returns a clean custom setting as the same object', () => {
    const clean: WorldSetting = { kind: 'custom', changes: [ch('materials', 15, 0.94)] };
    const r = reconcileWorldSetting(clean, cal, ASOF_2026);
    expect(r.world).toBe(clean);
    expect(r.dropped).toEqual([]);
  });
});

describe('worldWhats', () => {
  it('lists the parts, value and residual', () => {
    expect(worldWhats(cal)).toEqual([
      'materials',
      'labour',
      'city-fees',
      'soft-costs',
      'value',
      'residual'
    ]);
  });

  it('has one soft-costs when there are no parts', () => {
    const withoutParts = { ...cal, choice: undefined };
    expect(worldWhats(withoutParts).slice(0, 2)).toEqual(['soft-costs', 'value']);
  });

  it('has no residual without a market model', () => {
    expect(worldWhats({ ...cal, market: undefined })).not.toContain('residual');
  });
});
