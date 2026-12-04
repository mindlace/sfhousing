/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import miniCalibration from '$lib/sim/world/fixtures/mini-calibration.json';
import {
  FIXTURE_PROVENANCE,
  miniAffordableModel,
  miniFinance,
  miniRoundsModel
} from '$lib/sim/world/fixtures/money-mini';
import { baselineFixture } from '$lib/sim/levers/fixtures/finance';
import { CalibrationFormatError, parseCalibration } from './model';

const FIXTURE_0 = 'e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json';

/**
 * Baseline funding over the mini money pools: the five round pools (federal and state) and two
 * City pools, one grant programme each.
 */
function moneyBaseline(): any {
  const { pools, programmes } = miniFinance(miniCalibration.asOf);
  return {
    pools,
    programmes,
    provenance: Array.from({ length: pools.length + 1 }, () => structuredClone(FIXTURE_PROVENANCE)),
    check: structuredClone(baselineFixture().baselineFunding.check)
  };
}

/** The mini calibration with the mini affordable and rounds models and their baseline pools. */
function withMoney(): any {
  const c: any = structuredClone(miniCalibration);
  c.affordable = miniAffordableModel();
  c.rounds = miniRoundsModel();
  c.baselineFunding = moneyBaseline();
  return c;
}

function pathOf(c: unknown): string {
  try {
    parseCalibration(c);
  } catch (e) {
    expect(e).toBeInstanceOf(CalibrationFormatError);
    return (e as CalibrationFormatError).path;
  }
  throw new Error('expected a CalibrationFormatError');
}

describe('parseCalibration: affordable and rounds', () => {
  it('the fixture calibrations parse to the same object as before', () => {
    const inputs = [
      structuredClone(miniCalibration),
      JSON.parse(readFileSync(FIXTURE_0, 'utf8'))
    ] as any[];
    for (const input of inputs) {
      const parsed = parseCalibration(structuredClone(input)) as any;
      expect('affordable' in parsed).toBe('affordable' in input);
      expect('rounds' in parsed).toBe('rounds' in input);
      const without = structuredClone(input);
      delete without.affordable;
      delete without.rounds;
      const { affordable, rounds, ...rest } = parsed;
      void affordable;
      void rounds;
      expect(rest).toEqual(parseCalibration(without));
    }
  });

  it('parses and returns the mini affordable and rounds', () => {
    const parsed = parseCalibration(withMoney());
    expect(parsed.affordable).toEqual(miniAffordableModel());
    expect(parsed.rounds).toEqual(miniRoundsModel());
  });

  it('accepts call.homes absent, and a list of whole homes ascending, ties kept', () => {
    expect(parseCalibration(withMoney()).affordable!.call.homes).toBeUndefined();
    const c = withMoney();
    c.affordable.call.homes = [20, 60, 60, 120];
    expect(parseCalibration(c).affordable!.call.homes).toEqual([20, 60, 60, 120]);
  });

  it('parses without affordableRoutes or roster', () => {
    const c: any = structuredClone(miniCalibration);
    const { roster, ...baselineFunding } = baselineFixture().baselineFunding as any;
    void roster;
    c.baselineFunding = baselineFunding;
    expect(c.affordableRoutes).toBeUndefined();
    expect(parseCalibration(c).baselineFunding).toBeDefined();
  });

  const P = (i: number) => (c: any) => c.rounds.programmes[i];
  const S = (i: number) => (c: any) => c.rounds.settings.list[i];
  const cases: [string, (c: any) => void, string][] = [
    [
      'settings.default nope',
      (c) => (c.rounds.settings.default = 'nope'),
      'rounds.settings.default'
    ],
    ['addedState city-general', (c) => (c.rounds.addedState = 'city-general'), 'rounds.addedState'],
    [
      'addedState a pool that rides',
      (c) => (c.rounds.addedState = 'state-tax-credits'),
      'rounds.addedState'
    ],
    [
      "programme 1's pool set to programme 0's",
      (c) => (P(1)(c).pool = 'federal-tax-credits'),
      'rounds.programmes[1].pool'
    ],
    ['a rider on nowhere', (c) => (P(3)(c).rides.on = 'nowhere'), 'rounds.programmes[3].rides.on'],
    [
      'state-ahsc behind a rider',
      (c) => {
        const p = P(1)(c);
        Object.assign(p, {
          rides: { on: 'state-tax-credits', how: 'behind' },
          recorded: [],
          yearly: [],
          leadDays: 0,
          caps: [],
          startWithin: null,
          odds: { awarded: 0, decided: 0 }
        });
      },
      'rounds.programmes[1].rides.on'
    ],
    [
      'state-ahsc on its own pool',
      (c) => {
        const p = P(1)(c);
        Object.assign(p, {
          rides: { on: 'state-ahsc', how: 'with' },
          recorded: [],
          yearly: [],
          leadDays: 0,
          caps: [],
          startWithin: null
        });
      },
      'rounds.programmes[1].rides.on'
    ],
    ["rider 3's closes true", (c) => (P(3)(c).closes = true), 'rounds.programmes[3].closes'],
    [
      "rider 3's recorded [30000]",
      (c) => (P(3)(c).recorded = [30000]),
      'rounds.programmes[3].recorded'
    ],
    [
      "rider 3's yearly one entry",
      (c) => (P(3)(c).yearly = [{ month: 3, day: 15 }]),
      'rounds.programmes[3].yearly'
    ],
    [
      "rider 3's caps one entry",
      (c) => (P(3)(c).caps = [{ from: 0, dollars: null }]),
      'rounds.programmes[3].caps'
    ],
    ["rider 3's leadDays 90", (c) => (P(3)(c).leadDays = 90), 'rounds.programmes[3].leadDays'],
    [
      "rider 3's startWithin",
      (c) => (P(3)(c).startWithin = { days: 222, extension: 90 }),
      'rounds.programmes[3].startWithin'
    ],
    [
      'the rider behind at 1 of 2',
      (c) => (P(4)(c).odds = { awarded: 1, decided: 2 }),
      'rounds.programmes[4].odds'
    ],
    [
      "programme 0's odds.decided 0",
      (c) => (P(0)(c).odds = { awarded: 0, decided: 0 }),
      'rounds.programmes[0].odds.decided'
    ],
    [
      "programme 0's odds.awarded 5 over 4",
      (c) => (P(0)(c).odds = { awarded: 5, decided: 4 }),
      'rounds.programmes[0].odds.awarded'
    ],
    [
      "programme 0's odds.awarded 1.5",
      (c) => (P(0)(c).odds.awarded = 1.5),
      'rounds.programmes[0].odds.awarded'
    ],
    [
      "programme 0's yearly month 13",
      (c) => (P(0)(c).yearly[0].month = 13),
      'rounds.programmes[0].yearly[0].month'
    ],
    [
      "programme 0's yearly day 0",
      (c) => (P(0)(c).yearly[0].day = 0),
      'rounds.programmes[0].yearly[0].day'
    ],
    [
      "programme 0's recorded descending",
      (c) => (P(0)(c).recorded = [30100, 30000]),
      'rounds.programmes[0].recorded[1]'
    ],
    [
      "programme 0's caps out of order",
      (c) =>
        (P(0)(c).caps = [
          { from: 100, dollars: 1 },
          { from: 50, dollars: 2 }
        ]),
      'rounds.programmes[0].caps[1].from'
    ],
    ["programme 0's leadDays -1", (c) => (P(0)(c).leadDays = -1), 'rounds.programmes[0].leadDays'],
    [
      "programme 0's caps[0].dollars -1",
      (c) => (P(0)(c).caps[0].dollars = -1),
      'rounds.programmes[0].caps[0].dollars'
    ],
    [
      "setting 1's multiple -0.1",
      (c) => (S(1)(c).multiples = { 'federal-tax-credits': -0.1 }),
      'rounds.settings.list[1].multiples.federal-tax-credits'
    ],
    [
      "setting 1's multiple keyed city-general",
      (c) => (S(1)(c).multiples = { 'city-general': 1 }),
      'rounds.settings.list[1].multiples.city-general'
    ],
    ["setting 1's id Crunch", (c) => (S(1)(c).id = 'Crunch'), 'rounds.settings.list[1].id'],
    [
      "setting 1's id a duplicate",
      (c) => (S(1)(c).id = 'today-holds'),
      'rounds.settings.list[1].id'
    ],
    [
      'a permitIssued table',
      (c) =>
        (c.affordable.transitions.permitIssued = structuredClone(
          c.affordable.transitions.entitled
        )),
      'affordable.transitions.permitIssued'
    ],
    [
      'a complete table',
      (c) =>
        (c.affordable.transitions.complete = structuredClone(c.affordable.transitions.entitled)),
      'affordable.transitions.complete'
    ],
    [
      'call.minHomes above maxHomes',
      (c) => (c.affordable.call.minHomes = 121),
      'affordable.call.minHomes'
    ],
    ['call.minHomes 0', (c) => (c.affordable.call.minHomes = 0), 'affordable.call.minHomes'],
    ['call.homes not a list', (c) => (c.affordable.call.homes = 60), 'affordable.call.homes'],
    ['call.homes[1] 0', (c) => (c.affordable.call.homes = [20, 0]), 'affordable.call.homes[1]'],
    ['call.homes[0] 2.5', (c) => (c.affordable.call.homes = [2.5, 20]), 'affordable.call.homes[0]'],
    [
      'call.homes descending',
      (c) => (c.affordable.call.homes = [60, 20]),
      'affordable.call.homes[1]'
    ],
    ['own.homes[0] 2.5', (c) => (c.affordable.own.homes[0] = 2.5), 'affordable.own.homes[0]'],
    [
      'closingDays.days[0] -1',
      (c) => (c.affordable.closingDays.days[0] = -1),
      'affordable.closingDays.days[0]'
    ],
    [
      'phaseGap.days[0] 1.5',
      (c) => (c.affordable.phaseGap.days[0] = 1.5),
      'affordable.phaseGap.days[0]'
    ],
    [
      'gapPerHome.dollars -1',
      (c) => (c.affordable.gapPerHome.dollars = -1),
      'affordable.gapPerHome.dollars'
    ],
    ['own.perYear -0.5', (c) => (c.affordable.own.perYear = -0.5), 'affordable.own.perYear'],
    ['own.perYear a string', (c) => (c.affordable.own.perYear = '1'), 'affordable.own.perYear'],
    [
      'gapPerHome.provenance with no source',
      (c) => (c.affordable.gapPerHome.provenance.sources = []),
      'affordable.gapPerHome.provenance.sources'
    ],
    ['an unknown key', (c) => (c.affordable.extra = 1), 'affordable.extra']
  ];

  it.each(cases)('%s is refused at its path', (_name, edit, path) => {
    const c = withMoney();
    edit(c);
    expect(pathOf(c)).toBe(path);
  });
});

/** Today's record fields, then every K1 field. */
function k1Record(): any {
  return {
    federalHomesPerYear: 400,
    federalHomesThreeYearRange: [300, 500],
    waitingHomes: [{ homes: 1000, projects: 10, asOf: '2025-06-30' }],
    awardedHomesPerYear: 600,
    awardedHomesThreeYearRange: [450, 750],
    firstTryShare: { awarded: 20, first: 12 },
    ownShare: { homes: 5835, own: 400 },
    stateMoneyShare: { awards: 30, withState: 18 },
    pipelineHomes: [{ homes: 4200, asOf: '2025-06-30' }],
    monthsSiteToConstruction: { low: 36, high: 84 },
    provenance: [structuredClone(FIXTURE_PROVENANCE)]
  };
}

describe("parseCalibration: the funding record's K1 fields", () => {
  const R = 'baselineFunding.check.record';
  function withRecord(r: any): any {
    const c: any = structuredClone(miniCalibration);
    c.baselineFunding = moneyBaseline();
    c.baselineFunding.check.record = r;
    return c;
  }

  it('a record with every K1 field parses', () => {
    const r = k1Record();
    expect(parseCalibration(withRecord(r)).baselineFunding!.check.record).toEqual(k1Record());
  });

  it('a record without K1 fields parses as today', () => {
    const r = k1Record();
    for (const k of Object.keys(r)) {
      if (!['federalHomesPerYear', 'federalHomesThreeYearRange', 'waitingHomes'].includes(k)) {
        if (k !== 'provenance') delete r[k];
      }
    }
    const parsed = parseCalibration(withRecord(r));
    expect(parsed.baselineFunding!.check.record).toEqual(r);
    expect(Object.keys(parsed.baselineFunding!.check.record!)).toEqual([
      'federalHomesPerYear',
      'federalHomesThreeYearRange',
      'waitingHomes',
      'provenance'
    ]);
  });

  const cases: [string, (r: any) => void, string][] = [
    [
      'firstTryShare.first above awarded',
      (r) => (r.firstTryShare.first = 21),
      `${R}.firstTryShare.first`
    ],
    ['ownShare.own above homes', (r) => (r.ownShare.own = 5836), `${R}.ownShare.own`],
    [
      'stateMoneyShare.withState above awards',
      (r) => (r.stateMoneyShare.withState = 31),
      `${R}.stateMoneyShare.withState`
    ],
    [
      'awardedHomesThreeYearRange [5, 2]',
      (r) => (r.awardedHomesThreeYearRange = [5, 2]),
      `${R}.awardedHomesThreeYearRange[1]`
    ],
    ['awardedHomesPerYear -1', (r) => (r.awardedHomesPerYear = -1), `${R}.awardedHomesPerYear`],
    ['a share count 1.5', (r) => (r.firstTryShare.awarded = 1.5), `${R}.firstTryShare.awarded`],
    [
      'pipelineHomes[0].homes -1',
      (r) => (r.pipelineHomes[0].homes = -1),
      `${R}.pipelineHomes[0].homes`
    ],
    ['pipelineHomes[0].asOf 7', (r) => (r.pipelineHomes[0].asOf = 7), `${R}.pipelineHomes[0].asOf`],
    [
      'monthsSiteToConstruction.low above high',
      (r) => (r.monthsSiteToConstruction = { low: 90, high: 84 }),
      `${R}.monthsSiteToConstruction.low`
    ]
  ];

  it.each(cases)('%s is refused at its path', (_name, edit, path) => {
    const r = k1Record();
    edit(r);
    expect(pathOf(withRecord(r))).toBe(path);
  });
});

describe('parseCalibration: affordable and rounds come together (ruling gate-engine-gaps)', () => {
  it('both together parse', () => {
    const parsed = parseCalibration(withMoney());
    expect(parsed.affordable).toEqual(miniAffordableModel());
    expect(parsed.rounds).toEqual(miniRoundsModel());
  });

  it('affordable with no rounds is refused at affordable', () => {
    const c = withMoney();
    delete c.rounds;
    expect(pathOf(c)).toBe('affordable');
  });

  it('rounds with no affordable is refused at rounds', () => {
    const c = withMoney();
    delete c.affordable;
    expect(pathOf(c)).toBe('rounds');
  });
});

describe('parseCalibration: rounds against the baseline pools', () => {
  it('the mini rounds over exactly their baseline pools parse', () => {
    const c = withMoney();
    expect(parseCalibration(c).rounds).toEqual(miniRoundsModel());
  });

  it('a calibration with rounds and no baselineFunding is refused', () => {
    const c = withMoney();
    delete c.baselineFunding;
    expect(pathOf(c)).toBe('rounds.programmes');
  });

  const cases: [string, (c: any) => void][] = [
    [
      'a state baseline pool no programme names',
      (c) => {
        const b = c.baselineFunding;
        const extra = { ...structuredClone(b.pools[1]), id: 'state-extra', label: 'state-extra' };
        b.pools.push(extra);
        b.programmes.push({
          ...structuredClone(b.programmes[1]),
          id: 'state-extra-grant',
          pool: 'state-extra'
        });
        b.provenance.push(structuredClone(FIXTURE_PROVENANCE));
      }
    ],
    [
      'a programme whose pool is not a baseline pool',
      (c) => {
        const b = c.baselineFunding;
        const i = b.pools.findIndex((p: any) => p.id === 'state-ahsc');
        b.pools.splice(i, 1);
        b.programmes = b.programmes.filter((g: any) => g.pool !== 'state-ahsc');
        b.provenance.pop();
      }
    ],
    [
      'a programme whose pool is a goBond pool',
      (c) => {
        const p = c.baselineFunding.pools.find((p: any) => p.id === 'state-ahsc');
        p.kind = 'goBond';
        p.debt = { rate: 0.04, termYears: 30 };
      }
    ]
  ];

  it.each(cases)('%s is refused at rounds.programmes', (_name, edit) => {
    const c = withMoney();
    edit(c);
    expect(pathOf(c)).toBe('rounds.programmes');
  });
});
