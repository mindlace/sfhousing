/// <reference types="@vitest/browser-playwright" />
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import '../../../routes/layout.css';
import { HEADLINE } from '../copy';
import HistoryHeadline from './HistoryHeadline.svelte';

const AT = { completed: 1204, removed: 61, underWay: 5310, stalled: 293 };
const FIRST = HEADLINE.completed(1204);
const REST = HEADLINE.rest(61, 5310, 293);

describe('HistoryHeadline', () => {
  it('shows both lines from sm, with nothing to press', async () => {
    await page.viewport(1280, 800);
    await render(HistoryHeadline, { at: AT });
    expect(FIRST).toBe('1,204 homes completed in the last 12 months');
    expect(REST).toBe('61 removed · 5,310 under way · 293 stalled');
    await expect.element(page.getByTestId('history-headline-first')).toMatchTextContent(FIRST);
    await expect.element(page.getByTestId('history-headline-rest')).toMatchTextContent(REST);
    await expect.element(page.getByTestId('history-headline-toggle')).not.toBeVisible();
  });

  it('below sm shows the first figure and the rest on a tap', async () => {
    await page.viewport(390, 844);
    await render(HistoryHeadline, { at: AT });
    const toggle = page.getByRole('button', { name: FIRST });
    await expect.element(toggle).toBeVisible();
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect.element(page.getByTestId('history-headline-rest')).not.toBeVisible();
    await expect.element(page.getByTestId('history-headline-more')).not.toBeVisible();
    await toggle.click();
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.element(page.getByTestId('history-headline-more')).toBeVisible();
    await expect.element(page.getByTestId('history-headline-more')).toMatchTextContent(REST);
    // Escape closes it, focus on the button.
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByTestId('history-headline-more')).not.toBeVisible();
    expect(document.activeElement).toBe(toggle.element());
    // The box keeps a 24 px target.
    expect(toggle.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(24);
  });

  it('keeps its place before the figures are in', async () => {
    await page.viewport(1280, 800);
    await render(HistoryHeadline, { at: null });
    const box = page.getByTestId('history-headline').element().getBoundingClientRect();
    expect(box.width).toBeGreaterThan(100);
    await expect.element(page.getByTestId('history-headline-first')).not.toBeInTheDocument();
  });
});
