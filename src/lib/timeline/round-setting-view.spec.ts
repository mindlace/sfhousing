import { describe, expect, it } from 'vitest';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { outlookViewOf } from './outlook-view';
import { outlookRowText, roundSettingViewOf } from './round-setting-view';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import { roundsCalibration } from './test/rounds';

const cal = outlookCalibration({ ...roundsCalibration(), asOf: ASOF_2026 });
const plain = outlookCalibration({ ...fixtureCalibration(), asOf: ASOF_2026 });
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
