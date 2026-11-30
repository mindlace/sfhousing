// A re-make keeps its building (money-limited spec, sec-design-p4, closing-38.1): a waiting
// application re-made under a new frame keeps its option, type, stories, homes and the cost step
// it was drawn at; only its bundle and what the bundle asks change. The building is drawn again
// only when the lot's options in the view in force no longer hold it.
import { describe, expect, it } from 'vitest';
import { allowedCount, capFrom, optionHomes } from '$lib/sim/choice/choose';
import { coverageLevel, lineKey } from '$lib/sim/world/rules/funding';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import type { Pool, Programme } from '$lib/timelapse/types';
import { lotRow } from '../columns';
import { monthFirstDay, monthLastDay } from '../months';
import type { PolicyFrame, PolicyTimeline, ZoningView } from '../policy/frame';
import { staticsOf } from '../statics';
import { changingAt, frameOf, viewOf } from '../test/timeline';
import type { StepCtx, StepSink, World } from '../types';
import { withFunding } from '../world';
import { joinLine, remakeRow } from './apply';
import { KIND_AFFORDABLE, fundOf, type FundLine } from './columns';
import { frameMoney } from './frame-money';
import { rowPriceTag } from './line-price';
import { priceTag, sizedPrototype } from '../sized-price';
import { createFundingSystem } from './system';
import { financeFrameOf, fundedMini } from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;

const NOWHERE: StepSink = { event() {} };
const CHANGE = 13;
const SEED = 3;

/** `input` with a second price step from `from`, every anchor's cost x 1.5. Test values. */
function withPriceStep(input: SimInput, from: Day): SimInput {
  const choice = input.calibration.choice!;
  const step0 = choice.prices[0];
  const anchors = structuredClone(step0.value.anchors);
  for (const id of Object.keys(anchors) as (keyof typeof anchors)[]) anchors[id].costPerHome *= 1.5;
  return {
    ...input,
    calibration: {
      ...input.calibration,
      choice: { ...choice, prices: [step0, { from, value: { ...step0.value, anchors } }] }
    }
  };
}

const base = fundedMini();
const asOf = base.asOf;
/** The mini money and a City pool whose grant opens on the change's first day: a dated change. */
const fin: Finance = (() => {
  const f = base.finance!;
  const pool: Pool = {
    id: 'u-city',
    kind: 'generalRevenue',
    label: 'u-city',
    inflows: [{ kind: 'yearly', from: asOf, to: null, dollarsPerYear: 50_000_000 }],
    debt: null,
    leverage: 1
  };
  const grant: Programme = {
    id: 'u-city-grant',
    label: 'u-city-grant',
    pool: 'u-city',
    reach: 'affordable',
    instrument: { kind: 'grant', share: 0.1 },
    from: monthFirstDay(asOf, CHANGE),
    to: null,
    minHomes: 2,
    tiers: { veryLow: 0.5, low: 0.5, moderate: 0, aboveModerate: 0 }
  };
  return { ...f, pools: [...f.pools, pool], programmes: [...f.programmes, grant] };
})();
const input: SimInput = { ...withPriceStep(base, monthFirstDay(asOf, CHANGE)), finance: fin };
const statics = staticsOf(input);
const view = viewOf(input);

const before: PolicyFrame = {
  ...frameOf(input, { id: 1, finance: financeFrameOf(fin, asOf, CHANGE - 1) }),
  choiceStep: 0
};
/** From the change: the new grant offered, the second cost step in force. */
const dated: PolicyFrame = {
  ...frameOf(input, { id: 2, finance: financeFrameOf(fin, asOf, CHANGE) }),
  choiceStep: 1
};
/** As `dated`, with m-city closed: its grant is not offered. */
const closed: PolicyFrame = (() => {
  const f = financeFrameOf(fin, asOf, CHANGE);
  const offered = Uint8Array.from(f.offered);
  offered[f.programmes.findIndex((g) => g.id === 'm-city-grant')] = 0;
  return { ...frameOf(input, { id: 3, finance: { ...f, offered } }), choiceStep: 1 };
})();

/**
 * A free lot with no lot row and two in-limit options that gain homes, the smaller `f` (fewer
 * homes and stories than the lot's most homes, so a draw again differs) and `top`, the first with
 * the most homes.
 */
function pickLot(): { lot: number; f: number; top: number } {
  const t = view.pre.choice.t;
  const w = withFunding(createFundingSystem()).createWorld(
    statics,
    changingAt(CHANGE, before, dated, null),
    SEED,
    NOWHERE
  );
  const p = view.parcels;
  for (let lot = 0; lot < statics.parcelId.length; lot++) {
    if (lotRow(w.lots, lot) >= 0) continue;
    const cap = capFrom(p.fzpCap[lot]);
    const allowed = allowedCount(t, lot, p.envelopeStories[lot]);
    const homes = (k: number) => optionHomes(t, t.offset[lot] + k, cap, p.existingUnits[lot]);
    const stories = (k: number) => t.stories[t.offset[lot] + k];
    const gains: number[] = [];
    for (let k = 0; k < allowed; k++)
      if (homes(k) > p.existingUnits[lot] && homes(k) >= 2) gains.push(k);
    if (gains.length < 2) continue;
    const most = Math.max(...gains.map(homes));
    const top = gains.find((k) => homes(k) === most)!;
    const f = gains.find((k) => homes(k) < most && stories(k) < stories(top));
    if (f !== undefined) return { lot, f, top };
  }
  throw new Error('no lot with two sizes');
}

/** A world on `t` whose line holds one waiting affordable row on `lot` of option `f`, cost step 0. */
function waitingRow(t: PolicyTimeline, lot: number, f: number): { world: World; line: FundLine } {
  const world = withFunding(createFundingSystem()).createWorld(statics, t, SEED, NOWHERE);
  const { line } = fundOf(world);
  const choice = view.pre.choice;
  const ct = choice.t;
  const j = ct.offset[lot] + f;
  const units = optionHomes(
    ct,
    j,
    capFrom(view.parcels.fzpCap[lot]),
    view.parcels.existingUnits[lot]
  );
  const proto = sizedPrototype(choice, ct.type[j], ct.stories[j], units, 0);
  const fm = frameMoney(t, t.frameAt(1));
  const bundle = fm.bundleOf('affordable', units);
  expect(bundle.length).toBeGreaterThan(0);
  const applied = monthFirstDay(asOf, 2);
  joinLine(line, 2, [
    {
      lot,
      kind: KIND_AFFORDABLE,
      applied,
      keyDay: applied,
      key: lineKey(applied, statics.rank[lot], 'affordable'),
      bundle: bundle.map((g) => fm.fin.programmes[g].id).join(','),
      f,
      btype: ct.type[j],
      cstep: 0,
      price: rowPriceTag('affordable', proto, priceTag(choice, proto, 0)),
      units,
      stories: ct.stories[j],
      level: coverageLevel(fm.index.price('affordable', bundle, proto).coverage),
      viewMonth: 1
    }
  ]);
  return { world, line };
}

/** A hand-made `StepCtx` for `month` of `t` (no starts, no displacement). */
function ctxOf(world: World, t: PolicyTimeline, month: number): StepCtx {
  return {
    world,
    due: {
      take() {
        throw new Error('no take');
      },
      put() {},
      drop() {}
    },
    statics,
    timeline: t,
    frame: t.frameAt(month),
    month,
    seed: SEED,
    out: NOWHERE,
    firstDay: monthFirstDay(asOf, month),
    lastDay: monthLastDay(asOf, month),
    startProject() {
      throw new Error('no starts here');
    },
    displace() {
      throw new Error('no displacement here');
    },
    startAffordable() {
      throw new Error('not implemented: startAffordable');
    },
    release() {
      throw new Error('not implemented: release');
    }
  };
}

const building = (line: FundLine) => ({
  f: line.f[0],
  btype: line.btype[0],
  stories: line.stories[0],
  units: line.units[0],
  cstep: line.cstep[0],
  price: line.price[0]
});

/** Re-makes the one row under `after` from month CHANGE; returns the row before and after. */
function remakeUnder(after: PolicyFrame, lot: number, f: number) {
  const t = changingAt(CHANGE, before, after, null);
  const { world, line } = waitingRow(t, lot, f);
  const was = { ...building(line), bundle: line.bundle[0] };
  const ctx = ctxOf(world, t, CHANGE);
  const lapsed = remakeRow(ctx, frameMoney(t, ctx.frame), line, 0);
  return {
    lapsed,
    was,
    now: { ...building(line), bundle: line.bundle[0] },
    viewMonth: line.viewMonth[0]
  };
}

describe('a re-make keeps its building', () => {
  const { lot, f, top } = pickLot();

  it('re-made by a dated change of money, across a cost step, it keeps its building and takes a new bundle', () => {
    const r = remakeUnder(dated, lot, f);
    expect(r.lapsed).toBe(false);
    const { bundle: wasBundle, ...wasBuilding } = r.was;
    const { bundle: nowBundle, ...nowBuilding } = r.now;
    expect(nowBuilding).toEqual(wasBuilding);
    expect(nowBuilding.cstep).toBe(0);
    expect(nowBundle).not.toBe(wasBundle);
    expect(nowBundle.split(',')).toContain('u-city-grant');
    expect(r.viewMonth).toBe(CHANGE);
  });

  it("re-made by a pool's closing, it keeps its building and takes a new bundle", () => {
    const r = remakeUnder(closed, lot, f);
    expect(r.lapsed).toBe(false);
    const { bundle: wasBundle, ...wasBuilding } = r.was;
    const { bundle: nowBundle, ...nowBuilding } = r.now;
    expect(nowBuilding).toEqual(wasBuilding);
    expect(nowBundle).not.toBe(wasBundle);
    expect(nowBundle.split(',')).not.toContain('m-city-grant');
  });

  it('one whose lot no longer has its option in the view in force is drawn again', () => {
    const ct = view.pre.choice.t;
    const stories = ct.stories[ct.offset[lot] + top];
    // The envelope lowered under the row's option (the lot's most homes): the view in force no
    // longer holds it, and holds the smaller option.
    const envelopeStories = Uint8Array.from(view.parcels.envelopeStories);
    envelopeStories[lot] = stories - 1;
    const lowered: ZoningView = {
      ...view,
      parcels: { ...view.parcels, envelopeStories } as ZoningView['parcels']
    };
    const t = changingAt(CHANGE, before, { ...dated, view: lowered }, null);
    const { world, line } = waitingRow(t, lot, top);
    const ctx = ctxOf(world, t, CHANGE);
    const lapsed = remakeRow(ctx, frameMoney(t, ctx.frame), line, 0);
    // Drawn again at the month's cost step, within the lowered envelope.
    expect(lapsed).toBe(false);
    expect(line.cstep[0]).toBe(1);
    expect(line.stories[0]).toBeLessThan(stories);
  });
});
