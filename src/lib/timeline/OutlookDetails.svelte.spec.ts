/// <reference types="@vitest/browser-playwright" />
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page } from 'vitest/browser';
import '../../routes/layout.css';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { monthFirstDay } from '$lib/sim/world/months';
import { parseCalibration } from '$lib/timelapse/model';
import { outlookViewOf } from './outlook-view';
import OutlookDetails from './OutlookDetails.svelte';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import type { WorldSetting } from './world-setting';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const asOf = cal.asOf;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

async function show(world: WorldSetting | undefined) {
  await render(OutlookDetails, {
    props: {
      view: outlookViewOf(cal, asOf, world, false),
      calibration: cal,
      asOf,
      world,
      onworld: vi.fn()
    }
  });
}

afterEach(() => {
  document.body.style.background = '';
  document.body.style.color = '';
});

describe('OutlookDetails', () => {
  it('shows a named outlook with its sources', async () => {
    await show({ kind: 'named', outlook: 'tariffs-end' });
    await expect.element(page.getByText('Materials 6% lower from Jan 2028')).toBeVisible();
    await expect.element(page.getByText('Materials cost less once tariffs end.')).toBeVisible();
    const summary = page.getByText('Sources', { exact: true });
    expect(summary.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(24);
    await summary.click();
    const link = page.getByRole('link', { name: 'Industry tariff study' });
    await expect.element(link).toBeVisible();
    expect(link.element().getAttribute('href')).toBe('https://example.org/1');
    await expect.element(page.getByText('Research or literature, not SF records')).toBeVisible();
    await expect.element(page.getByText(/^Owner's assumption/).first()).toBeVisible();
    expect(page.getByText(/^owner's assumption/).elements()).toHaveLength(0);
    await expect.element(page.getByText('Assumption, not data')).toBeVisible();
    expect(page.getByRole('combobox').elements()).toHaveLength(0);
    expect(page.getByRole('spinbutton').elements()).toHaveLength(0);
  });

  it('shows the fade of the default view', async () => {
    await show(undefined);
    await expect
      .element(page.getByText(/Today's slowdown halves about every 2 years/))
      .toBeVisible();
  });

  it('shows a custom change as not sourced, with no Sources', async () => {
    await show({
      kind: 'custom',
      changes: [{ what: 'materials', from: monthFirstDay(asOf, 15), to: 0.9 }]
    });
    await expect.element(page.getByText('custom, not sourced')).toBeVisible();
    expect(page.getByText('Sources', { exact: true }).elements()).toHaveLength(0);
  });

  it('passes axe in light and dark', async () => {
    await show({ kind: 'named', outlook: 'tariffs-end' });
    await page.getByText('Sources', { exact: true }).click();
    for (const s of ['light', 'dark'] as const) {
      await cdp().send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: s }]
      });
      // The page is light: the details sit on the surface of the scheme, as in the Inspector.
      const root = getComputedStyle(document.documentElement);
      document.body.style.background = root.getPropertyValue(
        s === 'dark' ? '--color-surface-dark' : '--color-surface'
      );
      document.body.style.color = root.getPropertyValue(
        s === 'dark' ? '--color-ink-dark' : '--color-ink'
      );
      const res = await axe.run(document.body, { runOnly: TAGS });
      expect(res.violations.map((v) => v.id)).toEqual([]);
    }
  });
});
