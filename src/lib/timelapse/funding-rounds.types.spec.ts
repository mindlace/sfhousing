import { describe, expect, it } from 'vitest';
import type { AffordableInFlight, InFlightProject } from '$lib/timelapse/projects';
import type { Day } from '$lib/timelapse/time';
import type {
  AffordableModel,
  Calibration,
  Dollars,
  FundingRecord,
  InitiationModel,
  Provenance,
  RoundProgramme,
  RoundSetting,
  RoundsModel,
  Stage,
  Transition
} from '$lib/timelapse/types';

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

// The real assertion in this file is the type-level `Assert` below, which `npm run check`
// enforces. The runtime `expect` only closes the chain so vitest has an assertion to count.
// Each row is restated literally from the contracts design (C1, C2, D1, K1).

// C1
interface RowAffordableModel {
  transitions: Partial<Record<Exclude<Stage, 'complete' | 'permitIssued'>, Transition>>;
  closingDays: { days: number[]; provenance: Provenance };
  predevelopmentPerHome: { dollars: Dollars; provenance: Provenance };
  acquisitionPerHome: { dollars: Dollars; provenance: Provenance };
  gapPerHome: { dollars: Dollars; provenance: Provenance };
  yearsToConstruction: { years: number; provenance: Provenance };
  call: { minHomes: number; maxHomes: number; homes?: number[]; provenance: Provenance };
  siteDraw: { terms: InitiationModel['terms']; provenance: Provenance } | null;
  own: { perYear: number; homes: number[]; provenance: Provenance };
  phaseGap: { days: number[]; provenance: Provenance };
}

// C2
interface RowRoundProgramme {
  pool: string;
  label: string;
  closes: boolean;
  rides: { on: string; how: 'with' | 'behind' } | null;
  recorded: Day[];
  yearly: { month: number; day: number }[];
  leadDays: number;
  odds: { awarded: number; decided: number };
  caps: { from: Day; dollars: Dollars | null }[];
  startWithin: { days: number; extension: number } | null;
  provenance: Provenance;
}
interface RowRoundSetting {
  id: string;
  label: string;
  line: string;
  multiples: Record<string, number>;
  provenance: Provenance;
}
interface RowRoundsModel {
  programmes: RoundProgramme[];
  addedState: string;
  settings: { default: string; list: RoundSetting[] };
}

// D1
interface RowAffordableInFlight {
  origin: 'call' | 'site' | 'own';
  cityBacked: boolean;
  cityCommitted: Dollars;
  cityPaid: Dollars;
  awarded: string[];
  bondAward: Day | null;
  lost: number;
  site: string | null;
}

// K1
interface RowFundingRecordNew {
  awardedHomesPerYear: number;
  awardedHomesThreeYearRange: [number, number];
  firstTryShare: { awarded: number; first: number };
  ownShare: { homes: number; own: number };
  stateMoneyShare: { awards: number; withState: number };
  pipelineHomes: { homes: number; asOf: string }[];
  monthsSiteToConstruction: { low: number; high: number };
  provenance: Provenance[];
}

type Checks = [
  Assert<Equals<AffordableModel, RowAffordableModel>>,
  Assert<Equals<RoundProgramme, RowRoundProgramme>>,
  Assert<Equals<RoundSetting, RowRoundSetting>>,
  Assert<Equals<RoundsModel, RowRoundsModel>>,
  Assert<Equals<AffordableInFlight, RowAffordableInFlight>>,
  Assert<Equals<Calibration['affordable'], AffordableModel | undefined>>,
  Assert<Equals<Calibration['rounds'], RoundsModel | undefined>>,
  Assert<Equals<InFlightProject['affordable'], AffordableInFlight | undefined>>,
  Assert<Equals<NonNullable<InFlightProject['phases']>[number]['affordable'], boolean | undefined>>,
  Assert<
    Equals<
      Required<
        Omit<FundingRecord, 'federalHomesPerYear' | 'federalHomesThreeYearRange' | 'waitingHomes'>
      >,
      RowFundingRecordNew
    >
  >
];

describe('funding-rounds contract types', () => {
  it('match the interface rows', () => {
    const checks: Checks | null = null;
    expect(checks).toBeNull();
  });
});
