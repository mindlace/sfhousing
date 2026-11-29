/// <reference types="@vitest/browser-playwright" />
// The gift opens: the box, the deal, the turn, one Accept, then each card flies to its row.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page, userEvent } from 'vitest/browser';
import axe from 'axe-core';
import '../../../routes/layout.css';
import { REVEAL_PHASES, type Landing, type RevealPhase } from '../reveal/plan';
import { GiftReveal } from '../reveal/gift-reveal.svelte';
import type { RewardCard as RewardCardData } from '../reward-cards';
import RewardDialogHost from './test/RewardDialogHost.svelte';

const RAIL: RewardCardData = {
  key: 'transit-rail',
  kind: 'zoning',
  kindName: 'Zoning',
  title: 'Taller near BART and Caltrain',
  icon: 'rail',
  figure: { amount: 7, unit: 'stories', added: false, perYear: false },
  line: 'Walking distance to a station.'
};
const CLOCK: RewardCardData = {
  key: 'sb423-clock',
  kind: 'permitting',
  kindName: 'Permitting',
  title: 'SB 423 clock',
  icon: 'deadline-clock',
  figure: { amount: 90, unit: 'days', added: false, perYear: false },
  line: 'A deadline on every permit.'
};
const BOND: RewardCardData = {
  key: 'housing-bond',
  kind: 'money',
  kindName: 'Public money',
  title: 'Housing bond',
  icon: 'bond',
  figure: { amount: 20, unit: 'years', added: false, perYear: false },
  line: 'Borrowed for affordable homes.'
};
const REVENUE: RewardCardData = {
  key: 'general-revenue',
  kind: 'money',
  kindName: 'Public money',
  title: 'General revenue',
  icon: 'city-money',
  figure: { amount: 30, unit: 'years', added: false, perYear: false },
  line: 'City money for affordable homes, every year.'
};
const EVERY: RewardCardData = {
  key: 'every-policy',
  kind: null,
  kindName: null,
  title: 'Every policy',
  icon: 'every-policy',
  figure: null,
  line: 'Every lever is yours to add and edit.'
};

const THREE: Landing[] = [
  { card: RAIL, target: { kind: 'zoning', policyIds: ['rail-1', 'rail-2'] } },
  { card: CLOCK, target: { kind: 'permitting', policyIds: ['clock-1'] } },
  { card: BOND, target: { kind: 'money', policyIds: ['bond-1'] } }
];
const NAME = 'Open the gift: 3 new policies';

const media = (features: { name: string; value: string }[]) =>
  cdp().send('Emulation.setEmulatedMedia', { features });
const fullMotion = { motion: 'full' as const };
const reducedMotion = { motion: 'reduced' as const };

afterEach(async () => {
  await media([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-reduced-motion', value: 'reduce' }
  ]);
});

const phase = () => page.getByTestId('reward-dialog');
const accept = () => page.getByTestId('reward-accept');
const dialogEl = () => document.querySelector<HTMLDialogElement>('[data-testid=reward-dialog]');
const visible = (el: Element) => el.checkVisibility({ visibilityProperty: true });

/** Resolves when the dialog's data-phase is `name`, now or at any later change; never polls, so
 *  a short beat is not missed. Rejects when the phase passes `name` without taking it. */
function waitPhase(name: RevealPhase): Promise<void> {
  const el = dialogEl();
  if (el === null) return Promise.reject(new Error('no reward dialog'));
  const at = (value: string | null) => REVEAL_PHASES.indexOf(value as RevealPhase);
  return new Promise((resolve, reject) => {
    const check = (value: string | null): boolean => {
      if (value === name) {
        resolve();
        return true;
      }
      if (at(value) > at(name)) {
        reject(new Error(`the dialog passed ${name}: it is at ${value}`));
        return true;
      }
      return false;
    };
    if (check(el.getAttribute('data-phase'))) return;
    const observer = new MutationObserver((records) => {
      const values = [...records.slice(1).map((r) => r.oldValue), el.getAttribute('data-phase')];
      for (const value of values) {
        if (check(value)) {
          observer.disconnect();
          return;
        }
      }
    });
    observer.observe(el, {
      attributes: true,
      attributeFilter: ['data-phase'],
      attributeOldValue: true
    });
  });
}

/** Every data-phase the dialog takes from now on, the current one first. */
function recordPhases(): string[] {
  const el = dialogEl()!;
  const seen = [el.getAttribute('data-phase') ?? ''];
  new MutationObserver((records) => {
    for (const r of records.slice(1)) seen.push(r.oldValue ?? '');
    const now = el.getAttribute('data-phase') ?? '';
    if (seen.at(-1) !== now) seen.push(now);
  }).observe(el, { attributes: true, attributeFilter: ['data-phase'], attributeOldValue: true });
  return seen;
}

async function mount(
  o: {
    motion: 'full' | 'reduced';
    landings?: Landing[];
    wide?: boolean;
    viewport?: [number, number];
  } = fullMotion
) {
  const wide = o.wide ?? true;
  const [width, height] = o.viewport ?? (wide ? [1280, 800] : [375, 667]);
  await page.viewport(width, height);
  await media([
    { name: 'prefers-reduced-motion', value: o.motion === 'full' ? 'no-preference' : 'reduce' }
  ]);
  const landings = o.landings ?? THREE;
  const reveal = new GiftReveal({
    name: NAME,
    cards: landings.map((l) => l.card),
    landings,
    motion: o.motion
  });
  const spot = vi.fn();
  const landed = vi.fn();
  /** Flights still running when the page is told to settle. */
  let runningAtSettle = -1;
  const onsettle = vi.fn(() => {
    runningAtSettle = document
      .getAnimations()
      .filter((a) => a.playState === 'running' && a.effect instanceof KeyframeEffect)
      .filter((a) =>
        (a.effect as KeyframeEffect).target?.closest('[data-testid=reward-cards]')
      ).length;
  });
  let closed!: () => void;
  const gone = new Promise<void>((resolve) => (closed = resolve));
  const onclose = vi.fn(() => closed());
  const view = await render(RewardDialogHost, {
    props: { reveal, wide, spot, landed, onsettle, onclose }
  });
  return {
    reveal,
    spot,
    landed,
    onsettle,
    onclose,
    gone,
    view,
    runningAtSettle: () => runningAtSettle
  };
}

/** Mounted, at accept, Accept focused. */
async function atAccept(o: Parameters<typeof mount>[0] = fullMotion) {
  const mounted = await mount(o);
  await waitPhase('accept');
  await expect.element(accept()).toHaveFocus();
  return mounted;
}

describe('RewardDialog', () => {
  it('plays box, deal and turn to accept; Accept then has focus', async () => {
    await mount(fullMotion);
    const seen = recordPhases();
    await waitPhase('accept');
    await expect.element(phase()).toHaveAttribute('data-phase', 'accept');
    await expect.element(accept()).toHaveFocus();
    expect(seen).toEqual(['box', 'deal', 'turn', 'accept']);
    expect(phase().element().matches(':modal')).toBe(true);
    await expect.element(page.getByRole('dialog', { name: NAME })).toBeVisible();
    expect(page.getByRole('article').elements()).toHaveLength(3);
    expect(
      page
        .getByTestId('reward-figure')
        .elements()
        .map((e) => e.textContent?.trim())
    ).toEqual(['7 stories', '90 days', '20 years']);
  });

  it('holds focus on itself until Accept shows', async () => {
    await mount(fullMotion);
    await waitPhase('box');
    await expect.element(phase()).toHaveFocus();
    await waitPhase('deal');
    expect(document.activeElement).toBe(dialogEl());
    await waitPhase('accept');
  });

  it('a press during the box jumps to accept with every card face up', async () => {
    await mount(fullMotion);
    await waitPhase('box');
    await expect.element(phase()).toBeVisible();
    await phase().click();
    await waitPhase('accept');
    await expect.element(phase()).toHaveAttribute('data-phase', 'accept');
    expect(page.getByTestId('reward-back').elements().filter(visible)).toHaveLength(0);
    expect(
      page
        .getByTestId('reward-figure')
        .elements()
        .map((e) => e.textContent?.trim())
    ).toEqual(['7 stories', '90 days', '20 years']);
    await expect.element(accept()).toHaveFocus();
  });

  it('a repeated keydown does not skip', async () => {
    await mount(fullMotion);
    await waitPhase('box');
    const seen = recordPhases();
    dialogEl()!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true })
    );
    await waitPhase('accept');
    expect(seen).toEqual(['box', 'deal', 'turn', 'accept']);
  });

  it('Accept lands each card in order, then the dialog closes', async () => {
    const { reveal, landed, onsettle, spot, gone } = await atAccept();
    await accept().click();
    await waitPhase('land');
    await expect.element(accept()).not.toBeVisible();
    await gone;
    await expect.element(phase()).not.toBeInTheDocument();
    expect(reveal.phase).toBe('settled');
    expect(landed.mock.calls.map(([l]) => l.card.key)).toEqual([
      'transit-rail',
      'sb423-clock',
      'housing-bond'
    ]);
    expect(spot.mock.calls.map(([t]) => t.kind)).toEqual(['zoning', 'permitting', 'money']);
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('landed');
  });

  it('below md the row drops to half size, then each card lands', async () => {
    const { landed, onsettle, gone } = await atAccept({ motion: 'full', wide: false });
    await accept().click();
    await waitPhase('land');
    await gone;
    expect(landed).toHaveBeenCalledTimes(3);
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('landed');
  });

  it('a press during the landing settles at once: onsettle skipped', async () => {
    const { landed, onsettle, onclose, gone, runningAtSettle } = await atAccept();
    await accept().click();
    await waitPhase('land');
    await phase().click();
    await gone;
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('skipped');
    expect(landed.mock.calls.length).toBeLessThan(3);
    expect(runningAtSettle()).toBe(0);
    expect(onclose).toHaveBeenCalledTimes(1);
    await expect.element(phase()).not.toBeInTheDocument();
  });

  it('a key during the landing settles at once', async () => {
    const { onsettle, gone } = await atAccept();
    await accept().click();
    await waitPhase('land');
    await userEvent.keyboard('a');
    await gone;
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('skipped');
  });

  it('a width change during the landing skips', async () => {
    const { onsettle, gone, view, runningAtSettle } = await atAccept();
    await accept().click();
    await waitPhase('land');
    await view.rerender({ wide: false });
    await gone;
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('skipped');
    expect(runningAtSettle()).toBe(0);
    await expect.element(phase()).not.toBeInTheDocument();
  });

  it('reduced motion opens at accept, face up, no box; Accept settles skipped', async () => {
    const boxes: number[] = [];
    const observer = new MutationObserver(() =>
      boxes.push(document.querySelectorAll('[data-testid=reward-box]').length)
    );
    observer.observe(document.body, { childList: true, subtree: true });
    const { landed, onsettle, gone } = await mount(reducedMotion);
    const seen = recordPhases();
    await expect.element(accept()).toHaveFocus();
    expect(page.getByTestId('reward-back').elements().filter(visible)).toHaveLength(0);
    expect(
      page
        .getByTestId('reward-figure')
        .elements()
        .map((e) => e.textContent?.trim())
    ).toEqual(['7 stories', '90 days', '20 years']);
    await accept().click();
    await gone;
    observer.disconnect();
    expect(boxes.every((n) => n === 0)).toBe(true);
    expect(seen[0]).toBe('accept');
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('skipped');
    expect(landed).not.toHaveBeenCalled();
  });

  it('Escape at accept presses Accept; Tab stays on Accept', async () => {
    const { onsettle, gone } = await atAccept(reducedMotion);
    await userEvent.keyboard('{Tab}');
    await expect.element(accept()).toHaveFocus();
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    await expect.element(accept()).toHaveFocus();
    expect(onsettle).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await gone;
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('skipped');
  });

  it('Enter at accept presses Accept once', async () => {
    const { onsettle, gone } = await atAccept(reducedMotion);
    await userEvent.keyboard('{Enter}');
    await gone;
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('skipped');
  });

  it('one to four cards fit: a wide row wraps, a phone stacks without scrolling', async () => {
    const one: Landing[] = [THREE[0]];
    const four: Landing[] = [
      ...THREE,
      { card: REVENUE, target: { kind: 'money', policyIds: ['r'] } }
    ];
    for (const [width, height] of [
      [1280, 800],
      [800, 600],
      [375, 667]
    ]) {
      for (const landings of [one, four]) {
        const { view } = await atAccept({
          motion: 'reduced',
          landings,
          wide: width >= 768,
          viewport: [width, height]
        });
        const parts = [...page.getByTestId('reward-card').elements(), accept().element()].map((e) =>
          e.getBoundingClientRect()
        );
        const where = `${landings.length} cards at ${width}x${height}`;
        expect(parts).toHaveLength(landings.length + 1);
        for (const r of parts) {
          expect(r.left, where).toBeGreaterThanOrEqual(0);
          expect(r.top, where).toBeGreaterThanOrEqual(0);
          expect(r.right, where).toBeLessThanOrEqual(width);
          expect(r.bottom, where).toBeLessThanOrEqual(height);
        }
        const cards = parts.slice(0, -1);
        if (width === 1280) {
          // One row.
          for (const r of cards) expect(r.top, where).toBe(cards[0].top);
        }
        if (width === 800 && cards.length === 4) {
          // The row wraps.
          expect(cards[3].top, where).toBeGreaterThanOrEqual(cards[0].bottom);
        }
        if (width < 768 && cards.length > 1) {
          // Stacked: each card below the one before.
          for (let i = 1; i < cards.length; i++) {
            expect(cards[i].top, where).toBeGreaterThanOrEqual(cards[i - 1].bottom);
          }
        }
        await view.unmount();
      }
    }
  });

  it('a rowless card fades in place', async () => {
    const landings: Landing[] = [THREE[0], { card: EVERY, target: null }];
    const { spot, landed, onsettle, gone } = await atAccept({ motion: 'full', landings });
    await accept().click();
    await gone;
    expect(spot.mock.calls.map(([t]) => t.kind)).toEqual(['zoning']);
    expect(landed.mock.calls.map(([l]) => l.card.key)).toEqual(['transit-rail', 'every-policy']);
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('landed');
  });

  it('passes axe at accept, light and dark', async () => {
    await atAccept(reducedMotion);
    for (const value of ['light', 'dark']) {
      await media([{ name: 'prefers-color-scheme', value }]);
      const result = await axe.run(phase().element());
      expect(result.violations, value).toEqual([]);
    }
  });
});
