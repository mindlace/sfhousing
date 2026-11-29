/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import miniCalibration from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniAffordableModel, miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import { baselineFixture } from '$lib/sim/levers/fixtures/finance';
import { CalibrationFormatError, parseCalibration } from './model';

const FIXTURE_0 = 'e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json';

/** The mini calibration with the mini affordable and rounds models. */
function withMoney(): any {
  const c: any = structuredClone(miniCalibration);
  c.affordable = miniAffordableModel();
  c.rounds = miniRoundsModel();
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
      expect('affordable' in parsed).toBe(false);
      expect('rounds' in parsed).toBe(false);
      const without = structuredClone(input);
      delete without.affordable;
      delete without.rounds;
      expect(parsed).toEqual(parseCalibration(without));
    }
  });

  it('parses and returns the mini affordable and rounds', () => {
    const parsed = parseCalibration(withMoney());
    expect(parsed.affordable).toEqual(miniAffordableModel());
    expect(parsed.rounds).toEqual(miniRoundsModel());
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
