/// <reference types="@vitest/browser-playwright" />
import { afterEach, describe, expect, it } from 'vitest';
import { nearestTop, scrollSettled } from './scroll-settle';

/** A 100 px box holding a 1000 px column, with a 20 px child at `childTop`. */
function boxWith(childTop: number) {
  const box = document.createElement('div');
  box.style.cssText = 'height: 100px; overflow-y: auto; position: relative';
  const column = document.createElement('div');
  column.style.cssText = 'height: 1000px; position: relative';
  const child = document.createElement('div');
  child.style.cssText = `position: absolute; top: ${childTop}px; height: 20px; width: 10px`;
  column.appendChild(child);
  box.appendChild(column);
  document.body.appendChild(box);
  return { box, child };
}

const scrolled = (box: HTMLElement) =>
  new Promise((resolve) => box.addEventListener('scroll', resolve, { once: true }));

afterEach(() => {
  document.body.replaceChildren();
});

describe('nearestTop', () => {
  it('a child below the box: its bottom and the pad at the box bottom', () => {
    const { box, child } = boxWith(300);
    expect(nearestTop(box, child)).toBe(300 + 20 + 8 - 100);
    expect(nearestTop(box, child, 0)).toBe(220);
  });

  it('a child above the box: its top less the pad at the box top', async () => {
    const { box, child } = boxWith(300);
    box.scrollTop = 600;
    await scrolled(box);
    expect(nearestTop(box, child)).toBe(292);
  });

  it('a child inside the box: the box stays where it is', async () => {
    const { box, child } = boxWith(300);
    box.scrollTop = 260;
    await scrolled(box);
    expect(nearestTop(box, child)).toBe(260);
  });
});

describe('scrollSettled', () => {
  it('a smooth scroll resolves with the box there', async () => {
    const { box } = boxWith(0);
    await scrollSettled(box, 300, 'smooth');
    // A scroll that reaches 300 within 1 px settles it.
    expect(Math.abs(box.scrollTop - 300)).toBeLessThanOrEqual(1);
  });

  it('a box already there resolves without a scroll event', async () => {
    const { box } = boxWith(0);
    box.scrollTop = 300;
    await scrolled(box);
    let events = 0;
    box.addEventListener('scroll', () => events++);
    await scrollSettled(box, 300, 'smooth');
    // A frame's scroll steps dispatch scroll events before its animation frame callbacks.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(box.scrollTop).toBe(300);
    expect(events).toBe(0);
  });
});
