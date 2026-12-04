/// <reference types="@vitest/browser-playwright" />
// The add menu's "Earliest" line under each dated funding preset.
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page } from 'vitest/browser';
import '../../routes/layout.css';
import { OPEN_LIMITS } from '$lib/game/limits';
import { fundingPresets, type FundingPreset } from '$lib/sim-page/funding-presets';
import { fundingCalibration } from '$lib/sim-page/test/funding';
import { dayOf } from '$lib/sim/world/dates';
import type { Calibration } from '$lib/timelapse/types';
import { RENEW_GROUP } from './add';
import AddMenu, { earliestLine } from './AddMenu.svelte';
import type { SimPolicy4 } from './policy4';
import { expectNoMoneyJargon } from './test/jargon';
import { limitsWith } from './test/limits';
import { renewalOf } from './test/renewals';

/** The renewals renewalPresets gives while set; the real ones while null. */
const renewals = vi.hoisted(() => ({ list: null as FundingPreset[] | null }));
vi.mock('$lib/sim-page/funding-renewals', async (orig) => {
  const real = await orig<typeof import('$lib/sim-page/funding-renewals')>();
  return {
    ...real,
    renewalPresets: vi.fn((c: Calibration) => renewals.list ?? real.renewalPresets(c))
  };
});
afterEach(() => {
  renewals.list = null;
});

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

const doc: SimPolicy4 = { schema: 4, kinds: { zoning: [], permitting: [], money: [] } };
const props = {
  kind: 'money' as const,
  calibration: { ...fundingCalibration(), asOf: dayOf(2026, 11, 27) },
  doc,
  limits: OPEN_LIMITS,
  onpick: () => {}
};
const menuButtons = () => [...document.querySelectorAll('[data-add-menu] button')];

describe('AddMenu earliest line', () => {
  it("shows each dated preset's earliest month under its button", async () => {
    render(AddMenu, props);
    await expect.element(page.getByText('Earliest: Jul 2027').first()).toBeVisible();
    await expect.element(page.getByText('Earliest: Oct 2027')).toBeVisible();
  });
  it("reads the calendar month, not the model month's first day", async () => {
    render(AddMenu, props);
    await expect.element(page.getByText('Earliest: Jun 2027')).not.toBeInTheDocument();
  });
  it("keeps each button's name and describes it by the line", async () => {
    render(AddMenu, props);
    const label = fundingPresets(props.calibration).find((x) => x.id === 'general-revenue')!.label;
    const button = page.getByRole('button', { name: label, exact: true });
    await expect.element(button).toHaveAccessibleDescription('Earliest: Jul 2027');
    expect(menuButtons().map((b) => b.textContent?.trim())).toContain(label);
  });
  it('shows no line for a preset that starts at once', async () => {
    render(AddMenu, { ...props, limits: limitsWith({ money: true }) });
    await expect.element(page.getByRole('button').first()).toBeVisible();
    expect(document.querySelector('[data-add-menu]')!.textContent).not.toMatch(/Earliest/);
  });
  it('offers nothing on money without a funding model, and does not throw', () => {
    render(AddMenu, {
      ...props,
      calibration: { ...props.calibration, market: undefined, baselineFunding: undefined }
    });
    expect(menuButtons()).toHaveLength(0);
  });
  it('earliestLine gives null for an at-once preset', () => {
    const p = fundingPresets(props.calibration).find((x) => x.id === 'federal-credits-off')!;
    expect(earliestLine(p, props.calibration.asOf)).toBeNull();
  });
});

describe('AddMenu renewals (money-page)', () => {
  const two = () => [
    renewalOf(props.calibration, 'state'),
    renewalOf(props.calibration, 'city-gf')
  ];

  it('"Renew a source that ends" heads the renewals; passes axe', async () => {
    renewals.list = two();
    render(AddMenu, props);
    const head = page.getByRole('heading', { name: RENEW_GROUP, level: 4 });
    await expect.element(head).toBeVisible();
    // The renewals, in order, are the buttons after the heading; every other entry before it.
    const after = menuButtons().filter(
      (b) => head.element().compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(after.map((b) => b.textContent?.trim())).toEqual(renewals.list.map((p) => p.label));
    expect(menuButtons().length).toBeGreaterThan(after.length);
    for (const s of ['light', 'dark'] as const) {
      await cdp().send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: s }]
      });
      const root = getComputedStyle(document.documentElement);
      document.body.style.background = root.getPropertyValue(
        s === 'dark' ? '--color-surface-dark' : '--color-surface'
      );
      document.body.style.color = root.getPropertyValue(
        s === 'dark' ? '--color-ink-dark' : '--color-ink'
      );
      const res = await axe.run(document.querySelector('[data-add-menu]')!, { runOnly: TAGS });
      expect(res.violations.map((v) => v.id)).toEqual([]);
    }
  });

  it('absent with none: no heading', async () => {
    renewals.list = [];
    render(AddMenu, props);
    await expect.element(page.getByRole('button').first()).toBeVisible();
    expect(document.querySelectorAll('[data-add-menu] h4')).toHaveLength(0);
    expect(document.querySelector('[data-add-menu]')!.textContent).not.toContain(RENEW_GROUP);
  });

  it('a pick hands over the renewal with its label', async () => {
    renewals.list = two();
    const picks: [unknown, string][] = [];
    render(AddMenu, { ...props, onpick: (c, l) => picks.push([c, l]) });
    await page.getByRole('button', { name: renewals.list[0].label, exact: true }).click();
    expect(picks).toEqual([
      [{ kind: 'money', what: 'preset', preset: 'renew-state' }, renewals.list[0].label]
    ]);
  });

  const jargonTitle =
    'regression check: the menu holds no "pool", "queue", "lapse" or "displaced" in text or ' +
    'accessible name';
  it(jargonTitle, async () => {
    renewals.list = two();
    render(AddMenu, props);
    await expect.element(page.getByRole('heading', { name: RENEW_GROUP })).toBeVisible();
    expectNoMoneyJargon(document.querySelector('[data-add-menu]')!);
  });
});
