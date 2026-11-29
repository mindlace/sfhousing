/// <reference types="@vitest/browser-playwright" />
// The add menu's "Earliest" line under each dated funding preset.
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import { OPEN_LIMITS } from '$lib/game/limits';
import { fundingPresets } from '$lib/sim-page/funding-presets';
import { fundingCalibration } from '$lib/sim-page/test/funding';
import { dayOf } from '$lib/sim/world/dates';
import AddMenu, { earliestLine } from './AddMenu.svelte';
import type { SimPolicy4 } from './policy4';
import { limitsWith } from './test/limits';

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
