import { describe, expect, it } from 'vitest';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import { outlookCalibration } from '$lib/timeline/test/outlooks';
import { outlookRows, partShares } from './outlooks';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);

describe('partShares', () => {
  it('names the four parts with a percent or a range', () => {
    const shares = partShares(outlookCalibration(mini));
    expect(shares.map((s) => s.label)).toEqual(['Materials', 'Labour', 'City fees', 'Soft costs']);
    for (const s of shares) expect(s.text).toMatch(/^\d+(–\d+)?%$/);
  });

  it('is one percent when every prototype agrees, a range when they differ', () => {
    const cal = outlookCalibration(mini);
    expect(partShares(cal)[0].text).toBe('30%');
    const shares = { ...cal.choice!.parts!.shares, A: [0.28, 0.3, 0.2, 0.22] };
    const split = {
      ...cal,
      choice: { ...cal.choice!, parts: { ...cal.choice!.parts!, shares } }
    };
    expect(partShares(split)[0].text).toBe('28–30%');
  });

  it('is empty without parts', () => {
    const cal = outlookCalibration(mini);
    expect(partShares({ ...cal, choice: undefined })).toEqual([]);
  });
});

describe('outlookRows', () => {
  it('has a row per outlook, the default marked, sources distinct', () => {
    const rows = outlookRows(outlookCalibration(mini));
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.isDefault)).toEqual([false, true, false, false]);
    const tariffs = rows.find((r) => r.label === 'Tariffs end')!;
    expect(tariffs.sources.map((s) => s.label)).toContain('Industry tariff study');
    const urls = rows[1].sources.map((s) => s.url);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('is empty without outlooks', () => {
    expect(outlookRows(outlookCalibration(mini, { outlooks: null }))).toEqual([]);
  });
});
