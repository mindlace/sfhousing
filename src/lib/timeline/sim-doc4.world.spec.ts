import { describe, expect, it } from 'vitest';
import { MAX_PLAN_BYTES } from '$lib/plan';
import { canonicalJson } from '$lib/sim-page/policy';
import type { CustomBrush, Stroke } from '$lib/sim-page/policy';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { monthFirstDay } from '$lib/sim/world/months';
import { parseCalibration } from '$lib/timelapse/model';
import { DEFAULT_POLICY4, type Policy, type SimPolicy4 } from './policy4';
import {
  loadSimDoc4,
  openSimDoc4,
  parseSimDoc4,
  serializeSimDoc4,
  simDoc4Problems,
  type OpenDataset,
  type SimDoc4
} from './sim-doc4';
import { outlookCalibration } from './test/outlooks';
import type { WorldSetting } from './world-setting';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const ds: OpenDataset = {
  asOf: FIXTURE_AS_OF,
  calibration: outlookCalibration({
    ...miniCal,
    market: miniMarket(),
    baselineFunding: baselineFixture().baselineFunding
  })
};
const base: SimDoc4 = {
  schema: 4,
  kind: 'sim',
  datasetVersion: 'fixture-0',
  title: 'T',
  policy: DEFAULT_POLICY4
};
const named = (outlook: string): WorldSetting => ({ kind: 'named', outlook });
const withWorld: SimDoc4 = { ...base, world: named('tariffs-end') };

// Captured from the tree before the world key existed: a world-less document's exact bytes.
const GOLDEN_NO_WORLD =
  '{"datasetVersion":"fixture-0","kind":"sim","policy":{"kinds":{"money":[],"permitting":[],"zoning":[]},"schema":4},"schema":4,"title":"T"}';

const stroke = (n: number): Stroke => ({
  path: Array.from({ length: n }, (_, i) => [-122.4 + i * 1e-5, 37.7] as [number, number]),
  radiusM: 50
});
/** A document padded with painted strokes to within 200 bytes of the size limit. */
function nearLimit(): SimDoc4 {
  const make = (n: number): SimDoc4 => {
    const strokes = [
      ...Array.from({ length: Math.floor(n / 1000) }, () => stroke(1000)),
      stroke(2 + (n % 1000))
    ];
    const brush: CustomBrush = { id: 'b', kind: 'paint', strokes, stories: 6 };
    const p: Policy = {
      id: 'p',
      label: 'p',
      preset: null,
      on: true,
      where: { tag: 'painted' },
      spans: [
        {
          from: monthFirstDay(FIXTURE_AS_OF, 1),
          to: null,
          what: { tag: 'brushes', brushes: [brush] }
        }
      ]
    };
    const policy: SimPolicy4 = { ...base.policy, kinds: { ...base.policy.kinds, zoning: [p] } };
    return { ...base, policy };
  };
  const size = (d: SimDoc4) => new TextEncoder().encode(serializeSimDoc4(d)).byteLength;
  let lo = 1;
  let hi = 20000;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (size(make(mid)) <= MAX_PLAN_BYTES - 100) lo = mid;
    else hi = mid - 1;
  }
  const n = lo;
  return make(n);
}

describe('the world key on a schema 4 document', () => {
  it('writes world last in sorted order and round-trips it', () => {
    const text = serializeSimDoc4(withWorld);
    expect(text.endsWith(',"world":{"kind":"named","outlook":"tariffs-end"}}')).toBe(true);
    expect(parseSimDoc4(text, null)).toEqual({ ok: true, value: withWorld });
    expect(loadSimDoc4(text)).toEqual({ ok: true, value: withWorld });
  });

  it('leaves old documents byte for byte unchanged', () => {
    expect(serializeSimDoc4(base)).toBe(GOLDEN_NO_WORLD);
    expect(parseSimDoc4(GOLDEN_NO_WORLD, null)).toEqual({ ok: true, value: base });
    expect(serializeSimDoc4(base)).toBe(canonicalJson(base));
    expect(serializeSimDoc4(base)).not.toContain('world');
  });

  it('fails a bad setting under /world in all three readers', () => {
    const bad = JSON.stringify({
      ...base,
      world: { kind: 'custom', changes: [{ what: 'materials', from: 20000, to: 5 }] }
    });
    const want = {
      ok: false,
      errors: [{ path: '/world/changes/0/to', code: 'bad-field', message: expect.any(String) }]
    };
    expect([parseSimDoc4(bad, null), loadSimDoc4(bad), openSimDoc4(bad, ds)]).toEqual([
      want,
      want,
      want
    ]);
    expect(parseSimDoc4(JSON.stringify({ ...base, world: null }), null)).toMatchObject({
      ok: false,
      errors: [{ path: '/world', code: 'bad-field' }]
    });
  });

  it('counts the setting in the size limit', () => {
    const near = nearLimit();
    expect(simDoc4Problems(near)).toEqual([]);
    const changes = Array.from({ length: 24 }, (_, i) => ({
      what: 'materials',
      from: monthFirstDay(FIXTURE_AS_OF, 1 + i),
      to: 1.5
    }));
    expect(
      simDoc4Problems({ ...near, world: { kind: 'custom', changes } }).map((e) => e.code)
    ).toEqual(['too-large']);
  });
});
