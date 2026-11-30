// The round setting applied to a run's input (money-system E2): absent keeps the dataset's
// default, a listed setting is put in force, anything else is refused at `rounds`.
import { describe, expect, it } from 'vitest';
import { LeverFormatError } from '$lib/sim/levers/types';
import { miniRoundsModel } from '../fixtures/money-mini';
import { applyRoundSetting } from './round-setting';
import type { SimInput } from './types';

/** An input whose finance carries the mini rounds model at its default setting. */
function withRounds(): SimInput {
  const rounds = miniRoundsModel();
  return {
    asOf: 0,
    finance: {
      pools: [],
      programmes: [],
      off: [],
      slope: 0,
      terms: {},
      rounds,
      roundSetting: rounds.settings.default
    }
  } as unknown as SimInput;
}

/** An input whose finance has no rounds model. */
function withoutRounds(): SimInput {
  return {
    asOf: 0,
    finance: { pools: [], programmes: [], off: [], slope: 0, terms: {} }
  } as unknown as SimInput;
}

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
}

describe('applyRoundSetting', () => {
  it('no rounds keeps the dataset default', () => {
    const input = withRounds();
    const out = applyRoundSetting(input, undefined);
    expect(out).toBe(input);
    expect(out.finance!.roundSetting).toBe('today-holds');
  });

  it('a listed setting is put in force', () => {
    const input = withRounds();
    const before = structuredClone(input);
    const out = applyRoundSetting(input, 'crunch-2021');
    expect(out.finance!.roundSetting).toBe('crunch-2021');
    expect(out.finance!.rounds).toBe(input.finance!.rounds);
    expect(input).toEqual(before);
  });

  it('an unlisted setting is refused at rounds', () => {
    const input = withRounds();
    const before = structuredClone(input);
    const e = thrown(() => applyRoundSetting(input, 'nope'));
    expect(e).toBeInstanceOf(LeverFormatError);
    expect((e as LeverFormatError).path).toBe('rounds');
    expect((e as LeverFormatError).message).toMatch(/nope/);
    expect(input).toEqual(before);
  });

  it('any setting on an input with no rounds model is refused at rounds', () => {
    for (const input of [withoutRounds(), { asOf: 0 } as unknown as SimInput]) {
      const before = structuredClone(input);
      const e = thrown(() => applyRoundSetting(input, 'today-holds'));
      expect(e).toBeInstanceOf(LeverFormatError);
      expect((e as LeverFormatError).path).toBe('rounds');
      expect(input).toEqual(before);
    }
  });
});
