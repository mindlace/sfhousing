import { describe, expect, it } from 'vitest';
import { OPEN_LIMITS } from '$lib/game/limits';
import { roundsCalibration } from './test/rounds';
import { chooseRoundSetting, roundsEditable, roundsInPlay } from './round-setting-view';

const inRounds = { ...OPEN_LIMITS, open: false, whole: false };

describe('the round setting in play', () => {
  it('roundsInPlay: the document setting when limits.whole, else undefined', () => {
    expect([
      roundsInPlay('crunch-2021', OPEN_LIMITS),
      roundsInPlay('crunch-2021', inRounds),
      roundsInPlay(undefined, OPEN_LIMITS)
    ]).toEqual(['crunch-2021', undefined, undefined]);
  });

  it("roundsEditable: false read-only or in a game's rounds", () => {
    expect([
      roundsEditable(false, OPEN_LIMITS),
      roundsEditable(true, OPEN_LIMITS),
      roundsEditable(false, inRounds)
    ]).toEqual([true, false, false]);
  });

  it('chooseRoundSetting: the default id gives undefined, another id itself', () => {
    const cal = roundsCalibration();
    expect(cal.rounds?.settings.default).toBe('today-holds');
    expect([
      chooseRoundSetting(cal, 'today-holds'),
      chooseRoundSetting(cal, 'crunch-2021')
    ]).toEqual([undefined, 'crunch-2021']);
  });
});
