/**
 * Scrolling a box to a place and knowing when it got there: by the scroll's own events, never a
 * timer.
 */

/** The `scrollTop` of `box` that just shows `el` with `pad` px around it; the current one when it
 *  shows already. Clamped to the box's scroll range. */
export function nearestTop(box: HTMLElement, el: HTMLElement, pad = 8): number {
  const current = box.scrollTop;
  const boxTop = box.getBoundingClientRect().top + box.clientTop;
  const rect = el.getBoundingClientRect();
  const top = rect.top - boxTop + current;
  const bottom = rect.bottom - boxTop + current;
  let next = current;
  if (top - pad < current) next = top - pad;
  else if (bottom + pad > current + box.clientHeight) next = bottom + pad - box.clientHeight;
  return Math.round(Math.max(0, Math.min(next, box.scrollHeight - box.clientHeight)));
}

const topOf = (box: HTMLElement | Window) => (box instanceof Window ? box.scrollY : box.scrollTop);
const maxTopOf = (box: HTMLElement | Window) =>
  box instanceof Window
    ? document.documentElement.scrollHeight - box.innerHeight
    : box.scrollHeight - box.clientHeight;

/**
 * Scrolls `box` to `top` (clamped to its range). Resolves at once when it is there already; else
 * on `scrollend`, on a `scroll` that reaches `top` within 1 px, or when the player takes over
 * (`wheel`, `touchstart`).
 */
export function scrollSettled(
  box: HTMLElement | Window,
  top: number,
  behavior: ScrollBehavior
): Promise<void> {
  const target = Math.max(0, Math.min(top, maxTopOf(box)));
  if (Math.abs(topOf(box) - target) <= 1) return Promise.resolve();
  return new Promise((resolve) => {
    const settle = () => {
      box.removeEventListener('scrollend', settle);
      box.removeEventListener('scroll', onscroll);
      box.removeEventListener('wheel', settle);
      box.removeEventListener('touchstart', settle);
      resolve();
    };
    const onscroll = () => {
      if (Math.abs(topOf(box) - target) <= 1) settle();
    };
    box.addEventListener('scrollend', settle);
    box.addEventListener('scroll', onscroll);
    box.addEventListener('wheel', settle, { passive: true });
    box.addEventListener('touchstart', settle, { passive: true });
    box.scrollTo({ top: target, behavior });
  });
}
