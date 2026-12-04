import { describe, expect, it } from 'vitest';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { dayOf } from '$lib/sim/world/dates';
import { DEFAULT_POLICY4, type SimPolicy4 } from '$lib/timeline/policy4';
import { roundsCalibration, withoutRounds } from '$lib/timeline/test/rounds';
import type { Calibration, Inflow, Pool, Programme } from '$lib/timelapse/types';
import { nextRound, pageFinance, roundSchedule, type RoundSchedule } from './round-view';

// fixture-0's dataset date is 10 October 2026 (day 20736); the window is 480 model months, to
// October 2066. The mini rounds model: state-ahsc holds a round each 1 June at 1/2;
// state-prop-1-2026 each 1 November at 1/2, state-mhp-general-fund-2026 riding behind it;
// federal-tax-credits each 15 March and 15 September at 3/4, state-tax-credits riding with it at
// 1/4. A baseline pool pays a round while it has money in the twelve months to the round's day
// (or before a first inflow dated in the dataset's first year).
const cal = roundsCalibration();
const AS_OF = cal.asOf;

function schedule(c: Calibration = cal, doc: SimPolicy4 = DEFAULT_POLICY4, rounds?: string) {
  const s = roundSchedule(doc, c, rounds);
  if (s === null) throw new Error('no schedule');
  return s;
}

/** The calibration with one baseline pool's inflows replaced. */
function withInflows(id: string, inflows: Inflow[]): Calibration {
  const bf = cal.baselineFunding!;
  return {
    ...cal,
    baselineFunding: {
      ...bf,
      pools: bf.pools.map((p) => (p.id === id ? { ...p, inflows } : p))
    }
  };
}

/** A document adding State pools by fund policies, each with an affordable grant from `from`. */
function addingState(adds: { id: string; dollarsPerYear: number }[], from: number): SimPolicy4 {
  const grant = cal.baselineFunding!.programmes.find((g) => g.pool === 'state-ahsc')!;
  return {
    ...DEFAULT_POLICY4,
    kinds: {
      ...DEFAULT_POLICY4.kinds,
      money: adds.map(({ id, dollarsPerYear }) => {
        const pool: Pool = {
          id,
          kind: 'state',
          label: id,
          inflows: [{ kind: 'yearly', from, to: null, dollarsPerYear }],
          debt: null,
          leverage: 1
        };
        const programme: Programme = { ...grant, id: `${id}-grant`, pool: id, from };
        return {
          id: `fund-${id}`,
          label: id,
          preset: null,
          on: true,
          where: { tag: 'fund', pool: id },
          spans: [{ from, to: null, what: { tag: 'fund', pool, programmes: [programme] } }]
        };
      })
    }
  };
}

const days = (rs: readonly { day: number }[] | undefined) => (rs ?? []).map((r) => r.day);

describe('roundSchedule and nextRound', () => {
  it('before, on and after a round day; at today; past the last round', () => {
    const s = schedule();
    // state-ahsc's first inflow (1 July 2027) is in the dataset's first year: it pays from today.
    const june27 = dayOf(2027, 6, 1);
    expect(nextRound(s, 'state-ahsc', AS_OF)).toEqual({ day: june27, odds: 0.5 });
    expect(nextRound(s, 'state-ahsc', june27 - 1)).toEqual({ day: june27, odds: 0.5 });
    expect(nextRound(s, 'state-ahsc', june27)).toEqual({ day: june27, odds: 0.5 });
    expect(nextRound(s, 'state-ahsc', june27 + 1)).toEqual({
      day: dayOf(2028, 6, 1),
      odds: 0.5
    });
    // The window's last month ends in October 2066: 1 June 2066 is the last round.
    expect(nextRound(s, 'state-ahsc', dayOf(2066, 6, 1))?.day).toBe(dayOf(2066, 6, 1));
    expect(nextRound(s, 'state-ahsc', dayOf(2066, 6, 2))).toBeNull();
    expect(s.held.get('state-ahsc')).toHaveLength(40);
  });

  it('a source that begins in a later year shows its first round to come', () => {
    // From 1 July 2029: no money in the year to 1 June 2028 or 2029; 1 June 2030's year holds it.
    const later = withInflows('state-ahsc', [
      { kind: 'yearly', from: dayOf(2029, 7, 1), to: null, dollarsPerYear: 3_000_000 }
    ]);
    expect(nextRound(schedule(later), 'state-ahsc', AS_OF)).toEqual({
      day: dayOf(2030, 6, 1),
      odds: 0.5
    });
  });

  it('a source that has ended has no round: null', () => {
    // One payment, 1 July 2027: the rounds of June 2027 (before it, in the first year) and June
    // 2028 (the year to it holds it), then none.
    const ended = withInflows('state-ahsc', [
      { kind: 'yearly', from: dayOf(2027, 7, 1), to: dayOf(2027, 7, 1), dollarsPerYear: 3_000_000 }
    ]);
    const s = schedule(ended);
    expect(days(s.held.get('state-ahsc'))).toEqual([dayOf(2027, 6, 1), dayOf(2028, 6, 1)]);
    expect(nextRound(s, 'state-ahsc', dayOf(2028, 6, 2))).toBeNull();
  });

  it('a programme whose rounds a pool riding behind now pays keeps them', () => {
    // Prop 1 pays 1 July 2028 and 2029, then 0; the MHP general fund behind it pays 1 July 2030
    // and 2031. Its November rounds of 2028 to 2031 are all Prop 1's; none before or after.
    const s = schedule();
    expect(days(s.held.get('state-prop-1-2026'))).toEqual([
      dayOf(2028, 11, 1),
      dayOf(2029, 11, 1),
      dayOf(2030, 11, 1),
      dayOf(2031, 11, 1)
    ]);
    expect(nextRound(s, 'state-prop-1-2026', dayOf(2029, 11, 2))).toEqual({
      day: dayOf(2030, 11, 1),
      odds: 0.5
    });
    expect(nextRound(s, 'state-prop-1-2026', dayOf(2031, 11, 2))).toBeNull();
    expect(s.held.has('state-mhp-general-fund-2026')).toBe(false);
    expect(s.ridden.has('state-mhp-general-fund-2026')).toBe(false);
  });

  it("a rider's odds are its own in the round it rides", () => {
    const s = schedule();
    const march27 = dayOf(2027, 3, 15);
    // federal-tax-credits 3/4; state-tax-credits riding with it 1/4.
    expect(nextRound(s, 'federal-tax-credits', AS_OF)).toEqual({ day: march27, odds: 0.75 });
    expect(nextRound(s, 'state-tax-credits', AS_OF)).toEqual({ day: march27, odds: 0.25 });
    expect(days(s.ridden.get('state-tax-credits'))).toEqual(
      days(s.held.get('federal-tax-credits'))
    );
    expect(s.held.has('state-tax-credits')).toBe(false);
  });

  it('added State money dated before the next round raises its odds', () => {
    // 1,000,000 a year from the day after today, to state-prop-1-2026's programme (addedState):
    // at its round of 1 November 2028 the odds are 1/2 × (1 + 1,000,000 / 5,000,000) = 0.6.
    const doc = addingState([{ id: 'u-state-1', dollarsPerYear: 1_000_000 }], AS_OF + 1);
    const nov28 = dayOf(2028, 11, 1);
    expect(nextRound(schedule(), 'state-prop-1-2026', nov28)).toEqual({ day: nov28, odds: 0.5 });
    const added = nextRound(schedule(cal, doc), 'state-prop-1-2026', nov28);
    expect(added?.day).toBe(nov28);
    expect(added?.odds).toBeCloseTo(0.6, 12);
  });

  const crunchTitle =
    'the setting moves the odds: crunch-2021 gives a tenth of today-holds on the bond rounds';
  it(crunchTitle, () => {
    const today = schedule(cal, DEFAULT_POLICY4, undefined).held.get('federal-tax-credits')!;
    const crunch = schedule(cal, DEFAULT_POLICY4, 'crunch-2021').held.get('federal-tax-credits')!;
    expect(days(crunch)).toEqual(days(today));
    expect(today[0].odds).toBe(0.75);
    expect(crunch[0].odds).toBeCloseTo(0.075, 12);
    // The rider's own multiple is 1 in both.
    const rider = schedule(cal, DEFAULT_POLICY4, 'crunch-2021').ridden.get('state-tax-credits')!;
    expect(rider[0].odds).toBe(0.25);
  });

  const cacheTitle =
    'one schedule per document and setting: the same pair returns the same object; ' +
    'a new setting rebuilds';
  it(cacheTitle, () => {
    const a = roundSchedule(DEFAULT_POLICY4, cal, 'crunch-2021');
    expect(roundSchedule(DEFAULT_POLICY4, cal, 'crunch-2021')).toBe(a);
    const b = roundSchedule(DEFAULT_POLICY4, cal, undefined);
    expect(b).not.toBe(a);
    expect(roundSchedule(DEFAULT_POLICY4, cal, undefined)).toBe(b);
  });

  const programmeOfTitle =
    'programmeOf: an added State source u-renew-<pool>-<n> sits under that pool; ' +
    "another under addedState's";
  it(programmeOfTitle, () => {
    const doc = addingState(
      [
        { id: 'u-renew-state-ahsc-1', dollarsPerYear: 1_000_000 },
        { id: 'u-state-1', dollarsPerYear: 1_000_000 }
      ],
      AS_OF + 1
    );
    const s: RoundSchedule = schedule(cal, doc);
    expect([...s.programmeOf]).toEqual([
      ['u-renew-state-ahsc-1', 'state-ahsc'],
      ['u-state-1', 'state-prop-1-2026']
    ]);
    // Each one's label as the document has it (addingState labels a pool by its id).
    expect([...s.labels]).toEqual([
      ['u-renew-state-ahsc-1', 'u-renew-state-ahsc-1'],
      ['u-state-1', 'u-state-1']
    ]);
    expect(schedule().programmeOf.size).toBe(0);
  });

  it('null with no rounds model', () => {
    const none = withoutRounds(fixtureCalibration());
    expect(roundSchedule(DEFAULT_POLICY4, none, undefined)).toBeNull();
    expect(pageFinance(none, undefined)).toBeNull();
    expect(pageFinance(cal, undefined)?.roundSetting).toBe('today-holds');
    expect(pageFinance(cal, 'crunch-2021')?.roundSetting).toBe('crunch-2021');
  });
});
