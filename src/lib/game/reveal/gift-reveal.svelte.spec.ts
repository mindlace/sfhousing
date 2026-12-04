import { describe, expect, it } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { parseCalibration } from '$lib/timelapse/model';
import { rewardCards } from '../reward-cards';
import { NEW_GAME } from '../state';
import { GiftReveal } from './gift-reveal.svelte';
import type { Landing } from './plan';

const cal = {
  ...parseCalibration(structuredClone(miniCalibrationJson) as unknown),
  asOf: FIXTURE_AS_OF,
  market: miniMarket(),
  baselineFunding: baselineFixture(FIXTURE_AS_OF).baselineFunding
};
const [first, second, third] = rewardCards(
  { ...NEW_GAME, phase: 'runs', round: 0 },
  { ...NEW_GAME, phase: 'runs', round: 1 },
  cal
);
const landings: Landing[] = [
  { card: first, target: { kind: 'zoning', policyIds: ['a', 'a-2'] } },
  { card: second, target: { kind: 'money', policyIds: ['b'] } },
  { card: third, target: null }
];
const make = (motion: 'full' | 'reduced' = 'full') =>
  new GiftReveal({ name: 'Gift', cards: landings.map((l) => l.card), landings, motion });

describe('GiftReveal', () => {
  it('starts at the box with every landing id withheld', () => {
    const reveal = make();
    expect(reveal.phase).toBe('box');
    expect([...reveal.withheld].sort()).toEqual(['a', 'a-2', 'b']);
    expect(reveal.holdsGoal).toBe(true);
  });

  it('reduced motion starts at accept', () => {
    expect(make('reduced').phase).toBe('accept');
  });

  it('goes forward only', () => {
    const reveal = make();
    reveal.to('deal');
    expect(reveal.phase).toBe('deal');
    expect(() => reveal.to('box')).toThrow(RangeError);
  });

  it('release removes ids', () => {
    const reveal = make();
    reveal.release(['a', 'a-2']);
    expect([...reveal.withheld]).toEqual(['b']);
  });

  it('settle releases all and lets go of the goal', () => {
    const reveal = make();
    reveal.settle();
    expect(reveal.withheld.size).toBe(0);
    expect(reveal.phase).toBe('settled');
    expect(reveal.holdsGoal).toBe(false);
  });
});
