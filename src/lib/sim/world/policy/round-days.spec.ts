import { expect, it } from 'vitest';
import { miniRoundsModel } from '../fixtures/money-mini';
import { capOn, oddsOf, roundDays } from './round-days';

it('the round calendar stubs throw', () => {
  const p = miniRoundsModel().programmes[0]!;
  expect(() => roundDays(p, 20742, 1)).toThrow('not implemented: roundDays');
  expect(() => oddsOf(p, 1)).toThrow('not implemented: oddsOf');
  expect(() => capOn(p, 20742)).toThrow('not implemented: capOn');
});
