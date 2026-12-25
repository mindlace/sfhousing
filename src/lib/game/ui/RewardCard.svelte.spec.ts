/// <reference types="@vitest/browser-playwright" />
// The reward card: the kind's art, the kind's name, the policy's name, one figure and one line.
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page } from 'vitest/browser';
import axe from 'axe-core';
import '../../../routes/layout.css';
import type { RewardIcon } from '../catalogue/rounds';
import type { RewardCard as RewardCardData } from '../reward-cards';
import RewardCard from './RewardCard.svelte';
import { REWARD_ICON_PATHS } from './reward-icons';

const RAIL_CARD: RewardCardData = {
  key: 'transit-rail',
  kind: 'zoning',
  kindName: 'Zoning',
  title: 'Taller near BART and Caltrain',
  icon: 'rail',
  figure: { amount: 7, unit: 'stories', added: false, perYear: false },
  line: 'Walking distance to a station.'
};

const PERMIT_CARD: RewardCardData = {
  key: 'benchmark-permits',
  kind: 'permitting',
  kindName: 'Permitting',
  title: 'Benchmark permits',
  icon: 'fast-permits',
  figure: { amount: 134, unit: 'days', added: false, perYear: false },
  line: 'Permits in half the time.'
};

const MONEY_CARD: RewardCardData = {
  key: 'general-revenue',
  kind: 'money',
  kindName: 'Public money',
  title: 'General revenue',
  icon: 'city-money',
  figure: { amount: 30, unit: 'years', added: false, perYear: false },
  line: 'City money for affordable homes, every year.'
};

const EVERY_CARD: RewardCardData = {
  key: 'every-policy',
  kind: null,
  kindName: null,
  title: 'Every policy',
  icon: 'every-policy',
  figure: null,
  line: 'Every lever is yours to add and edit.'
};

const scheme = (value: 'light' | 'dark') =>
  cdp().send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value }]
  });

afterEach(async () => {
  await scheme('light');
});

const box = (testId: string) => page.getByTestId(testId).element().getBoundingClientRect();

describe('RewardCard', () => {
  it('shows the kind, the title as its heading, the figure and the line', async () => {
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up' } });
    const card = page.getByRole('article', { name: 'Taller near BART and Caltrain' });
    await expect.element(card).toMatchTextContent('Zoning');
    await expect
      .element(page.getByRole('heading', { level: 2 }))
      .toMatchTextContent('Taller near BART and Caltrain');
    await expect.element(page.getByTestId('reward-figure')).toMatchTextContent('7 stories');
    await expect.element(card).toMatchTextContent('Walking distance to a station.');
    await expect.element(card).toHaveAttribute('data-kind', 'zoning');
  });

  it('draws the figure at the counted value', async () => {
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up', shown: 3 } });
    await expect.element(page.getByTestId('reward-figure')).toMatchTextContent('3 stories');
  });

  it("draws the icon's paths, each with pathLength 1, hidden from assistive tech", async () => {
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up' } });
    const art = page.getByTestId('reward-art');
    await expect.element(art).toBeVisible();
    const paths = [...art.element().querySelectorAll('path')];
    expect(paths.map((p) => p.getAttribute('d'))).toEqual([...REWARD_ICON_PATHS.rail]);
    expect(paths.every((p) => p.getAttribute('pathLength') === '1')).toBe(true);
    expect(art.element().querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('has paths for every icon', () => {
    const icons = Object.keys(REWARD_ICON_PATHS) as RewardIcon[];
    expect(icons).toHaveLength(14);
    for (const icon of icons) expect(REWARD_ICON_PATHS[icon].length).toBeGreaterThan(0);
  });

  it('face down shows the back and hides the face from assistive tech', async () => {
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'down' } });
    const back = page.getByTestId('reward-back');
    await expect.element(back).toBeVisible();
    await expect.element(back).toHaveAttribute('aria-hidden', 'true');
    expect(page.getByRole('heading').all()).toHaveLength(0);
    expect(page.getByRole('article', { name: RAIL_CARD.title }).all()).toHaveLength(0);
    await expect.element(page.getByText('Walking distance to a station.')).not.toBeVisible();
  });

  it('face up shows no back', async () => {
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up' } });
    await expect.element(page.getByTestId('reward-figure')).toBeVisible();
    await expect.element(page.getByTestId('reward-back')).not.toBeVisible();
  });

  it('a Zoning card draws its figure in the timeline kind colour, light and dark', async () => {
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up' } });
    const figure = page.getByTestId('reward-figure');
    await expect.element(figure).toBeVisible();
    expect(getComputedStyle(figure.element()).color).toBe('rgb(47, 95, 196)');
    await scheme('dark');
    expect(getComputedStyle(figure.element()).color).toBe('rgb(122, 162, 240)');
  });

  it('the figure is in Barlow Condensed 700 and the title in Barlow Semi Condensed 600', async () => {
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up' } });
    const figure = getComputedStyle(page.getByTestId('reward-figure').element());
    expect(figure.fontFamily).toMatch(/^"Barlow Condensed"/);
    expect(figure.fontWeight).toBe('700');
    expect(figure.fontVariantNumeric).toBe('tabular-nums');
    const title = getComputedStyle(page.getByRole('heading', { level: 2 }).element());
    expect(title.fontFamily).toMatch(/^"Barlow Semi Condensed"/);
    expect(title.fontWeight).toBe('600');
  });

  it('the figure is in the kind colour and passes AA in both themes, for each kind', async () => {
    for (const card of [RAIL_CARD, PERMIT_CARD, MONEY_CARD, EVERY_CARD]) {
      const view = await render(RewardCard, { props: { card, face: 'up' } });
      const root = page.getByTestId('reward-card');
      await expect.element(root).toHaveAttribute('data-kind', card.kind ?? 'every');
      for (const value of ['light', 'dark'] as const) {
        await scheme(value);
        const result = await axe.run(root.element(), {
          runOnly: { type: 'rule', values: ['color-contrast'] }
        });
        expect(result.violations, `${card.key} ${value}`).toEqual([]);
        expect(result.passes.length, `${card.key} ${value}`).toBeGreaterThan(0);
      }
      await scheme('light');
      await view.unmount();
    }
  });

  it('stands upright from md: art above the body', async () => {
    await page.viewport(1024, 768);
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up' } });
    await expect.element(page.getByTestId('reward-art')).toBeVisible();
    expect(box('reward-art').bottom).toBeLessThanOrEqual(box('reward-body').top + 0.5);
  });

  it('lies flat below md: art left of the body', async () => {
    await page.viewport(375, 812);
    await render(RewardCard, { props: { card: RAIL_CARD, face: 'up' } });
    await expect.element(page.getByTestId('reward-art')).toBeVisible();
    expect(box('reward-art').right).toBeLessThanOrEqual(box('reward-body').left + 0.5);
    expect(box('reward-art').top).toBeLessThan(box('reward-body').bottom);
  });

  it('a card with no figure shows no figure element', async () => {
    await render(RewardCard, { props: { card: EVERY_CARD, face: 'up' } });
    const card = page.getByRole('article', { name: 'Every policy' });
    await expect.element(card).toHaveAttribute('data-kind', 'every');
    await expect.element(card).toMatchTextContent('Every lever is yours to add and edit.');
    expect(document.querySelector('[data-testid=reward-figure]')).toBeNull();
  });
});
