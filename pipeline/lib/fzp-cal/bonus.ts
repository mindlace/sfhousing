import type { BonusModel } from '../../../src/lib/sim/choice/types';
import type { PrototypeId } from '../../../src/lib/sim/finance/prototypes';
import type { Provenance } from '../../../src/lib/timelapse/types';
import type { BonusLawFile } from '../../enrichment/bonus-law-schema';
import type { CalInput, CalOutput } from './calibrate';
import type { ChoiceRecord } from './choice-fit';
import { PLANNING_DIRECTOR_BULLETIN_11 } from './provenance';
import { round6 } from './round';
import type { CalProfile } from './types';

export const RESEARCH_NOTE = 'docs/superpowers/research/2026-10-16-fzp-calibration-literature.md';

const PROTOTYPE_IDS: readonly PrototypeId[] = ['A', 'B', 'C', 'D', 'E'];

/**
 * The share a bonus adds to a prototype's homes. Market: the Controller's bonus homes over its
 * base homes, less 1. Affordable: the statute's all-affordable share where it is above the market
 * room; with no statute read, the market room. One provenance for both cohorts: the weaker part
 * sets the tier.
 */
export function roomOf(law: BonusLawFile): {
  room: BonusModel['room'];
  provenance: Provenance;
} {
  const { controller, statute } = law;
  const market = {} as Record<PrototypeId, number>;
  const affordable = {} as Record<PrototypeId, number>;
  for (const id of PROTOTYPE_IDS) {
    const { base, bonus } = controller.prototypes[id];
    market[id] = round6(bonus.homes / base.homes - 1);
    affordable[id] = statute ? Math.max(statute.allAffordableShare, market[id]) : market[id];
  }
  const controllerSource = { label: controller.label, url: controller.url };
  const marketMethod =
    `market room: bonus homes over base homes, less 1, to six decimals, from the base and ` +
    `State Density Bonus prototypes on page ${controller.page} (read ${controller.retrieved})`;
  const provenance: Provenance = statute
    ? {
        tier: 1,
        label: "Density bonus room: the Controller's prototypes and the state statute",
        sources: [
          controllerSource,
          { label: `California Government Code §${statute.section}`, url: statute.url }
        ],
        method:
          `${marketMethod}; affordable room: the larger of the market room and the share ` +
          `${statute.allAffordableShare} for an all-affordable project, Government Code ` +
          `§${statute.section} (effective ${statute.effective}, read ${statute.retrieved}): ` +
          `"${statute.quote}"`
      }
    : {
        tier: 4,
        label:
          "Density bonus room: market from the Controller's prototypes; affordable " +
          'invented: statute not read, affordable room equals the market room',
        sources: [controllerSource],
        method: `${marketMethod}; affordable room: the market room (the statute was not read)`
      };
  return { room: { market, affordable }, provenance };
}

/**
 * Whether a Local Program project may also use the State Density Bonus: true only when the
 * ordinance allows both. With no finding read, false from the research note.
 */
export function stacksOf(law: BonusLawFile): { stacks: boolean; provenance: Provenance } {
  const lp = law.localProgram;
  if (lp)
    return {
      stacks: lp.finding === 'both',
      provenance: {
        tier: 1,
        label:
          `Local Program and the State Density Bonus: ${lp.finding} ` +
          `(Planning Code ${lp.section})`,
        sources: [{ label: `SF Planning Code ${lp.section}`, url: lp.url }],
        method:
          `finding '${lp.finding}' from Planning Code ${lp.section} ` +
          `(read ${lp.retrieved}): "${lp.quote}"`
      }
    };
  return {
    stacks: false,
    provenance: {
      tier: 3,
      label: 'Local Program and the State Density Bonus: alternatives (ordinance not read)',
      sources: [PLANNING_DIRECTOR_BULLETIN_11],
      method:
        `the ordinance was not read at the source; ${RESEARCH_NOTE} records the Local Program ` +
        `as an "alternative to State Density Bonus (not both)"`
    }
  };
}

/** B1: the density bonus. Absent means no start uses a bonus. This stub reads nothing. */
export function fitBonus(
  _raw: unknown,
  _input: CalInput,
  _cal: CalProfile,
  _records: readonly ChoiceRecord[]
): BonusModel | undefined {
  return undefined;
}

export function bonusReport(_out: CalOutput): string[] {
  return [];
}

export function bonusProblems(_out: CalOutput): string[] {
  return [];
}
