import { describe, expect, it } from 'vitest';
import { baselineFixture, fundingOnly } from '$lib/sim/levers/fixtures/finance';
import { OBSERVED_TIMING, resolvePreset, type TimingSet } from '$lib/sim-page/timing';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { monthFirstDay, monthLastDay, monthOfDay } from '$lib/sim/world/months';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration, Programme } from '$lib/timelapse/types';
import { DEFAULT_POLICY4, type Effect, type Policy, type SimPolicy4 } from './policy4';
import { parsePolicy4 } from './parse4';
import { programmeTermGaps, reconcilePolicy4 } from './reconcile4';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal: Calibration = {
  ...miniCal,
  market: miniMarket(),
  baselineFunding: baselineFixture().baselineFunding
};

const A = 0;
const T1 = monthFirstDay(A, 1);
const E1 = monthLastDay(A, 1);
const T2 = monthFirstDay(A, 2);
const E2 = monthLastDay(A, 2);

const F = fundingOnly();
const pool = F.pools[0];
const grant: Programme = F.programmes[0];
const guarantee = (id: string, poolId = 'u-pool-1'): Programme => ({
  ...grant,
  id,
  label: id,
  pool: poolId,
  instrument: { kind: 'guarantee', costShare: 0.5, reserve: 0.1 }
});

const pol = (
  id: string,
  where: Policy['where'],
  spans: Policy['spans'],
  over: Partial<Policy> = {}
): Policy => ({ id, label: id, preset: null, on: true, where, spans, ...over });
const span = (from: number, to: number | null, what: Effect) => ({ from, to, what });
const money = (...m: Policy[]): SimPolicy4 => ({
  schema: 4,
  kinds: { zoning: [], permitting: [], money: m }
});
const fundPool = (programmes: Programme[], ranges: [number, number | null][] = [[T1, null]]) =>
  pol(
    'fund-u-pool-1',
    { tag: 'fund', pool: 'u-pool-1' },
    ranges.map(([from, to]) => span(from, to, { tag: 'fund', pool, programmes }))
  );
const fundBaseline = (poolId: string, programmes: Programme[]) =>
  pol(`fund-${poolId}`, { tag: 'fund', pool: poolId }, [
    span(T1, null, { tag: 'fund', pool: null, programmes })
  ]);
const termsPolicy = (id: string, from: number, to: number | null, cut: number) =>
  pol(id, { tag: 'terms' }, [span(from, to, { tag: 'terms', terms: { guaranteeRateCut: cut } })]);

const timingSet = (preset: 'benchmarkPermits' | 'observed'): TimingSet =>
  resolvePreset(preset, cal);
const permitting = (set: TimingSet, id = 'timing', on = true, preset: string | null = set.preset) =>
  pol(
    id,
    { tag: 'routes' },
    [span(T1, E1, { tag: 'timing', set }), span(T2, null, { tag: 'timing', set })],
    {
      on,
      preset
    }
  );

function fixtures(): Record<string, SimPolicy4> {
  return {
    empty: DEFAULT_POLICY4,
    money: money(
      pol('baseline', { tag: 'baseline' }, [
        span(T1, null, { tag: 'scales', entries: F.baselineScale })
      ]),
      fundPool([grant]),
      termsPolicy('terms', T1, null, 0.01),
      fundBaseline('state', [guarantee('g-state', 'state')])
    ),
    permitting: {
      schema: 4,
      kinds: {
        zoning: [],
        permitting: [
          permitting(timingSet('benchmarkPermits')),
          permitting(timingSet('observed'), 'timing-saved', false)
        ],
        money: []
      }
    }
  };
}

describe('reconcilePolicy4 money', () => {
  it('drops a programme naming an unknown baseline pool, from every span, and reports it', () => {
    const g = { ...grant, id: 'p-x', label: 'X', pool: 'nope' };
    const d = money(
      pol('fund-nope', { tag: 'fund', pool: 'nope' }, [
        span(T1, E1, { tag: 'fund', pool: null, programmes: [g] }),
        span(T2, null, { tag: 'fund', pool: null, programmes: [g] })
      ])
    );
    const r = reconcilePolicy4(d, cal, A);
    expect(r.report.funding.droppedProgrammes).toEqual([
      { id: 'p-x', label: 'X', pool: 'nope', reason: 'pool', term: null }
    ]);
    for (const s of r.doc.kinds.money[0].spans) {
      expect(s.what.tag === 'fund' && s.what.programmes).toEqual([]);
    }
  });

  it('drops a scale entry on an unknown pool from every span and reports it', () => {
    const entries = [
      { pool: 'state', from: 1500, scale: 2 },
      { pool: 'nope', from: 1600, scale: 3 }
    ];
    const d = money(
      pol('baseline', { tag: 'baseline' }, [
        span(T1, E1, { tag: 'scales', entries }),
        span(T2, null, { tag: 'scales', entries })
      ])
    );
    const r = reconcilePolicy4(d, cal, A);
    expect(r.report.funding.droppedScales).toEqual([{ pool: 'nope', from: 1600 }]);
    for (const s of r.doc.kinds.money[0].spans) {
      expect(s.what.tag === 'scales' && s.what.entries.map((e) => e.pool)).toEqual(['state']);
    }
  });

  it('drops a guarantee with no typed cut, and keeps it when an on terms policy types it', () => {
    const bare = reconcilePolicy4(money(fundPool([guarantee('u-g')])), cal, A);
    expect(bare.report.funding.droppedProgrammes).toEqual([
      {
        id: 'u-g',
        label: 'u-g',
        pool: 'u-pool-1',
        reason: 'term',
        term: 'guaranteeRateCut'
      }
    ]);
    const d = money(fundPool([guarantee('u-g')]), termsPolicy('t', T1, null, 0.01));
    const kept = reconcilePolicy4(d, cal, A);
    expect(kept.doc).toBe(d);
    expect(kept.report.funding.droppedProgrammes).toEqual([]);
  });

  it('drops it when the terms policy ends before the last span, and when that one is off', () => {
    const f = fundPool(
      [guarantee('u-g')],
      [
        [T1, E1],
        [T2, E2]
      ]
    );
    const ends = money(f, termsPolicy('t', T1, E1, 0.01));
    expect(programmeTermGaps(ends)).toEqual([
      {
        path: 'kinds.money[0].spans[1].what.programmes[0]',
        programme: 'u-g',
        term: 'guaranteeRateCut'
      }
    ]);
    const r = reconcilePolicy4(ends, cal, A);
    expect(r.report.funding.droppedProgrammes.map((d) => d.reason)).toEqual(['term']);
    expect(programmeTermGaps(r.doc)).toEqual([]);

    const off = money(f, { ...termsPolicy('t', T1, null, 0.01), on: false });
    expect(programmeTermGaps(off)).toHaveLength(2);
  });

  it('checks an off fund policy against the on terms policies', () => {
    const off = { ...fundPool([guarantee('u-g')]), on: false };
    const r = reconcilePolicy4(money(off), cal, A);
    expect(r.report.funding.droppedProgrammes).toHaveLength(1);
  });

  it('lets the lower policy win a key typed twice', () => {
    const d = money(
      fundPool([guarantee('u-g')]),
      pol('t1', { tag: 'terms' }, [span(T1, null, { tag: 'terms', terms: {} })]),
      termsPolicy('t2', T1, null, 0.02)
    );
    expect(programmeTermGaps(d)).toEqual([]);
  });

  it('drops as today and is unusable when the data has no baselineFunding', () => {
    const { baselineFunding: _b, ...rest } = cal;
    void _b;
    const d = money(
      pol('baseline', { tag: 'baseline' }, [
        span(T1, null, { tag: 'scales', entries: [{ pool: 'nope', from: 1, scale: 2 }] })
      ]),
      fundPool([grant]),
      fundBaseline('state', [{ ...grant, id: 'p-s', pool: 'state' }])
    );
    const r = reconcilePolicy4(d, rest as Calibration, A);
    expect(r.report.funding.droppedScales).toEqual([{ pool: 'nope', from: 1 }]);
    expect(r.report.funding.droppedProgrammes.map((x) => x.id)).toEqual(['p-s']);
    expect(r.report.funding.unusable).toBe(true);
    expect(reconcilePolicy4(r.doc, rest as Calibration, A).doc).toBe(r.doc);
    expect(reconcilePolicy4(DEFAULT_POLICY4, rest as Calibration, A).report.funding.unusable).toBe(
      false
    );
  });

  it('is not unusable when the drops left every money policy empty', () => {
    const { baselineFunding: _b, ...rest } = cal;
    void _b;
    const d = money(
      pol('baseline', { tag: 'baseline' }, [
        span(T1, null, { tag: 'scales', entries: [{ pool: 'nope', from: 1, scale: 2 }] })
      ]),
      fundBaseline('state', [{ ...grant, id: 'p-s', pool: 'state' }])
    );
    const r = reconcilePolicy4(d, rest as Calibration, A);
    expect(r.report.funding.droppedScales).toHaveLength(1);
    expect(r.report.funding.unusable).toBe(false);
  });
});

describe('reconcilePolicy4 market programmes', () => {
  const AS_OF = A;
  const docWith = (...m: Policy[]): SimPolicy4 => money(...m);
  const market = (id: string, poolId: string): Programme => ({
    ...grant,
    id,
    label: id,
    pool: poolId,
    reach: 'market',
    tiers: null
  });
  const added = (id: string) => ({ ...pool, id, label: id });
  const marketOnly = (poolId: string) =>
    pol('market-only', { tag: 'fund', pool: poolId }, [
      span(T1, null, { tag: 'fund', pool: added(poolId), programmes: [market('u-mkt-m', poolId)] })
    ]);
  const mixed = (poolId: string) => {
    const programmes = [{ ...grant, id: 'u-aff', pool: poolId }, market('u-mkt-a', poolId)];
    return pol('mixed', { tag: 'fund', pool: poolId }, [
      span(T1, E1, { tag: 'fund', pool: added(poolId), programmes }),
      span(T2, null, { tag: 'fund', pool: added(poolId), programmes })
    ]);
  };
  const marketOnBaseline = (poolId: string) =>
    pol(`fund-${poolId}`, { tag: 'fund', pool: poolId }, [
      span(T1, null, { tag: 'fund', pool: null, programmes: [market('mkt-b', poolId)] })
    ]);
  // a baseline-paying fund policy whose first span's programme names a pool the data lacks
  const twoSpans = pol('fund-city-a', { tag: 'fund', pool: 'city-a' }, [
    span(T1, E1, {
      tag: 'fund',
      pool: null,
      programmes: [{ ...grant, id: 'p-x', pool: 'nope' }]
    }),
    span(T2, null, {
      tag: 'fund',
      pool: null,
      programmes: [{ ...grant, id: 'p-a', pool: 'city-a' }]
    })
  ]);

  it('a fund policy of market programmes only is gone, its pool with it', () => {
    const { doc, report } = reconcilePolicy4(docWith(marketOnly('u-m'), mixed('u-a')), cal, AS_OF);
    expect(doc.kinds.money.map((p) => p.id)).toEqual(['mixed']);
    expect(JSON.stringify(doc)).not.toContain('"u-m"');
    // u-mkt-a stands in both of mixed's two spans: reported once
    expect(report.funding.droppedProgrammes.map((d) => [d.id, d.reason])).toEqual([
      ['u-mkt-m', 'market'],
      ['u-mkt-a', 'market']
    ]);
  });

  it('one with an affordable programme beside keeps that programme and its pool', () => {
    const { doc } = reconcilePolicy4(docWith(mixed('u-a')), cal, AS_OF);
    expect(doc.kinds.money[0].spans[0].what).toMatchObject({
      pool: { id: 'u-a' },
      programmes: [{ id: 'u-aff' }]
    });
    expect(doc.kinds.money[0].spans[1].what).toMatchObject({ programmes: [{ id: 'u-aff' }] });
  });

  it('a fund policy paying from a baseline pool with market programmes only is gone', () => {
    const { doc } = reconcilePolicy4(docWith(marketOnBaseline('city-a')), cal, AS_OF);
    expect(doc.kinds.money).toEqual([]);
  });

  it('a span left with none beside a span that keeps one stays', () => {
    const { doc } = reconcilePolicy4(docWith(twoSpans), cal, AS_OF);
    expect(
      doc.kinds.money[0].spans.map((x) => x.what.tag === 'fund' && x.what.programmes.length)
    ).toEqual([0, 1]);
  });

  it('drops a market id from every span, a hand-built span that calls it affordable too', () => {
    const p = mixed('u-a');
    const aff = { ...grant, id: 'u-mkt-a', pool: 'u-a' };
    const first = p.spans[0].what as Extract<Effect, { tag: 'fund' }>;
    const tampered = {
      ...p,
      spans: [
        { ...p.spans[0], what: { ...first, programmes: [first.programmes[0], aff] } },
        p.spans[1]
      ]
    };
    const { doc, report } = reconcilePolicy4(docWith(tampered), cal, AS_OF);
    for (const x of doc.kinds.money[0].spans) {
      expect(x.what.tag === 'fund' && x.what.programmes.map((g) => g.id)).toEqual(['u-aff']);
    }
    expect(report.funding.droppedProgrammes.map((d) => [d.id, d.reason])).toEqual([
      ['u-mkt-a', 'market']
    ]);
  });

  it('a fund policy emptied by a market drop and a term drop together is gone', () => {
    const g = guarantee('u-g', 'u-m');
    const p = marketOnly('u-m');
    const w = p.spans[0].what as Extract<Effect, { tag: 'fund' }>;
    const both = {
      ...p,
      spans: [{ ...p.spans[0], what: { ...w, programmes: [...w.programmes, g] } }]
    };
    const { doc, report } = reconcilePolicy4(docWith(both), cal, AS_OF);
    expect(doc.kinds.money).toEqual([]);
    expect(report.funding.droppedProgrammes.map((d) => d.reason)).toEqual(['market', 'term']);
  });

  it('keeps a fund policy that had no programme before the reconcile', () => {
    const bare = pol('bare', { tag: 'fund', pool: 'u-b' }, [
      span(T1, null, { tag: 'fund', pool: added('u-b'), programmes: [] })
    ]);
    const d = docWith(bare);
    expect(reconcilePolicy4(d, cal, AS_OF).doc).toBe(d);
  });

  it('reconciling the result again gives the same object and an empty report', () => {
    const once = reconcilePolicy4(
      docWith(marketOnly('u-m'), mixed('u-a'), marketOnBaseline('city-a')),
      cal,
      AS_OF
    );
    const twice = reconcilePolicy4(once.doc, cal, AS_OF);
    expect(twice.doc).toBe(once.doc);
    expect(twice.report.funding.droppedProgrammes).toEqual([]);
  });
});

describe('reconcilePolicy4 permitting', () => {
  it('re-fits a preset layer that no longer matches, in every span, reporting the policy', () => {
    const set = timingSet('benchmarkPermits');
    const stale: TimingSet = {
      ...set,
      presetTimers: set.presetTimers.map((t) => ({ ...t, scale: 0.3 }))
    };
    const d = {
      ...DEFAULT_POLICY4,
      kinds: { ...DEFAULT_POLICY4.kinds, permitting: [permitting(stale)] }
    };
    const r = reconcilePolicy4(d, cal, A);
    expect(r.report.timing).toHaveLength(2);
    for (const t of r.report.timing) {
      expect(t.policy).toBe('timing');
      expect(t.change).toEqual({
        set: 'current',
        kind: 'preset-refit',
        preset: 'benchmarkPermits'
      });
    }
    for (const s of r.doc.kinds.permitting[0].spans) {
      expect(s.what.tag === 'timing' && s.what.set.presetTimers).toEqual(set.presetTimers);
    }
  });

  it("labels an off policy's changes 'saved'", () => {
    const set = timingSet('benchmarkPermits');
    const stale: TimingSet = { ...set, presetTimers: [] };
    const d = {
      ...DEFAULT_POLICY4,
      kinds: { ...DEFAULT_POLICY4.kinds, permitting: [permitting(stale, 't', false)] }
    };
    const r = reconcilePolicy4(d, cal, A);
    expect(r.report.timing.every((t) => t.change.set === 'saved')).toBe(true);
    expect(r.report.timing.length).toBeGreaterThan(0);
  });

  it('follows preset-unavailable to observed in the policy field', () => {
    // a preset id the code no longer offers
    const gone = 'retired' as TimingSet['preset'];
    const set: TimingSet = { ...structuredClone(OBSERVED_TIMING.current), preset: gone };
    const d = {
      ...DEFAULT_POLICY4,
      kinds: { ...DEFAULT_POLICY4.kinds, permitting: [permitting(set)] }
    };
    const r = reconcilePolicy4(d, cal, A);
    expect(r.report.timing.map((t) => t.change.kind)).toEqual([
      'preset-unavailable',
      'preset-unavailable'
    ]);
    expect(r.doc.kinds.permitting[0].preset).toBe('observed');
    for (const s of r.doc.kinds.permitting[0].spans) {
      expect(s.what.tag === 'timing' && s.what.set.preset).toBe('observed');
    }
  });
});

describe('reconcilePolicy4 identity', () => {
  it('returns an already-reconciled document as the same object, with an empty report', () => {
    for (const [name, d] of Object.entries(fixtures())) {
      const r = reconcilePolicy4(d, cal, A);
      expect(r.doc, name).toBe(d);
      expect(r.report, name).toEqual({
        timing: [],
        funding: { droppedScales: [], droppedProgrammes: [], unusable: false },
        spans: []
      });
    }
  });

  it('reconciling the result again gives the same object and an empty report', () => {
    const g = { ...grant, id: 'p-x', pool: 'nope' };
    const dirty: SimPolicy4 = {
      schema: 4,
      kinds: {
        zoning: [],
        permitting: [
          permitting({ ...timingSet('benchmarkPermits'), presetTimers: [] }),
          permitting(
            {
              ...structuredClone(OBSERVED_TIMING.current),
              preset: 'retired' as TimingSet['preset']
            },
            'x'
          )
        ],
        money: [
          fundBaseline('nope', [g]),
          fundPool([guarantee('u-g'), grant]),
          pol('baseline', { tag: 'baseline' }, [
            span(T1, null, { tag: 'scales', entries: [{ pool: 'nope', from: 1, scale: 2 }] })
          ])
        ]
      }
    };
    for (const d of [...Object.values(fixtures()), dirty]) {
      const once = reconcilePolicy4(d, cal, A);
      const twice = reconcilePolicy4(once.doc, cal, A);
      expect(twice.doc).toBe(once.doc);
      expect(twice.report).toEqual({
        timing: [],
        funding: { droppedScales: [], droppedProgrammes: [], unusable: false },
        spans: []
      });
    }
    expect(reconcilePolicy4(dirty, cal, A).doc).not.toBe(dirty);
  });

  it('does not mutate its input', () => {
    const d = fixtures().money;
    const before = JSON.stringify(d);
    reconcilePolicy4(d, cal, A);
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe('reconcilePolicy4 span alignment', () => {
  const SAVED = 11000;
  const OPENED = SAVED + 400;
  const zoning = (p: Policy): SimPolicy4 => ({
    schema: 4,
    kinds: { zoning: [p], permitting: [], money: [] }
  });
  const upzone: Effect = { tag: 'brushes', brushes: [] };
  const saved = (m1: number, m2: number | null) => ({
    from: monthFirstDay(SAVED, m1),
    to: m2 === null ? null : monthLastDay(SAVED, m2)
  });

  it('snaps spans saved on an earlier dataset to the opening dataset', () => {
    // months 1-6, 7-18 and 25-open of the saved dataset; 400 days is about 13 months
    const a = saved(1, 6);
    const b = saved(7, 18) as { from: number; to: number };
    const c = saved(25, null);
    const d = zoning(
      pol('z', { tag: 'painted' }, [
        { ...a, what: upzone },
        { ...b, what: { tag: 'brushes', brushes: [] } },
        { ...c, what: upzone }
      ])
    );
    const r = reconcilePolicy4(d, cal, OPENED);
    const out = r.doc.kinds.zoning[0].spans;
    // the first is wholly before month 1 and dropped; the second straddles and clamps to month 1
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ from: monthFirstDay(OPENED, 1) });
    expect(out[0].to).toBe(monthLastDay(OPENED, monthOfDay(OPENED, b.to)));
    expect(out[1].from).toBe(monthFirstDay(OPENED, monthOfDay(OPENED, c.from)));
    expect(out[1].to).toBeNull();
    expect(r.report.spans).toEqual([
      { policy: 'z', index: 1, change: 'moved', was: b, now: { from: out[0].from, to: out[0].to } },
      { policy: 'z', index: 2, change: 'moved', was: c, now: { from: out[1].from, to: null } },
      { policy: 'z', index: 0, change: 'dropped', was: a, now: null }
    ]);
    expect(() => parsePolicy4(r.doc, { asOf: OPENED })).not.toThrow();
    expect(reconcilePolicy4(r.doc, cal, OPENED).doc).toBe(r.doc);
  });

  it('trims the earlier span where snapping makes two overlap, and drops one it empties', () => {
    // two spans inside the saved dataset's month 20 collapse into one month of the opening one
    const first = monthFirstDay(OPENED, 7);
    const a = { from: first + 1, to: first + 5 };
    const b = { from: first + 6, to: first + 20 };
    const d = zoning(
      pol('z', { tag: 'painted' }, [
        { ...a, what: upzone },
        { ...b, what: upzone }
      ])
    );
    const r = reconcilePolicy4(d, cal, OPENED);
    const m = monthOfDay(OPENED, a.from);
    const same = monthOfDay(OPENED, b.from) === m;
    expect(same).toBe(true);
    // the earlier span is emptied: dropped, the later one moved
    expect(r.doc.kinds.zoning[0].spans).toHaveLength(1);
    expect(r.report.spans.map((x) => [x.index, x.change])).toEqual([
      [1, 'moved'],
      [0, 'dropped']
    ]);

    // two spans in different saved months that overlap after snapping: the earlier is trimmed
    const x = { from: monthFirstDay(SAVED, 20), to: monthLastDay(SAVED, 21) };
    const y = { from: monthFirstDay(SAVED, 22), to: null };
    const t = reconcilePolicy4(
      zoning(
        pol('z', { tag: 'painted' }, [
          { ...x, what: upzone },
          { ...y, what: upzone }
        ])
      ),
      cal,
      OPENED
    );
    const ys = t.doc.kinds.zoning[0].spans;
    expect(ys).toHaveLength(2);
    expect(ys[0].to).toBe(ys[1].from - 1);
    expect(t.report.spans.find((e) => e.index === 0)?.change).toBe('trimmed');
  });

  it('merges nothing and leaves dates inside a what alone', () => {
    const entries = [{ pool: 'state', from: 12345, scale: 2 }];
    const g = { ...grant, id: 'p-s', pool: 'state' };
    const d = money(
      pol('baseline', { tag: 'baseline' }, [
        { ...saved(20, 22), what: { tag: 'scales', entries } },
        { ...saved(23, null), what: { tag: 'scales', entries } }
      ]),
      fundBaseline('state', [g])
    );
    const spans = (x: SimPolicy4) => x.kinds.money[0].spans;
    const r = reconcilePolicy4(d, cal, OPENED);
    expect(spans(r.doc)).toHaveLength(2);
    for (const s of spans(r.doc)) {
      expect(s.what.tag === 'scales' && s.what.entries).toEqual(entries);
    }
    // snapping may trim the first (it ends the day before the second begins), but drops nothing
    expect(r.report.spans.map((e) => e.change)).not.toContain('dropped');
    expect(spans(r.doc)[0].to).toBe(spans(r.doc)[1].from - 1);
  });
});
