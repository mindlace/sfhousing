/// <reference types="@vitest/browser-playwright" />
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page, userEvent } from 'vitest/browser';
import '../../routes/layout.css';
import { PolicyStore } from '$lib/sim-page/policy-store.svelte';
import type { SimPolicy4 } from './policy4';
import { roundSettingViewOf } from './round-setting-view';
import RoundSettingDetails from './RoundSettingDetails.svelte';
import { expectNoMoneyJargon } from './test/jargon';
import { roundsCalibration } from './test/rounds';

const cal = roundsCalibration();
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
const doc: SimPolicy4 = { schema: 4, kinds: { zoning: [], permitting: [], money: [] } };
const select = () => page.getByRole('combobox', { name: 'State and federal rounds' });

async function show(rounds?: string, editable = true, onrounds = vi.fn()) {
  await render(RoundSettingDetails, {
    props: { view: roundSettingViewOf(cal, rounds, editable)!, onrounds }
  });
  return onrounds;
}

afterEach(() => {
  document.body.style.background = '';
  document.body.style.color = '';
});

describe('RoundSettingDetails', () => {
  it('renders the choices, the line of the one in play, and its source on demand', async () => {
    await show();
    await expect.element(select()).toBeVisible();
    const options = select().element().querySelectorAll('option');
    expect([...options].map((o) => o.textContent)).toEqual([
      'Today holds (default)',
      'Crunch of 2021'
    ]);
    await expect.element(page.getByText('Every programme awards at today’s odds.')).toBeVisible();
    const summary = page.getByText('Sources', { exact: true });
    await summary.click();
    await expect
      .element(page.getByText(cal.rounds!.settings.list[0].provenance.label))
      .toBeVisible();
  });

  it('choosing a setting writes it; choosing the default removes the key', async () => {
    const store = new PolicyStore<SimPolicy4>(doc);
    await show(
      undefined,
      true,
      vi.fn((r: string | undefined, l: string) => store.setRounds(r, l))
    );
    await select().selectOptions('Crunch of 2021');
    expect(store.rounds).toBe('crunch-2021');
    await select().selectOptions('Today holds (default)');
    expect(store.rounds).toBeUndefined();
  });

  it('passes the label for the undo step', async () => {
    const onrounds = await show();
    await select().selectOptions('Crunch of 2021');
    expect(onrounds).toHaveBeenLastCalledWith(
      'crunch-2021',
      'State and federal rounds: Crunch of 2021'
    );
  });

  it('read-only: the choice and its line, no select', async () => {
    await show('crunch-2021', false);
    expect(page.getByRole('combobox').elements()).toHaveLength(0);
    await expect.element(page.getByText('Crunch of 2021')).toBeVisible();
    await expect
      .element(page.getByText('Bond awards fall to a tenth of today’s odds.'))
      .toBeVisible();
  });

  it('is reachable and operable by keyboard', async () => {
    const onrounds = await show();
    await userEvent.tab();
    expect(document.activeElement).toBe(select().element());
    // The arrow key opens the list on some platforms and moves in it on others; the first
    // letter moves in a closed list on all.
    await userEvent.keyboard('C');
    expect(onrounds).toHaveBeenCalledTimes(1);
    expect(onrounds.mock.calls[0][0]).toBe('crunch-2021');
  });

  it('touch targets are at least 24 px', async () => {
    await show();
    const box = select().element().getBoundingClientRect();
    expect(box.height).toBeGreaterThanOrEqual(24);
    const s = page.getByText('Sources', { exact: true }).element().getBoundingClientRect();
    expect(s.height).toBeGreaterThanOrEqual(24);
  });

  it('no horizontal scroll at 375 px', async () => {
    await page.viewport(375, 700);
    await show();
    await page.getByText('Sources', { exact: true }).click();
    const root = document.documentElement;
    expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
  });

  it('has no money jargon', async () => {
    await show();
    await page.getByText('Sources', { exact: true }).click();
    expectNoMoneyJargon(document.body);
  });

  it('passes axe in light and dark', async () => {
    await show();
    await page.getByText('Sources', { exact: true }).click();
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
      const res = await axe.run(document.body, { runOnly: TAGS });
      expect(res.violations.map((v) => v.id)).toEqual([]);
    }
  });
});
