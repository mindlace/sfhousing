// Rules 2, 9 and 11 for tiers: the plan world's homes by income tier, filed by calendar month as
// `tierSeries` files them, each funded project split by the programme definitions in force in the
// month of its award (design 3.4).
import { describe, expect, it } from 'vitest';
import { tierContext, tiersOf, type TierCtx } from '$lib/sim/world/score/finance';
import { inclusionaryUnits } from '../../finance';
import type { Schedule } from '$lib/sim/world/input/types';

type Bonus = NonNullable<Schedule['bonus']>;

/** A minimal simulated market schedule of `units` homes, with the bonus record when given. */
function marketSchedule(units: number, bonus?: Bonus): Schedule {
  return {
    projectId: 'sim:bonus',
    origin: 'simulated',
    parcelIds: [],
    pathway: 'ministerial',
    entered: {},
    end: { kind: 'open' },
    revisions: [{ day: 0, units, stories: 6 }],
    existingUnits: 0,
    multiPhase: false,
    phase: null,
    ...(bonus ? { bonus } : {})
  } as unknown as Schedule;
}

const bonusCtx = (): TierCtx => tierContext({ projects: [], finance: undefined });

describe('a density-bonus project', () => {
  it('a 60-home bonus project with base 45 counts the on-site homes of 45 and 15 more above moderate', () => {
    const inc = inclusionaryUnits(45);
    const onSite = inc.veryLow + inc.low + inc.moderate + inc.aboveModerate;
    expect(
      tiersOf(marketSchedule(60, { base: 45, within: { units: 45, stories: 5 } }), bonusCtx())
    ).toEqual({ ...inc, aboveModerate: inc.aboveModerate + 60 - onSite, unrecorded: 0 });
  });

  it("an affordable bonus schedule keeps its programmes' tiers", () => {
    const sc = {
      ...marketSchedule(60, { base: 45, within: { units: 45, stories: 5 } }),
      kind: 'affordable'
    } as Schedule;
    expect(tiersOf(sc, bonusCtx())).toEqual({
      veryLow: 0,
      low: 0,
      moderate: 0,
      aboveModerate: 0,
      unrecorded: 60
    });
  });

  it('a bonus schedule resized below its base counts on its own homes', () => {
    const inc = inclusionaryUnits(40);
    const onSite = inc.veryLow + inc.low + inc.moderate + inc.aboveModerate;
    const sc = marketSchedule(40, { base: 45, within: { units: 45, stories: 5 } });
    expect(tiersOf(sc, bonusCtx())).toEqual({
      ...inc,
      aboveModerate: inc.aboveModerate + 40 - onSite,
      unrecorded: 0
    });
    expect(tiersOf(marketSchedule(40), bonusCtx())).toEqual(tiersOf(sc, bonusCtx()));
  });
});
