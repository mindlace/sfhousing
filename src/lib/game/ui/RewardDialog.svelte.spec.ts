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
import { fastMotion } from './test/fast-motion';
import RewardDialogHost from './test/RewardDialogHost.svelte';

// A test that acts in the middle of an animation holds that animation first (recordAnimations).
vi.mock('./motion', async (orig) => fastMotion(await orig<typeof import('./motion')>()));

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
  vi.restoreAllMocks();
  await media([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-reduced-motion', value: 'reduce' }
  ]);
});

const phase = () => page.getByTestId('reward-dialog');

/** What the box arrives with, and what a card flies with: the first animation of each beat. */
const BOX = '[data-testid=reward-box]';
const FLIGHT = '[data-testid=reward-cards] > .slot';

/**
 * The duration of every Element.animate call from now on, in order. With `hold`, the first one on
 * such an element is paused, so its beat lasts until `release`, or until a skip finishes it: the
 * test then acts inside the beat however slow the machine.
 */
function recordAnimations(hold?: string): { durations: number[]; release: () => void } {
  const durations: number[] = [];
  let held: Animation | null = null;
  const original = Element.prototype.animate;
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (
    this: Element,
    keyframes,
    options
  ) {
    durations.push(typeof options === 'number' ? options : Number(options?.duration ?? 0));
    const animation = original.call(this, keyframes, options);
    if (hold !== undefined && held === null && this.matches(hold)) {
      held = animation;
      animation.pause();
    }
    return animation;
  });
  return {
    durations,
    release: () => {
      if (held === null) throw new Error(`nothing held on ${hold}`);
      held.play();
    }
  };
}

/** Where each card's flight ended (its slot's centre) beside where it was aimed: the target's
 *  left, at most 90 px in, at its middle. */
function recordFlightEnds(landed: ReturnType<typeof vi.fn>) {
  const ends: { key: string; dx: number; dy: number }[] = [];
  landed.mockImplementation((l: Landing) => {
    if (l.target === null) return;
    const card = document.querySelector(`[data-testid=reward-card][data-kind=${l.card.kind}]`)!;
    const slot = card.parentElement!.getBoundingClientRect();
    const target = document
      .querySelector(`[data-testid=target-${l.target.kind}]`)!
      .getBoundingClientRect();
    ends.push({
      key: l.card.key,
      dx: slot.left + slot.width / 2 - (target.left + Math.min(target.width / 2, 90)),
      dy: slot.top + slot.height / 2 - (target.top + target.height / 2)
    });
  });
  return ends;
}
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
    bottomInset?: number;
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
    props: { reveal, wide, spot, landed, onsettle, onclose, bottomInset: o.bottomInset }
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
    const { release } = recordAnimations(BOX);
    await mount(fullMotion);
    await waitPhase('box');
    await expect.element(phase()).toHaveFocus();
    release();
    await waitPhase('deal');
    expect(document.activeElement).toBe(dialogEl());
    await waitPhase('accept');
  });

  it('a press during the box jumps to accept with every card face up', async () => {
    const { durations } = recordAnimations(BOX);
    await mount(fullMotion);
    await waitPhase('box');
    await expect.element(phase()).toBeVisible();
    let pressedAt = -1;
    window.addEventListener('pointerdown', () => (pressedAt = durations.length), {
      capture: true,
      once: true
    });
    await phase().click();
    await waitPhase('accept');
    // Every step after the press ran at 0 ms: the box was skipped, not played out.
    expect(pressedAt).toBeGreaterThanOrEqual(0);
    const after = durations.slice(pressedAt);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((ms) => ms !== 0)).toEqual([]);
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
    const { durations, release } = recordAnimations(BOX);
    await mount(fullMotion);
    await waitPhase('box');
    // Shown (after its fonts), so the key reaches an open dialog mid-box.
    await expect.element(phase()).toBeVisible();
    expect(dialogEl()!.open).toBe(true);
    const seen = recordPhases();
    const keyedAt = durations.length;
    dialogEl()!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true })
    );
    release();
    await waitPhase('accept');
    expect(seen).toEqual(['box', 'deal', 'turn', 'accept']);
    // The deal and the turn still played at their lengths.
    expect(durations.slice(keyedAt).filter((ms) => ms > 0).length).toBeGreaterThan(0);
  });

  it('Accept lands each card in order, then the dialog closes', async () => {
    const { reveal, landed, onsettle, spot, gone } = await atAccept();
    const ends = recordFlightEnds(landed);
    const { release } = recordAnimations(FLIGHT);
    await accept().click();
    await waitPhase('land');
    await expect.element(accept()).not.toBeVisible();
    release();
    await gone;
    expect(ends).toHaveLength(3);
    for (const end of ends) {
      expect(Math.abs(end.dx), end.key).toBeLessThan(1);
      expect(Math.abs(end.dy), end.key).toBeLessThan(1);
    }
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
    const landing = waitPhase('land');
    await accept().click();
    await landing;
    await gone;
    expect(landed).toHaveBeenCalledTimes(3);
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('landed');
  });

  it('a landscape phone scrolls to Accept, and the cards still land on their targets', async () => {
    const { landed, onsettle, gone } = await mount({
      motion: 'full',
      wide: false,
      viewport: [667, 375]
    });
    const ends = recordFlightEnds(landed);
    await waitPhase('accept');
    const dialog = dialogEl()!;
    // Taller than the viewport: the dialog scrolls rather than clipping Accept.
    expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight);
    await accept().click();
    expect(dialog.scrollTop).toBeGreaterThan(0);
    await gone;
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('landed');
    expect(ends).toHaveLength(3);
    for (const end of ends) {
      expect(Math.abs(end.dx), end.key).toBeLessThan(1);
      expect(Math.abs(end.dy), end.key).toBeLessThan(1);
    }
  });

  it('a press during the landing settles at once: onsettle skipped', async () => {
    const { landed, onsettle, onclose, gone, runningAtSettle } = await atAccept();
    recordAnimations(FLIGHT);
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
    recordAnimations(FLIGHT);
    await accept().click();
    await waitPhase('land');
    await userEvent.keyboard('a');
    await gone;
    expect(onsettle).toHaveBeenCalledExactlyOnceWith('skipped');
  });

  it('a width change during the landing skips', async () => {
    const { onsettle, gone, view, runningAtSettle } = await atAccept();
    recordAnimations(FLIGHT);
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

  describe('the bottom the page takes (its dock)', () => {
    const rowBox = () => page.getByTestId('reward-cards').element().getBoundingClientRect();
    const acceptBox = () => accept().element().getBoundingClientRect();
    /** The middle of the cards and Accept together. */
    const middle = () => (rowBox().top + acceptBox().bottom) / 2;

    it('from md the cards and Accept centre in the room above it', async () => {
      await atAccept({ ...reducedMotion, bottomInset: 300 });
      expect(rowBox().bottom).toBeLessThanOrEqual(800 - 300);
      expect(acceptBox().bottom).toBeLessThanOrEqual(800 - 300);
      expect(Math.abs(middle() - (800 - 300) / 2)).toBeLessThanOrEqual(12);
    });

    it('from md with too little room above it, they centre in the viewport', async () => {
      await atAccept({ ...reducedMotion, bottomInset: 650 });
      expect(Math.abs(middle() - 800 / 2)).toBeLessThanOrEqual(12);
    });

    it('below md it is not used: they centre in the viewport', async () => {
      await atAccept({ ...reducedMotion, wide: false, bottomInset: 300 });
      expect(Math.abs(middle() - 667 / 2)).toBeLessThanOrEqual(12);
    });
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
      [375, 667],
      [667, 375]
    ]) {
      for (const landings of [one, four]) {
        const { view } = await atAccept({
          motion: 'reduced',
          landings,
          wide: width >= 768,
          viewport: [width, height]
        });
        const where = `${landings.length} cards at ${width}x${height}`;
        const dialog = dialogEl()!;
        const fits = dialog.scrollHeight <= dialog.clientHeight;
        // Only the landscape phone may be taller than the viewport; it scrolls, it never clips.
        if (height >= 600) expect(fits, where).toBe(true);
        if (!fits) dialog.scrollTop = dialog.scrollHeight;
        const measure = () =>
          [...page.getByTestId('reward-card').elements(), accept().element()].map((e) =>
            e.getBoundingClientRect()
          );
        const parts = measure();
        expect(parts).toHaveLength(landings.length + 1);
        // Accept is in view (scrolled to, when the content is taller than the viewport).
        const button = parts.at(-1)!;
        expect(button.top, where).toBeGreaterThanOrEqual(0);
        expect(button.bottom, where).toBeLessThanOrEqual(height);
        for (const r of fits ? parts : parts.slice(0, -1)) {
          expect(r.left, where).toBeGreaterThanOrEqual(0);
          expect(r.right, where).toBeLessThanOrEqual(width);
          if (fits) {
            expect(r.top, where).toBeGreaterThanOrEqual(0);
            expect(r.bottom, where).toBeLessThanOrEqual(height);
          }
        }
        const cards = parts.slice(0, -1);
        if (width === 667 && landings.length === 4) expect(fits, where).toBe(false);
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
