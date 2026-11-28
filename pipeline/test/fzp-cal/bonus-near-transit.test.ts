// Major transit stops and the lots within half a mile of one (bonus-fit spec, lots near a major
// transit stop).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bonusReport,
  encodeLotSet,
  fitBonus,
  majorStopPoints,
  nearTransitBits,
  nearTransitOf,
  type NearTransitPlace
} from '../../lib/fzp-cal/bonus';
import type { CalInput, CalOutput } from '../../lib/fzp-cal/calibrate';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { parseBonusLaw, type BonusLawFile } from '../../enrichment/bonus-law-schema';
import { isoToDay } from '../../project-records/multiphase';
import type { BonusModel } from '../../../src/lib/sim/choice/types';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import type { ModeId, Pattern, TransitNetwork } from '../../../src/lib/data/transit';
import { LAT0, LNG0, M_PER_DEG_LNG } from '../../../src/lib/plan/geometry';

const BONUS_LAW_PATH = resolve(import.meta.dirname, '../../enrichment/bonus-law.json');

/** Row i east of the origin by metres[i]. */
function lotsAt(metres: number[]): ScenarioParcels {
  const labelPoint = new Float64Array(2 * metres.length);
  metres.forEach((m, i) => {
    labelPoint[2 * i] = LNG0 + m / M_PER_DEG_LNG;
    labelPoint[2 * i + 1] = LAT0;
  });
  return { count: metres.length, labelPoint } as unknown as ScenarioParcels;
}

function pattern(
  mode: ModeId,
  operatorId: string,
  routeId: string,
  stops: [number, number][]
): Pattern {
  return {
    id: `${operatorId}:${routeId}:${mode}`,
    operatorId,
    routeId,
    routeName: routeId,
    mode,
    direction: 0,
    vehicle: 'v',
    cars: 1,
    stops: stops.map(([stop, tph]) => ({ stop, tph, tpd: tph * 18 }))
  };
}

const bus = (operatorId: string, routeId: string, tph: number): Pattern =>
  pattern('bus', operatorId, routeId, [[0, tph]]);

/** Stop 0 at the origin, stop 1 ten kilometres north of it. */
function network(patterns: Pattern[]): TransitNetwork {
  return {
    peak: { start: '07:00', end: '09:00' },
    operators: [],
    vehicles: { v: { label: 'v', seats: null, capacity: 60 } },
    stops: [
      { id: 's:0', name: 'zero', lngLat: [LNG0, LAT0], stationId: null, placeId: 's:0' },
      { id: 's:1', name: 'one', lngLat: [LNG0, LAT0 + 0.09], stationId: null, placeId: 's:1' }
    ],
    patterns
  };
}

/** The rows a base64 bit set holds: row i in bit (i mod 8) of byte floor(i ÷ 8). */
function rowsOf(s: string): number[] {
  const bytes = Buffer.from(s, 'base64');
  const rows: number[] = [];
  for (let i = 0; i < bytes.length * 8; i++) if ((bytes[i >> 3] >> (i & 7)) & 1) rows.push(i);
  return rows;
}

describe('near-transit lots', () => {
  it('a lot 800 metres from a metro stop is in the set and one 810 metres away is not', () => {
    const net = network([pattern('light-rail', 'metro', 'K', [[0, 4]])]);
    expect(rowsOf(encodeLotSet(nearTransitBits(net, lotsAt([800, 810]), 20)))).toEqual([0]);
  });
  it('two bus routes at three trips an hour each make a major stop at 20 minutes', () =>
    expect(majorStopPoints(network([bus('muni', '1', 3), bus('muni', '2', 3)]), 20)).toHaveLength(
      1
    ));
  it('two bus routes at two trips an hour each do not', () =>
    expect(majorStopPoints(network([bus('muni', '1', 2), bus('muni', '2', 2)]), 20)).toHaveLength(
      0
    ));
  it('one bus route at eight trips an hour does not', () =>
    expect(majorStopPoints(network([bus('muni', '1', 8)]), 20)).toHaveLength(0));
  it('a stop on a streetcar pattern counts, and one on a cable car pattern', () => {
    expect(
      majorStopPoints(network([pattern('streetcar', 'muni', 'F', [[0, 1]])]), 20)
    ).toHaveLength(1);
    expect(
      majorStopPoints(network([pattern('cable-car', 'muni', 'PH', [[0, 1]])]), 20)
    ).toHaveLength(1);
  });
  it('the interval is the argument: at 30 minutes two routes at two trips count', () =>
    expect(majorStopPoints(network([bus('muni', '1', 2), bus('muni', '2', 2)]), 30)).toHaveLength(
      1
    ));
  // review focus 3
  it('two patterns of one route at two trips an hour each are one route at four', () => {
    expect(
      majorStopPoints(network([bus('muni', '1', 2), bus('muni', '1', 2), bus('muni', '2', 3)]), 20)
    ).toHaveLength(1);
    expect(majorStopPoints(network([bus('muni', '1', 2), bus('muni', '1', 2)]), 20)).toHaveLength(
      0
    );
  });
  it('routes are told apart by operator as well as route', () =>
    expect(majorStopPoints(network([bus('muni', '1', 3), bus('ac', '1', 3)]), 20)).toHaveLength(1));
  it('each major stop once, as [lng, lat], in stop order', () =>
    expect(
      majorStopPoints(
        network([
          pattern('light-rail', 'muni', 'N', [
            [1, 4],
            [0, 4]
          ]),
          pattern('heavy-rail', 'bart', 'Y', [[0, 4]])
        ]),
        20
      )
    ).toEqual([
      [LNG0, LAT0],
      [LNG0, LAT0 + 0.09]
    ]));
  it('no network gives an empty set of ceil(count ÷ 8) bytes', () => {
    const bits = nearTransitBits(null, lotsAt(Array(20).fill(0)), 20);
    expect(bits).toHaveLength(3);
    expect([...bits].every((b) => b === 0)).toBe(true);
  });
  it('the bit set decodes to the same lots', () => {
    expect(encodeLotSet(Uint8Array.of(0b10000001, 0b00100001))).toBe('gSE=');
    expect(rowsOf('gSE=')).toEqual([0, 7, 8, 13]);
    const metres = Array.from({ length: 20 }, (_, i) => ([0, 7, 8, 13].includes(i) ? 100 : 5000));
    const net = network([pattern('light-rail', 'muni', 'N', [[0, 4]])]);
    expect(rowsOf(encodeLotSet(nearTransitBits(net, lotsAt(metres), 20)))).toEqual([0, 7, 8, 13]);
  });
  // review focus 5
  it('the encoding of 160,000 lots is 20,000 bytes in 26,668 characters, no whitespace', () => {
    const s = encodeLotSet(new Uint8Array(20000));
    expect(s).toHaveLength(26668);
    expect(s).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- the raw file, edited per test */
const rawShipped = (): any => JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8'));
const shipped = (): BonusLawFile => parseBonusLaw(rawShipped());

/** The law with none of the statute block's four near-transit fields. */
function withoutNearTransit(law: BonusLawFile): BonusLawFile {
  const out = structuredClone(law);
  delete out.statute!.nearTransitRules;
  delete out.statute!.nearTransitStories;
  delete out.statute!.majorTransitStop;
  delete out.statute!.majorStopBusIntervalMinutes;
  return out;
}

const metroNet = network([pattern('light-rail', 'metro', 'K', [[0, 4]])]);
const twoSlowRoutes = network([bus('muni', '1', 2), bus('muni', '2', 2)]);
const place = (net: TransitNetwork | null): NearTransitPlace => ({
  transit: net,
  parcels: lotsAt([100, 5000])
});
const input = {
  asOf: isoToDay('2026-06-30'),
  parcels: lotsAt([]),
  options: { rows: 0 }
} as unknown as CalInput;

describe('the near-transit rule in the bonus model', () => {
  it('the shipped file gives addedStories 3 with the entry at tier 2', () => {
    const r = nearTransitOf(shipped(), place(metroNet));
    expect(r.nearTransit!.addedStories).toBe(3);
    expect(r.provenance.tier).toBe(2);
    expect(rowsOf(r.nearTransit!.lots)).toEqual([0]);
  });
  it("the entry's method says the added stories are the statute's own number and names what the network does not give", () => {
    const { method } = nearTransitOf(shipped(), place(metroNet)).provenance;
    for (const words of [
      "statute's own number",
      'planned',
      'ferry',
      'bus rapid transit',
      'an intersection whose two routes stop at separate stops',
      '§65915(o)(3)',
      'very low vehicle travel'
    ])
      expect(method).toContain(words);
    // the bonus-fit spec's list, word for word
    expect(method).toContain(
      'planned stops, ferry terminals, a bus rapid transit station apart from the bus test, an ' +
        "intersection whose two routes stop at separate stops, the statute's measure from any " +
        "point of the development to any point of the stop's property (§65915(o)(3)), and the " +
        "statute's other way in, a very low vehicle travel area"
    );
  });
  it('a file with none of the four near-transit fields gives nearTransit null with the entry at tier 4', () => {
    const r = nearTransitOf(withoutNearTransit(shipped()), place(metroNet));
    expect(r.nearTransit).toBeNull();
    expect(r.provenance.tier).toBe(4);
    expect(r.provenance.label).toBe('not read: the law file has no near-transit rule');
  });
  it('a file without a statute block gives nearTransit null with the entry at tier 4', () => {
    const r = nearTransitOf({ ...shipped(), statute: undefined }, place(metroNet));
    expect(r.nearTransit).toBeNull();
    expect(r.provenance.tier).toBe(4);
  });
  it('a dataset with no network gives the rule with an empty set', () => {
    const r = nearTransitOf(shipped(), place(null));
    expect(r.nearTransit!.addedStories).toBe(3);
    expect(rowsOf(r.nearTransit!.lots)).toEqual([]);
  });
  it('the fixture profile writes the rule from the place it is given', () =>
    expect(
      fitBonus(
        rawShipped(),
        { ...input, transit: metroNet, parcels: lotsAt([100, 5000]) },
        FIXTURE_CAL,
        []
      )!.nearTransit
    ).toEqual({ addedStories: 3, lots: encodeLotSet(Uint8Array.of(1)) }));
  it('fitBonus reads the interval from the law file', () => {
    // two bus routes at two trips an hour: a major stop at 30 minutes, not at 20
    const law = rawShipped();
    law.statute.majorStopBusIntervalMinutes = 30;
    const at = (raw: unknown) =>
      rowsOf(
        fitBonus(
          raw,
          { ...input, transit: twoSlowRoutes, parcels: lotsAt([100]) },
          FIXTURE_CAL,
          []
        )!.nearTransit!.lots
      );
    expect(at(rawShipped())).toEqual([]);
    expect(at(law)).toEqual([0]);
  });
});

const outOf = (bonus: BonusModel): CalOutput =>
  ({ calibration: { bonus } }) as unknown as CalOutput;
const handBuilt = (nearTransit: BonusModel['nearTransit']): BonusModel => ({
  ...structuredClone(
    fitBonus(
      rawShipped(),
      { ...input, transit: metroNet, parcels: lotsAt([100]) },
      FIXTURE_CAL,
      []
    )!
  ),
  nearTransit
});

describe('the near-transit lines of the report', () => {
  it('print the count and share of lots in the set beside the quotes and the method', () => {
    const lots = lotsAt([100, 5000, 5000, 5000]);
    const model = fitBonus(
      rawShipped(),
      { ...input, transit: metroNet, parcels: lots },
      FIXTURE_CAL,
      []
    )!;
    const text = bonusReport(outOf(model)).join('\n');
    expect(text).toContain('Lots within 805 metres of a major transit stop: 1 of 4 (25%)');
    expect(text).toContain(
      'Added stories: 3, and no density cap, for an all-affordable bonus on those lots.'
    );
    for (const s of [
      '§65915(f)(3)(D)(ii)',
      '§65915(d)(2)(D)',
      '§65915(o)(3)',
      '§65915(o)(5)',
      '§21155(b)',
      '§21064.3'
    ])
      expect(text).toContain(s);
    expect(text).toContain(model.provenance.nearTransit.method);
    expect(text).not.toContain('Not modelled');
  });
  it('a dataset with no network says the set is empty', () => {
    const lots = lotsAt([100]);
    const model = fitBonus(
      rawShipped(),
      { ...input, transit: null, parcels: lots },
      FIXTURE_CAL,
      []
    )!;
    expect(bonusReport(outOf(model))).toContain(
      'No transit network: the near-transit set is empty.'
    );
  });
  it('a law file with no near-transit rule says so', () => {
    const law = rawShipped();
    delete law.statute.nearTransitRules;
    delete law.statute.nearTransitStories;
    delete law.statute.majorTransitStop;
    delete law.statute.majorStopBusIntervalMinutes;
    const model = fitBonus(
      law,
      { ...input, transit: metroNet, parcels: lotsAt([100]) },
      FIXTURE_CAL,
      []
    )!;
    expect(bonusReport(outOf(model))).toContain(
      'No near-transit rule: the law file has no nearTransitStories.'
    );
  });
  it('a hand-built model prints its added stories and the one counts-not-available line', () => {
    const text = bonusReport(outOf(handBuilt({ addedStories: 3, lots: 'gSE=' }))).join('\n');
    expect(text).toContain(
      'Added stories: 3, and no density cap, for an all-affordable bonus on those lots.'
    );
    expect(text).toContain('The record counts are not available for this model.');
  });
});
