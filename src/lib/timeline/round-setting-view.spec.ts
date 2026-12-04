import { describe, expect, it } from 'vitest';
import { OPEN_LIMITS } from '$lib/game/limits';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { outlookViewOf } from './outlook-view';
import {
  chooseRoundSetting,
  outlookRowText,
  roundSettingViewOf,
  roundsEditable,
  roundsInPlay
} from './round-setting-view';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import { roundsCalibration, withoutRounds } from './test/rounds';

const cal = outlookCalibration({ ...roundsCalibration(), asOf: ASOF_2026 });
const plain = outlookCalibration({ ...withoutRounds(fixtureCalibration()), asOf: ASOF_2026 });
const outlook = outlookViewOf(cal, cal.asOf, { kind: 'named', outlook: 'controller-low' }, false);

describe('roundSettingViewOf', () => {
  it('is null with no rounds model', () => {
    expect(roundSettingViewOf(plain, undefined, true)).toBeNull();
  });

  it("lists the dataset's settings, marks the default and shows the one in play", () => {
    const v = roundSettingViewOf(cal, 'crunch-2021', true)!;
    expect(v.id).toBe('crunch-2021');
    expect(v.label).toBe('Crunch of 2021');
    expect(v.line).toBe('Bond awards fall to a tenth of today’s odds.');
    expect(v.choices).toEqual([
      { id: 'today-holds', label: 'Today holds (default)' },
      { id: 'crunch-2021', label: 'Crunch of 2021' }
    ]);
    expect(v.editable).toBe(true);
  });

  it('shows the default for no setting and for an id the list lacks', () => {
    expect(roundSettingViewOf(cal, undefined, false)!.id).toBe('today-holds');
    expect(roundSettingViewOf(cal, 'gone', false)!.id).toBe('today-holds');
  });
});

describe('outlookRowText', () => {
  it('names a setting that is not the default after the outlook', () => {
    expect(outlookRowText(outlook, cal, 'crunch-2021')).toBe(`${outlook.label} · Crunch of 2021`);
  });

  it('is the outlook alone for the default, none and no rounds model', () => {
    expect(outlookRowText(outlook, cal, undefined)).toBe(outlook.label);
    expect(outlookRowText(outlook, cal, 'today-holds')).toBe(outlook.label);
    expect(outlookRowText(outlook, plain, 'crunch-2021')).toBe(outlook.label);
  });
});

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
