import { optionTableOf, type OptionTable } from '../../../src/lib/data/option-table';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import type { TransitNetwork } from '../../../src/lib/data/transit';
import {
  allowedCount,
  capFrom,
  mostHomes,
  optionHomes,
  topHomes
} from '../../../src/lib/sim/choice/choose';
import {
  BUILDING_TYPES,
  type BonusCohort,
  type BonusModel,
  type BuildingType
} from '../../../src/lib/sim/choice/types';
import { PROTOTYPES, type PrototypeId } from '../../../src/lib/sim/finance/prototypes';
import { createLotIndex } from '../../../src/lib/sim/levers/brushes';
import type { Day, Provenance } from '../../../src/lib/timelapse/types';
import { isoOf } from '../../project-records/parse';
import { parseBonusLaw, type BonusLawFile } from '../../enrichment/bonus-law-schema';
import type { CalInput, CalOutput } from './calibrate';
import type { ChoiceRecord } from './choice-fit';
import { bandIndex } from './height-time';
import { PLANNING_DIRECTOR_BULLETIN_11, datasf } from './provenance';
import { round6 } from './round';
import type { CalProfile } from './types';
import { PLANNING_START } from './window';

export const RESEARCH_NOTE = 'docs/superpowers/research/2026-10-16-fzp-calibration-literature.md';

const PROTOTYPE_IDS: readonly PrototypeId[] = ['A', 'B', 'C', 'D', 'E'];

/** Half a mile, as the statute measures it (bonus-fit spec, lots near a major transit stop). */
export const NEAR_TRANSIT_METRES = 805;

/**
 * The network's major transit stops under `intervalMinutes`: a stop on a pattern of any mode but
 * bus, or a bus stop where two or more bus routes each run at least 60 ÷ intervalMinutes peak trips
 * an hour. Each stop once, [lng, lat], in stop order.
 */
export function majorStopPoints(net: TransitNetwork, intervalMinutes: number): [number, number][] {
  const rail = new Set<number>();
  // Peak trips an hour per route at each stop. A route is its operator and route id, never its
  // pattern: two variants or both directions of one route at a stop add up to one route.
  const busTph = new Map<number, Map<string, number>>();
  for (const p of net.patterns) {
    const route = `${p.operatorId}:${p.routeId}`;
    for (const ps of p.stops) {
      if (p.mode !== 'bus') rail.add(ps.stop);
      else {
        const routes = busTph.get(ps.stop) ?? new Map<string, number>();
        routes.set(route, (routes.get(route) ?? 0) + ps.tph);
        busTph.set(ps.stop, routes);
      }
    }
  }
  const minTph = 60 / intervalMinutes;
  const major = new Set(rail);
  for (const [stop, routes] of busTph) {
    let counting = 0;
    // The brushes' 0.1-tph rounding, so 2.9 + 0.1 counts as 3.
    for (const tph of routes.values()) if (Math.round(tph * 10) / 10 >= minTph) counting++;
    if (counting >= 2) major.add(stop);
  }
  return [...major]
    .sort((a, b) => a - b)
    .map((s) => [net.stops[s].lngLat[0], net.stops[s].lngLat[1]]);
}

/**
 * Row i of `parcels` in bit (i mod 8) of byte floor(i ÷ 8); ceil(count ÷ 8) bytes, all 0 with no
 * network.
 */
export function nearTransitBits(
  net: TransitNetwork | null,
  parcels: ScenarioParcels,
  intervalMinutes: number
): Uint8Array {
  const bits = new Uint8Array(Math.ceil(parcels.count / 8));
  if (!net) return bits;
  const rows = createLotIndex(parcels).nearPoints(
    majorStopPoints(net, intervalMinutes),
    NEAR_TRANSIT_METRES
  );
  for (const i of rows) bits[i >> 3] |= 1 << (i & 7);
  return bits;
}

/** Standard base64 with padding, no whitespace. */
export function encodeLotSet(bits: Uint8Array): string {
  return Buffer.from(bits).toString('base64');
}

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
        sources: [controllerSource, { label: statute.section, url: statute.url }],
        method:
          `${marketMethod}; affordable room: the larger of the market room and the share ` +
          `${statute.allAffordableShare} for an all-affordable project, ${statute.section} ` +
          `(effective ${statute.effective}, read ${statute.retrieved}; the statute's text was ` +
          `transcribed by hand from the rendered page): "${statute.quote}"`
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
 * The share a bonus adds to a prototype's story limit: the Controller's bonus stories over its
 * base stories, less 1, tier 1. One story room for both cohorts: the statute's general rule gives
 * no story count, so the affordable cohort takes the Controller's.
 */
export function storyRoomOf(law: BonusLawFile): {
  storyRoom: BonusModel['storyRoom'];
  provenance: Provenance;
} {
  const { controller } = law;
  const storyRoom = {} as Record<PrototypeId, number>;
  for (const id of PROTOTYPE_IDS) {
    const { base, bonus } = controller.prototypes[id];
    storyRoom[id] = round6(bonus.stories / base.stories - 1);
  }
  return {
    storyRoom,
    provenance: {
      tier: 1,
      label: "Density bonus story room: the Controller's prototypes",
      sources: [{ label: controller.label, url: controller.url }],
      method:
        `bonus stories over base stories, less 1, to six decimals, from the base and State ` +
        `Density Bonus prototypes on page ${controller.page} (read ${controller.retrieved}); ` +
        `used for both cohorts: the affordable cohort takes the Controller's, since the ` +
        `statute's general rule gives no story count`
    }
  };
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
        label: `Local Program and the State Density Bonus: ${lp.finding} (${lp.section})`,
        sources: [{ label: lp.section, url: lp.url }],
        method: `finding '${lp.finding}' from ${lp.section} (read ${lp.retrieved}): "${lp.quote}"`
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

/** Where the near-transit set is read: the dataset's transit network and its parcels.bin rows. */
export interface NearTransitPlace {
  transit: TransitNetwork | null;
  parcels: ScenarioParcels;
}

/** What the transit network does not give, word for word the bonus-fit spec's list. */
const NEAR_TRANSIT_NOT_READ =
  'planned stops, ferry terminals, a bus rapid transit station apart from the bus test, an ' +
  "intersection whose two routes stop at separate stops, the statute's measure from any point " +
  "of the development to any point of the stop's property (§65915(o)(3)), and the statute's " +
  'other way in, a very low vehicle travel area';

/**
 * The statute's near-transit rule (B1): the law file's added stories and the lots of `place`
 * within half a mile of a major transit stop. One provenance entry at tier 2, the weaker of its
 * parts' (the stories read at the statute, the set an inference on the network); null at tier 4
 * when the law file has no near-transit rule.
 */
export function nearTransitOf(
  law: BonusLawFile,
  place: NearTransitPlace
): { nearTransit: BonusModel['nearTransit']; provenance: Provenance } {
  const statute = law.statute;
  if (
    !statute ||
    statute.nearTransitStories === undefined ||
    !statute.nearTransitRules ||
    !statute.majorTransitStop ||
    statute.majorStopBusIntervalMinutes === undefined
  )
    return {
      nearTransit: null,
      provenance: {
        tier: 4,
        label: 'not read: the law file has no near-transit rule',
        sources: [],
        method: 'the law file has no near-transit rule, so no start takes one'
      }
    };
  const stories = statute.nearTransitStories;
  const interval = statute.majorStopBusIntervalMinutes;
  const rules = statute.nearTransitRules;
  const definitions = statute.majorTransitStop;
  const lots = encodeLotSet(nearTransitBits(place.transit, place.parcels, interval));
  const network = place.transit
    ? "the dataset's transit network (transit.json)"
    : 'the dataset has no transit network, so the set is empty';
  return {
    nearTransit: { addedStories: stories, lots },
    provenance: {
      tier: 2,
      label:
        "Near-transit rule: the statute's added stories and the lots within half a mile of a " +
        'major transit stop',
      sources: [
        { label: statute.section, url: statute.url },
        ...definitions.map((d) => ({ label: d.section, url: d.url }))
      ],
      method:
        `added stories: ${stories}, the statute's own number, with no maximum control on ` +
        `density, read at the statute (read ${statute.retrieved}): ` +
        rules.map((r) => `${r.section}, "${r.quote}"`).join('; ') +
        `; lots (tier 2, an inference from the statute's definition on the transit network): ` +
        `the lots within ${NEAR_TRANSIT_METRES} metres of a major transit stop, as the transit ` +
        `brushes measure from a lot to a stop, a stop being one on a rail pattern of any kind ` +
        `the network holds or a bus stop served in the peak by two or more bus routes each ` +
        `running at least 60 ÷ ${interval} trips an hour, by the definition at ` +
        definitions.map((d) => `${d.section} (read ${d.retrieved})`).join(', ') +
        `; read from ${network}; the network does not give: ${NEAR_TRANSIT_NOT_READ}`
    }
  };
}

/** Starting band edges on the base: the most homes an in-limit building holds (tier 4, invented). */
export const BONUS_SIZE_EDGES = [9, 49, 999999] as const;

/**
 * The ten record years to asOf's year, not before the planning window's first year: [first, last]
 * calendar years.
 */
export function recordYears(asOf: Day): [number, number] {
  const last = Number(isoOf(asOf).slice(0, 4));
  return [Math.max(Number(PLANNING_START.slice(0, 4)), last - 9), last];
}

export interface BonusRecord {
  /** the base: most homes after the cap among options at or below the limit */
  size: number;
  limit: number;
  stories: number;
  over: boolean;
  /** a gaining option within the limit (after the cap) and a gaining option above it */
  counted: boolean;
  cohort: BonusCohort;
  year: number;
}

/** The records in recordYears(asOf), classified; every one, counted or not. */
export function bonusRecords(records: readonly ChoiceRecord[], asOf: Day): BonusRecord[] {
  const [first, last] = recordYears(asOf);
  const kept = records.filter(
    (r) =>
      r.limit >= 1 && r.stories >= 1 && r.year !== undefined && r.year >= first && r.year <= last
  );
  const t = optionTableOf(
    'bonus-fit',
    kept.map((r) => ({ options: r.options, locationValue: r.locationValue }))
  );
  return kept.map((r, i) => {
    const existing = r.existing ?? 0;
    const size = topHomes(t, i, allowedCount(t, i, r.limit), r.cap ?? null, existing);
    const aboveGains = r.options.some((o) => o.stories > r.limit && o.homes > existing);
    return {
      size,
      limit: r.limit,
      stories: r.stories,
      over: r.stories > r.limit,
      counted: size > existing && aboveGains,
      cohort: r.cohort === 'affordable' ? 'affordable' : 'market',
      year: r.year!
    };
  });
}

/**
 * Merge thin bands on one count series (height-time.ts's rule): a band whose running count, with
 * any carry, reaches `minN` opens a group; a thinner one joins the last group, raising its upTo;
 * with no group yet it carries into the band above. With no group at all, one group of every band.
 */
export function mergeBands(
  counts: readonly number[],
  edges: readonly number[],
  minN: number
): { upTo: number; bands: number[] }[] {
  const groups: { upTo: number; bands: number[] }[] = [];
  let carry: number[] = [];
  for (let b = 0; b < edges.length; b++) {
    const members = [...carry, b];
    if (members.reduce((a, i) => a + counts[i], 0) >= minN) {
      groups.push({ upTo: edges[b], bands: members });
      carry = [];
    } else if (groups.length > 0) {
      const lastGroup = groups[groups.length - 1];
      lastGroup.upTo = edges[b];
      lastGroup.bands.push(...members);
    } else {
      carry = members;
    }
  }
  return groups.length > 0
    ? groups
    : [{ upTo: edges[edges.length - 1], bands: edges.map((_, i) => i) }];
}

export interface BandCount {
  upTo: number;
  n: number;
  over: number;
  share: number;
}

export interface TakeUpFit {
  takeUp: BonusModel['takeUp'];
  provenance: Provenance;
  bands: Record<BonusCohort, BandCount[]>;
  affordableFromMarket: boolean;
}

function bandsOf(records: readonly BonusRecord[], minN: number): BandCount[] {
  const edges = BONUS_SIZE_EDGES;
  const n = edges.map(() => 0);
  const over = edges.map(() => 0);
  for (const r of records) {
    const b = bandIndex(edges, r.size);
    n[b]++;
    if (r.over) over[b]++;
  }
  return mergeBands(n, edges, minN).map((g) => {
    const gn = g.bands.reduce((a, i) => a + n[i], 0);
    const go = g.bands.reduce((a, i) => a + over[i], 0);
    return { upTo: g.upTo, n: gn, over: go, share: gn === 0 ? 0 : round6(go / gn) };
  });
}

const takeUpOfBands = (bands: readonly BandCount[]): { upTo: number[]; share: number[] } => ({
  upTo: bands.map((b) => b.upTo),
  share: bands.map((b) => b.share)
});

/**
 * Take-up by size band and cohort: the share of records whose lot could hold a bonus building
 * that built over their limit. Only counted records enter; `years` is the window the records came
 * from. The affordable cohort takes the market's bands when it has fewer than `minN` records.
 */
export function takeUpOf(
  records: readonly BonusRecord[],
  minN: number,
  years: [number, number]
): TakeUpFit {
  const counted = records.filter((r) => r.counted);
  const market = counted.filter((r) => r.cohort === 'market');
  const affordable = counted.filter((r) => r.cohort === 'affordable');
  const window: [string, string] = [`${years[0]}-01-01`, `${years[1]}-12-31`];
  const sources = [datasf('planningProjects'), datasf('permits')];
  const bandText = (label: string, bands: readonly BandCount[]): string =>
    `${label}: ` + bands.map((b) => `up to ${b.upTo} ${b.over} of ${b.n}`).join(', ');
  const affordableOwn = affordable.length >= minN;
  if (market.length === 0) {
    const none: BandCount[] = [{ upTo: 999999, n: 0, over: 0, share: 0 }];
    const affordableBands = affordableOwn ? bandsOf(affordable, minN) : none;
    return {
      takeUp: { market: takeUpOfBands(none), affordable: takeUpOfBands(affordableBands) },
      provenance: {
        tier: 4,
        label: 'Density bonus take-up: 0 in one band (invented: no records)',
        sources,
        method:
          `no market record in ${window[0]} to ${window[1]} has a gaining option within its ` +
          `limit and one above it, so the market has one band at share 0 (invented); ` +
          (affordableOwn
            ? `the affordable cohort has its own bands from ${affordable.length} counted ` +
              `records (${bandText('affordable', affordableBands)})`
            : `the affordable cohort takes the same band (${affordable.length} counted records, ` +
              `under ${minN})`)
      },
      bands: { market: none, affordable: affordableBands },
      affordableFromMarket: !affordableOwn
    };
  }
  const marketBands = bandsOf(market, minN);
  const affordableFromMarket = !affordableOwn;
  const affordableBands = affordableFromMarket ? marketBands : bandsOf(affordable, minN);
  const method =
    `records first recorded in ${years[0]} to ${years[1]} (record years) whose lot has an option ` +
    `within its base limit that gains a home after the cap and an option above the limit that ` +
    `gains a home; a record is over when its proposed stories exceed its base stories at ` +
    `filing; the share is the records over, out of the records, in each band of the most homes ` +
    `an in-limit building holds; band edges ${BONUS_SIZE_EDGES.join(', ')} (tier 4, invented); ` +
    `a band under ${minN} records joins the band below, the first the one above; ` +
    bandText('market', marketBands) +
    '; ' +
    (affordableFromMarket
      ? `affordable cohort takes the market bands (${affordable.length} counted records, ` +
        `under ${minN})`
      : bandText('affordable', affordableBands)) +
    `; cross-check: the research note (${RESEARCH_NOTE}, section 8) reports more than half of ` +
    `projects of ten or more homes used a density bonus in 2018 to 2021 (tier 3)`;
  return {
    takeUp: { market: takeUpOfBands(marketBands), affordable: takeUpOfBands(affordableBands) },
    provenance: {
      tier: 0,
      label: `SF permits and planning projects ${years[0]}-${years[1]}: density bonus take-up`,
      sources,
      method,
      n: counted.length,
      window
    },
    bands: { market: marketBands, affordable: affordableBands },
    affordableFromMarket
  };
}

export const FIXTURE_TAKE_UP_LABEL =
  "The fixture's take-up: 0 in one band (the mini fixture only; invented)";

/**
 * The model from the records: room, story room and stacks from the law, take-up from the counted
 * records.
 */
export function bonusModelOf(
  law: BonusLawFile,
  records: readonly ChoiceRecord[],
  asOf: Day,
  cal: CalProfile,
  place: NearTransitPlace
): { model: BonusModel; fit: TakeUpFit; counted: BonusRecord[] } {
  const room = roomOf(law);
  const storyRoom = storyRoomOf(law);
  const stacks = stacksOf(law);
  const near = nearTransitOf(law, place);
  const counted = bonusRecords(records, asOf).filter((r) => r.counted);
  const fit = takeUpOf(counted, cal.sizeMinN, recordYears(asOf));
  return {
    model: {
      room: room.room,
      storyRoom: storyRoom.storyRoom,
      takeUp: fit.takeUp,
      localProgramStacks: stacks.stacks,
      nearTransit: near.nearTransit,
      provenance: {
        room: room.provenance,
        storyRoom: storyRoom.provenance,
        takeUp: fit.provenance,
        localProgramStacks: stacks.provenance,
        nearTransit: near.provenance
      }
    },
    fit,
    counted
  };
}

/**
 * The fixture's model: the law's room, story room, stacks and near-transit rule (from the place
 * it is given), a take-up of 0 so the mini fixture's forecasts hold.
 */
export function fixtureBonus(law: BonusLawFile, place: NearTransitPlace): BonusModel {
  const room = roomOf(law);
  const storyRoom = storyRoomOf(law);
  const stacks = stacksOf(law);
  const near = nearTransitOf(law, place);
  const zero = { upTo: [999999], share: [0] };
  return {
    room: room.room,
    storyRoom: storyRoom.storyRoom,
    takeUp: { market: structuredClone(zero), affordable: structuredClone(zero) },
    localProgramStacks: stacks.stacks,
    nearTransit: near.nearTransit,
    provenance: {
      room: room.provenance,
      storyRoom: storyRoom.provenance,
      takeUp: {
        tier: 4,
        label: FIXTURE_TAKE_UP_LABEL,
        sources: [],
        method: 'fixed for the mini fixture so its forecasts are unchanged'
      },
      localProgramStacks: stacks.provenance,
      nearTransit: near.provenance
    }
  };
}

/** What the report prints of the near-transit rule beside the model's own fields. */
export interface NearTransitFigures {
  /** rows in the set, and rows in parcels.bin */
  lots: number;
  of: number;
  /** false when the dataset has no transit network */
  network: boolean;
  rules: { section: string; quote: string }[];
  definitions: { section: string; url: string; retrieved: string; quote: string }[];
}

const nearTransitFigureMap = new WeakMap<BonusModel, NearTransitFigures>();

/** What fitBonus recorded for the model it returned (either profile); undefined otherwise. */
export function nearTransitFigures(model: BonusModel): NearTransitFigures | undefined {
  return nearTransitFigureMap.get(model);
}

function recordNearTransit(model: BonusModel, law: BonusLawFile, place: NearTransitPlace): void {
  const statute = law.statute;
  if (!model.nearTransit || !statute?.nearTransitRules || !statute.majorTransitStop) return;
  let lots = 0;
  for (const byte of Buffer.from(model.nearTransit.lots, 'base64'))
    for (let b = byte; b; b &= b - 1) lots++;
  nearTransitFigureMap.set(model, {
    lots,
    of: place.parcels.count,
    network: place.transit !== null,
    rules: statute.nearTransitRules.map((r) => ({ section: r.section, quote: r.quote })),
    definitions: statute.majorTransitStop.map((d) => ({ ...d }))
  });
}

/** B1: the density bonus. Absent means no start uses a bonus. */
export function fitBonus(
  raw: unknown,
  input: CalInput,
  cal: CalProfile,
  records: readonly ChoiceRecord[]
): BonusModel | undefined {
  if (raw === undefined) return undefined;
  const law = parseBonusLaw(raw);
  const place: NearTransitPlace = { transit: input.transit ?? null, parcels: input.parcels };
  if (cal.name === 'fixture') {
    const model = fixtureBonus(law, place);
    recordNearTransit(model, law, place);
    return model;
  }
  const { model, fit, counted } = bonusModelOf(law, records, input.asOf, cal, place);
  recordNearTransit(model, law, place);
  const lp = law.localProgram;
  diagnostics.set(model, {
    bands: fit.bands,
    affordableFromMarket: fit.affordableFromMarket,
    localProgram: lp ? { section: lp.section, quote: lp.quote } : null,
    fiveYears: fiveYearShares(counted),
    localProgramGain: localProgramGain(input.parcels, input.options, model.room.market)
  });
  return model;
}

export interface BonusDiagnostics {
  bands: Record<BonusCohort, BandCount[]>;
  affordableFromMarket: boolean;
  /** null when the ordinance was not read */
  localProgram: { section: string; quote: string } | null;
  fiveYears: { from: number; to: number; n: number; over: number; share: number }[];
  localProgramGain: number;
}

const diagnostics = new WeakMap<BonusModel, BonusDiagnostics>();

/** The figures fitBonus recorded for the model it returned; undefined for any other object. */
export function bonusDiagnostics(model: BonusModel): BonusDiagnostics | undefined {
  return diagnostics.get(model);
}

const C_STORIES = PROTOTYPES.find((p) => p.id === 'C')!.stories;

/**
 * E for Type V under 25 homes, A other V, B III, C Type I to the C prototype's stories, D above.
 * Repeats pricing.ts's private fixedAnchor type rule by design (a report-only count), but takes
 * C's stories from PROTOTYPES rather than the price step's anchors.C.stories.
 */
export function basePrototypeId(type: BuildingType, homes: number, stories: number): PrototypeId {
  if (type === 'V') return homes < 25 ? 'E' : 'A';
  if (type === 'III') return 'B';
  return stories <= C_STORIES ? 'C' : 'D';
}

/**
 * Local Program lots where the bonus would allow more homes than the envelope: the base is the
 * option with the most homes at the base stories after the base cap; its bonus cap,
 * round(base × (1 + room)), is counted when above the most homes at the envelope's stories with
 * no cap (Local Program lots have none). A lot with no gaining base option is skipped.
 */
export function localProgramGain(
  parcels: Pick<
    ScenarioParcels,
    'count' | 'localProgram' | 'baseStories' | 'envelopeStories' | 'baseCap' | 'existingUnits'
  >,
  options: OptionTable,
  room: Record<PrototypeId, number>
): number {
  let gain = 0;
  for (let i = 0; i < parcels.count; i++) {
    if (parcels.localProgram[i] !== 1) continue;
    const existing = parcels.existingUnits[i];
    const cap = capFrom(parcels.baseCap[i]);
    const k = mostHomes(
      options,
      i,
      allowedCount(options, i, parcels.baseStories[i]),
      cap,
      existing
    );
    if (k < 0) continue;
    const j = options.offset[i] + k;
    const base = optionHomes(options, j, cap, existing);
    const id = basePrototypeId(
      BUILDING_TYPES[options.type[j]],
      options.homes[j],
      options.stories[j]
    );
    const bonusCap = Math.round(base * (1 + room[id]));
    const envelopeN = allowedCount(options, i, parcels.envelopeStories[i]);
    if (bonusCap > topHomes(options, i, envelopeN, null, existing)) gain++;
  }
  return gain;
}

/** The share over the limit by five-year band of first record year (2015–2019, …), bands with records. */
export function fiveYearShares(counted: readonly BonusRecord[]): BonusDiagnostics['fiveYears'] {
  const byFrom = new Map<number, { n: number; over: number }>();
  for (const r of counted) {
    const from = 2015 + 5 * Math.floor((r.year - 2015) / 5);
    const b = byFrom.get(from) ?? { n: 0, over: 0 };
    b.n++;
    if (r.over) b.over++;
    byFrom.set(from, b);
  }
  return [...byFrom.entries()]
    .sort(([a], [b]) => a - b)
    .map(([from, { n, over }]) => ({ from, to: from + 4, n, over, share: round6(over / n) }));
}

/** The near-transit lines: the rule, the definition, the lots in the set and the method. */
function nearTransitLines(model: BonusModel): string[] {
  const near = model.nearTransit;
  if (!near) return ['No near-transit rule: the law file has no nearTransitStories.'];
  const stories =
    `Added stories: ${near.addedStories}, and no density cap, ` +
    'for an all-affordable bonus on those lots.';
  const f = nearTransitFigures(model);
  if (!f) return [stories];
  const p = model.provenance.nearTransit;
  const count = f.network
    ? `Lots within ${NEAR_TRANSIT_METRES} metres of a major transit stop: ${f.lots} of ` +
      `${f.of} (${f.of ? Math.round((100 * f.lots) / f.of) : 0}%).`
    : 'No transit network: the near-transit set is empty.';
  return [
    `Near a major transit stop, for an all-affordable bonus (tier ${p.tier}: ${p.label}):`,
    '',
    ...f.rules.map((r) => `- ${r.section}: "${r.quote}"`),
    '',
    stories,
    '',
    ...f.definitions.map((d) => `- ${d.section} (${d.url}, read ${d.retrieved}): "${d.quote}"`),
    '',
    count,
    '',
    `Method: ${p.method}`
  ];
}

/**
 * The calibration report's lines on building over the limit (report.ts writes the heading): the
 * model's room, Local Program finding and take-up, then the counts fitBonus recorded, or one line
 * saying they are not available.
 */
export function bonusReport(out: CalOutput): string[] {
  const model = out.calibration?.bonus;
  if (!model) return ['No bonus model was written.'];
  const { room, storyRoom, takeUp, localProgramStacks, provenance } = model;
  const lines = [
    `Room by prototype (tier ${provenance.room.tier}: ${provenance.room.label}):`,
    `Story room (tier ${provenance.storyRoom.tier}: ${provenance.storyRoom.label}), ` +
      'both cohorts.',
    '',
    '| Prototype | Market | Affordable | Story room |',
    '| --- | --- | --- | --- |',
    ...PROTOTYPE_IDS.map(
      (id) => `| ${id} | ${room.market[id]} | ${room.affordable[id]} | ${storyRoom[id]} |`
    ),
    '',
    `Local Program and the State Density Bonus stack: ${localProgramStacks} ` +
      `(tier ${provenance.localProgramStacks.tier}): ${provenance.localProgramStacks.method}`,
    '',
    ...nearTransitLines(model),
    '',
    `Take-up by size band (tier ${provenance.takeUp.tier}: ${provenance.takeUp.label}):`,
    '',
    '| Cohort | Up to | Share |',
    '| --- | --- | --- |',
    ...(['market', 'affordable'] as const).flatMap((cohort) =>
      takeUp[cohort].upTo.map((u, b) => `| ${cohort} | ${u} | ${takeUp[cohort].share[b]} |`)
    )
  ];
  const d = bonusDiagnostics(model);
  if (!d) return [...lines, '', 'The record counts are not available for this model.'];
  for (const cohort of ['market', 'affordable'] as const) {
    lines.push(
      '',
      `Counted ${cohort} records by size band:`,
      '',
      '| Up to | Records | Over | Share |',
      '| --- | --- | --- | --- |',
      ...d.bands[cohort].map((b) => `| ${b.upTo} | ${b.n} | ${b.over} | ${b.share} |`)
    );
  }
  lines.push(
    '',
    d.affordableFromMarket
      ? "The affordable cohort takes the market's bands (too few records)."
      : 'The affordable cohort has its own bands.',
    '',
    'Share over the limit by five-year band of first record year:',
    '',
    '| Years | Records | Over | Share |',
    '| --- | --- | --- | --- |',
    ...d.fiveYears.map((b) => `| ${b.from}–${b.to} | ${b.n} | ${b.over} | ${b.share} |`),
    '',
    `Local Program lots where the bonus allows more: ${d.localProgramGain}`
  );
  return lines;
}

/** B1's ranges, and that a live build's take-up has a band above 0. */
export function bonusProblems(out: CalOutput): string[] {
  const bonus = out.calibration?.bonus;
  if (!bonus) return [];
  const problems: string[] = [];
  for (const id of PROTOTYPE_IDS) {
    const v = bonus.storyRoom[id];
    if (!(v >= 0 && v <= 4))
      problems.push(`bonus: the story room for prototype ${id} is ${v}, outside 0 to 4`);
  }
  for (const cohort of ['market', 'affordable'] as const) {
    for (const id of PROTOTYPE_IDS) {
      const v = bonus.room[cohort][id];
      if (!(v >= 0 && v <= 4))
        problems.push(`bonus: the ${cohort} room for prototype ${id} is ${v}, outside 0 to 4`);
    }
    const { upTo, share } = bonus.takeUp[cohort];
    if (upTo.length !== share.length)
      problems.push(
        `bonus: the ${cohort} take-up has ${upTo.length} edges and ${share.length} shares`
      );
    if (share.some((v) => !(v >= 0 && v <= 1)))
      problems.push(`bonus: a ${cohort} take-up share is outside 0 to 1`);
    if (upTo.some((v, i) => i > 0 && v <= upTo[i - 1]) || upTo[upTo.length - 1] !== 999999)
      problems.push(`bonus: the ${cohort} take-up edges must rise and end at 999999`);
  }
  if (
    bonus.provenance.takeUp.label !== FIXTURE_TAKE_UP_LABEL &&
    bonus.takeUp.market.share.every((v) => v === 0)
  )
    problems.push('bonus: the live take-up has no band above 0');
  return problems;
}
