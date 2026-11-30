// The Funding tab's State and federal rows (money-page spec, "The Funding tab"): one row per
// programme that holds rounds, the riders and added State sources listed under their programme,
// and the next round read from the page's own money frames (round-view.ts).
import { describe, expect, it } from 'vitest';
import { dayOf } from '$lib/sim/world/dates';
import type { FinanceLevers } from '$lib/sim/levers/types';
import { DEFAULT_POLICY4, type SimPolicy4 } from '$lib/timeline/policy4';
import { roundsCalibration } from '$lib/timeline/test/rounds';
import type { Calibration, Pool, Programme } from '$lib/timelapse/types';
import { DEFAULT_POLICY } from './policy';
import { roundRows } from './funding-view';
import { nextRound, roundSchedule } from './round-view';

const cal = roundsCalibration();
const baseline = cal.baselineFunding!;
const AS_OF = cal.asOf;
/** The span lens of a baseline policy holds no added pool: the labels come from the schedule. */
const f: FinanceLevers = DEFAULT_POLICY.funding;

/** A document adding one State pool by a fund policy, with an affordable grant from `from`. */
function addingState(id: string, label: string, from: number): SimPolicy4 {
  const grant = baseline.programmes.find((g) => g.pool === 'state-ahsc')!;
  const pool: Pool = {
    id,
    kind: 'state',
    label,
    inflows: [{ kind: 'yearly', from, to: null, dollarsPerYear: 1_000_000 }],
    debt: null,
    leverage: 1
  };
  const programme: Programme = { ...grant, id: `${id}-grant`, pool: id, from };
  return {
    ...DEFAULT_POLICY4,
    kinds: {
      ...DEFAULT_POLICY4.kinds,
      money: [
        {
          id: `fund-${id}`,
          label,
          preset: null,
          on: true,
          where: { tag: 'fund', pool: id },
          spans: [{ from, to: null, what: { tag: 'fund', pool, programmes: [programme] } }]
        }
      ]
    }
  };
}

function schedule(doc: SimPolicy4 = DEFAULT_POLICY4, c: Calibration = cal) {
  const s = roundSchedule(doc, c, undefined);
  if (s === null) throw new Error('no schedule');
  return s;
}

describe('roundRows', () => {
  it("one row per programme that holds rounds in the group, in the data's order", () => {
    const s = schedule();
    const state = roundRows(baseline, cal.rounds!, f, s, 'state', AS_OF);
    expect(state.map((r) => [r.pool, r.label])).toEqual([
      ['state-ahsc', 'State AHSC'],
      ['state-prop-1-2026', 'State Prop 1']
    ]);
    const federal = roundRows(baseline, cal.rounds!, f, s, 'federal', AS_OF);
    expect(federal.map((r) => [r.pool, r.label])).toEqual([
      ['federal-tax-credits', 'Federal tax credits']
    ]);
  });

  const underTitle =
    'a rider and an added State source are listed under their programme, with no row of their own';
  it(underTitle, () => {
    const s = schedule(addingState('u-state-1', 'Second state bond', AS_OF + 1));
    const state = roundRows(baseline, cal.rounds!, f, s, 'state', AS_OF);
    const federal = roundRows(baseline, cal.rounds!, f, s, 'federal', AS_OF);
    expect(federal[0].under).toEqual(['State tax credits']);
    expect(state.map((r) => r.under)).toEqual([
      [],
      ['State MHP general fund', 'Second state bond']
    ]);
    // Neither rider has a row of its own.
    const pools = [...state, ...federal].map((r) => r.pool);
    expect(pools).not.toContain('state-tax-credits');
    expect(pools).not.toContain('state-mhp-general-fund-2026');
  });

  it("an added source whose programme is a rider is listed under the rider's holder", () => {
    // A rounds model whose added State money is a further source of the rider state-tax-credits,
    // which rides with federal-tax-credits: the source is listed under the federal programme.
    const riding: Calibration = {
      ...cal,
      rounds: { ...cal.rounds!, addedState: 'state-tax-credits' }
    };
    const s = schedule(addingState('u-state-1', 'Second state bond', AS_OF + 1), riding);
    expect(s.programmeOf.get('u-state-1')).toBe('state-tax-credits');
    const federal = roundRows(baseline, riding.rounds!, f, s, 'federal', AS_OF);
    expect(federal[0].under).toEqual(['State tax credits', 'Second state bond']);
    const state = roundRows(baseline, riding.rounds!, f, s, 'state', AS_OF);
    expect(state.flatMap((r) => r.under)).toEqual(['State MHP general fund']);
  });

  it('next is nextRound at the day; null past the last round', () => {
    const s = schedule();
    const june27 = dayOf(2027, 6, 1);
    const at = (day: number) =>
      roundRows(baseline, cal.rounds!, f, s, 'state', day).find((r) => r.pool === 'state-ahsc')!;
    expect(at(AS_OF).next).toEqual({ day: june27, odds: 0.5 });
    expect(at(AS_OF).next).toEqual(nextRound(s, 'state-ahsc', AS_OF));
    expect(at(june27 + 1).next).toEqual(nextRound(s, 'state-ahsc', june27 + 1));
    // The window's last round of state-ahsc is 1 June 2066.
    expect(at(dayOf(2066, 6, 2)).next).toBeNull();
  });

  it('with no schedule, every next is null', () => {
    const rows = roundRows(baseline, cal.rounds!, f, null, 'state', AS_OF);
    expect(rows.map((r) => r.next)).toEqual([null, null]);
  });
});
