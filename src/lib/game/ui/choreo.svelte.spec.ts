/// <reference types="@vitest/browser-playwright" />
// The reveal's beats on Web Animations: each step ends on its animation's own `finished`, and
// finishAll jumps every running step to its end.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Choreo } from './choreo';

let boxes: HTMLElement[] = [];

function box(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText = 'width: 40px; height: 40px; background: gray';
  document.body.appendChild(el);
  boxes.push(el);
  return el;
}

afterEach(() => {
  for (const el of boxes) el.remove();
  boxes = [];
});

const FADE: Keyframe[] = [{ opacity: 1 }, { opacity: 0.2 }];

describe('Choreo', () => {
  it('animate resolves once its animation has finished', async () => {
    const choreo = new Choreo(() => false);
    const el = box();
    const done = choreo.animate(el, FADE, { duration: 60 });
    expect(el.getAnimations()).toHaveLength(1);
    await done;
    expect(document.getAnimations()).toHaveLength(0);
  });

  it('finishAll during a 10 s animation resolves it', async () => {
    const choreo = new Choreo(() => false);
    const el = box();
    const done = choreo.animate(el, FADE, { duration: 10_000 });
    expect(choreo.skipping).toBe(false);
    choreo.finishAll();
    expect(choreo.skipping).toBe(true);
    await done;
    expect(document.getAnimations()).toHaveLength(0);
  });

  it('after finishAll a new animate resolves with no running animation', async () => {
    const choreo = new Choreo(() => false);
    choreo.finishAll();
    const el = box();
    await choreo.animate(el, FADE, { duration: 10_000, delay: 5_000 });
    expect(document.getAnimations()).toHaveLength(0);
  });

  it('runs at 0 ms while reduced', async () => {
    const choreo = new Choreo(() => true);
    const el = box();
    const animate = vi.spyOn(el, 'animate');
    const done = choreo.animate(el, FADE, { duration: 10_000, delay: 5_000 });
    const timing = animate.mock.results[0].value.effect.getComputedTiming();
    expect(timing?.duration).toBe(0);
    expect(timing?.delay).toBe(0);
    await done;
  });

  it('resolves, never rejects, when the animation is cancelled', async () => {
    const choreo = new Choreo(() => false);
    const el = box();
    const done = choreo.animate(el, FADE, { duration: 10_000 });
    el.getAnimations()[0].cancel();
    await expect(done).resolves.toBeUndefined();
  });

  it('count reports a running value, then the end on finishAll', async () => {
    const choreo = new Choreo(() => false);
    const seen: number[] = [];
    let below!: () => void;
    const running = new Promise<void>((resolve) => (below = resolve));
    const done = choreo.count(0, 16, 600, (value) => {
      seen.push(value);
      if (value < 16) below();
    });
    await running;
    choreo.finishAll();
    await done;
    expect(seen.at(-1)).toBe(16);
    expect(seen.some((value) => value < 16)).toBe(true);
  });

  it('count runs at once after finishAll', async () => {
    const choreo = new Choreo(() => false);
    choreo.finishAll();
    const seen: number[] = [];
    await choreo.count(0, 16, 600, (value) => seen.push(value));
    expect(seen).toEqual([16]);
  });

  it('skipped resolves on finishAll, not before', async () => {
    const choreo = new Choreo(() => false);
    let resolved = false;
    const skipped = choreo.skipped.then(() => (resolved = true));
    await Promise.resolve();
    expect(resolved).toBe(false);
    choreo.finishAll();
    await skipped;
    expect(resolved).toBe(true);
  });
});
