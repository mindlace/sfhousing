// A bonus model and input helpers for tests of the density bonus. Test code only.
import type { BonusCohort, BonusModel } from '$lib/sim/choice/types';
import type { PrototypeId } from '$lib/sim/finance/prototypes';
import type { Provenance } from '$lib/timelapse/types';
import type { SimInput } from '../input/types';

const provenance: Provenance = {
  tier: 4,
  label: 'test fixture, invented',
  sources: [],
  method: 'invented for tests'
};

const PROTOTYPES: PrototypeId[] = ['A', 'B', 'C', 'D', 'E'];

/** The story room by prototype when no `storyRoom` is given. */
const STORY_ROOM: Record<PrototypeId, number> = {
  A: 0.4,
  B: 0.375,
  C: 0.384615,
  D: 0.333333,
  E: 0.5
};

function roomOf(share: (id: PrototypeId) => number): Record<PrototypeId, number> {
  const out = {} as Record<PrototypeId, number>;
  for (const id of PROTOTYPES) out[id] = share(id);
  return out;
}

/** base64 of the bit set over `count` rows holding `rows` (bit i mod 8 of byte floor(i ÷ 8)). */
export function lotSetOf(rows: readonly number[], count: number): string {
  const bytes = new Uint8Array(Math.ceil(count / 8));
  for (const i of rows) bytes[i >> 3] |= 1 << (i & 7);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * A bonus model: room a third for A to D and a half for E in both cohorts (`affordableRoom`
 * replaces the affordable cohort's every prototype); story room `storyRoom` for every prototype
 * (default A 0.4, B 0.375, C 0.384615, D 0.333333, E 0.5); one band with share `takeUp`
 * (default 0), the affordable band's `affordableTakeUp ?? takeUp`; `nearTransit` the rule's added
 * stories over a set of `count` rows holding `rows` (absent or null: no near-transit rule).
 */
export function bonusModel(
  o: {
    takeUp?: number;
    affordableTakeUp?: number;
    localProgramStacks?: boolean;
    affordableRoom?: number;
    storyRoom?: number;
    nearTransit?: { addedStories: number; rows: readonly number[]; count: number } | null;
  } = {}
): BonusModel {
  const takeUp = o.takeUp ?? 0;
  const standard = (id: PrototypeId) => (id === 'E' ? 1 / 2 : 1 / 3);
  const band = (share: number) => ({ upTo: [999999], share: [share] });
  const cohorts: Record<BonusCohort, { upTo: number[]; share: number[] }> = {
    market: band(takeUp),
    affordable: band(o.affordableTakeUp ?? takeUp)
  };
  return {
    room: {
      market: roomOf(standard),
      affordable: roomOf((id) => o.affordableRoom ?? standard(id))
    },
    storyRoom: roomOf((id) => o.storyRoom ?? STORY_ROOM[id]),
    takeUp: cohorts,
    localProgramStacks: o.localProgramStacks ?? false,
    nearTransit: o.nearTransit
      ? {
          addedStories: o.nearTransit.addedStories,
          lots: lotSetOf(o.nearTransit.rows, o.nearTransit.count)
        }
      : null,
    provenance: {
      room: provenance,
      storyRoom: provenance,
      takeUp: provenance,
      localProgramStacks: provenance,
      nearTransit: provenance
    }
  };
}

/** A new input whose calibration carries `m`. */
export function withBonus(input: SimInput, m: BonusModel | undefined): SimInput {
  return { ...input, calibration: { ...input.calibration, bonus: m } };
}

/** A new input whose parcels have a copied `envelopeStories` with `lot` at `stories`. */
export function limitedTo(input: SimInput, lot: number, stories: number): SimInput {
  const envelopeStories = input.parcels.envelopeStories.slice();
  envelopeStories[lot] = stories;
  return { ...input, parcels: { ...input.parcels, envelopeStories } };
}
