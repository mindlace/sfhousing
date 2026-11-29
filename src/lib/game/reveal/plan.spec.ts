import { describe, expect, it } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration } from '$lib/timelapse/types';
import { DEFAULT_POLICY4, type SimPolicy4 } from '$lib/timeline/policy4';
import { offerThrough } from '../offer';
import { rewardCards, type RewardCard } from '../reward-cards';
import { NEW_GAME, type GameState } from '../state';
import {
  addedRows,
  focusAfter,
  landingsOf,
  runLanding,
  type Landing,
  type LandingDeps
} from './plan';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal: Calibration = {
  ...miniCal,
  asOf: FIXTURE_AS_OF,
  market: miniMarket(),
  baselineFunding: baselineFixture(FIXTURE_AS_OF).baselineFunding
};
const calNoFunding: Calibration = { ...cal, market: undefined, baselineFunding: undefined };
const at = (round: number, finished = false): GameState => ({
  ...NEW_GAME,
  phase: 'runs',
  round,
  finished
});

const before = offerThrough(DEFAULT_POLICY4, 2, cal);
const after = offerThrough(before, 3, cal);
const cards = rewardCards(at(2), at(3), cal);

describe('addedRows', () => {
  it('lists the ids only in after, with their kind', () => {
    expect([...addedRows(before, after)]).toEqual([
      ['transit-bus', 'zoning'],
      ['revolving-fund', 'money'],
      ['federal-support', 'money']
    ]);
  });
});

describe('landingsOf', () => {
  it('lands in the timeline order, each card on its first added row', () => {
    expect(landingsOf(cards, before, after).map((l) => [l.card.key, l.target])).toEqual([
      ['transit-bus', { kind: 'zoning', policyIds: ['transit-bus'] }],
      ['revolving-fund', { kind: 'money', policyIds: ['revolving-fund'] }],
      ['federal-support', { kind: 'money', policyIds: ['federal-support'] }]
    ]);
  });

  it('an entry that added several rows lands on the first and withholds all', () => {
    const base = offerThrough(DEFAULT_POLICY4, 1, cal);
    const bond = base.kinds.money[0];
    const twin = { ...bond, id: `${bond.id}-2` };
    const bigger: SimPolicy4 = {
      ...base,
      kinds: { ...base.kinds, money: [...base.kinds.money, twin] }
    };
    const without: SimPolicy4 = { ...base, kinds: { ...base.kinds, money: [] } };
    const bondCard = rewardCards(at(0), at(1), cal).find((c) => c.kind === 'money')!;
    expect(landingsOf([bondCard], without, bigger)[0].target).toEqual({
      kind: 'money',
      policyIds: [bond.id, twin.id]
    });
  });

  it('a card whose preset made no row has no target and comes last', () => {
    const none = DEFAULT_POLICY4;
    const some = offerThrough(none, 1, calNoFunding);
    const all = rewardCards(at(0), at(1), cal);
    const result = landingsOf([all[2], all[0], all[1]], none, some);
    expect(some.kinds.money).toHaveLength(0);
    expect(result.map((l) => l.card.key)).toEqual([all[0].key, all[1].key, all[2].key]);
    expect(result[2].target).toBeNull();
  });
});

describe('focusAfter', () => {
  const landings = landingsOf(cards, before, after);
  const everyPolicy = rewardCards(at(4), at(4, true), cal)[0];

  it('from md the last landed New (where the eye is), below md the first landed kind, else the goal', () => {
    const rowless = { card: everyPolicy, target: null };
    expect(focusAfter([...landings, rowless], true)).toEqual({
      tag: 'new',
      kind: 'money',
      policyId: 'federal-support'
    });
    expect(focusAfter([...landings, rowless], false)).toEqual({ tag: 'kind', kind: 'zoning' });
    expect(focusAfter([rowless], true)).toEqual({ tag: 'goal' });
    expect(focusAfter([rowless], false)).toEqual({ tag: 'goal' });
  });
});

describe('runLanding', () => {
  const fakeDeps = (log: string[], skipAt = Infinity): LandingDeps => ({
    spot: async (target) => {
      log.push(`spot ${target.policyIds[0]}`);
      return null;
    },
    fly: async (card: RewardCard, to) => {
      log.push(`fly ${card.key} ${to === null ? 'null' : 'el'}`);
    },
    landed: async (landing: Landing) => {
      log.push(`landed ${landing.card.key}`);
    },
    skipped: () => log.length >= skipAt
  });

  it('spots, flies and lands each in order', async () => {
    const log: string[] = [];
    const landings = landingsOf(cards, before, after).slice(0, 2);
    expect(await runLanding(landings, fakeDeps(log))).toBe('landed');
    expect(log).toEqual([
      'spot transit-bus',
      'fly transit-bus null',
      'landed transit-bus',
      'spot revolving-fund',
      'fly revolving-fund null',
      'landed revolving-fund'
    ]);
  });

  it('never spots a rowless card: it flies to null', async () => {
    const log: string[] = [];
    const rowless: Landing = { card: cards[0], target: null };
    expect(await runLanding([rowless], fakeDeps(log))).toBe('landed');
    expect(log).toEqual([`fly ${cards[0].key} null`, `landed ${cards[0].key}`]);
  });

  it('stops at the next step once skipped', async () => {
    const log: string[] = [];
    const landings = landingsOf(cards, before, after);
    expect(await runLanding(landings, fakeDeps(log, 2))).toBe('skipped');
    expect(log).toEqual(['spot transit-bus', 'fly transit-bus null']);
  });
});
