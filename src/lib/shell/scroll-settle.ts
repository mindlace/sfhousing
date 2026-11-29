/**
 * Scrolling a box to a place and knowing when it got there: by the scroll's own events, never a
 * timer.
 */

const topOf = (box: HTMLElement | Window) => (box instanceof Window ? box.scrollY : box.scrollTop);
const maxTopOf = (box: HTMLElement | Window) =>
  box instanceof Window
    ? document.documentElement.scrollHeight - box.innerHeight
    : box.scrollHeight - box.clientHeight;

/** The box `el` scrolls in: its nearest ancestor that scrolls (overflow-y auto, scroll or overlay,
 *  with more content than room), else the window. */
export function scrollerOf(el: HTMLElement): HTMLElement | Window {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (/auto|scroll|overlay/.test(overflowY) && at.scrollHeight > at.clientHeight) return at;
  }
  return window;
}

/** The scroll top of `box` (an element or the window) that just shows `el` with `pad` px around
 *  it; the current one when it shows already. Clamped to the box's scroll range. */
export function nearestTop(box: HTMLElement | Window, el: HTMLElement, pad = 8): number {
  const current = topOf(box);
  const viewTop = box instanceof Window ? 0 : box.getBoundingClientRect().top + box.clientTop;
  const viewHeight = box instanceof Window ? box.innerHeight : box.clientHeight;
  const rect = el.getBoundingClientRect();
  const top = rect.top - viewTop + current;
  const bottom = rect.bottom - viewTop + current;
  let next = current;
  if (top - pad < current) next = top - pad;
  else if (bottom + pad > current + viewHeight) next = bottom + pad - viewHeight;
  return Math.round(Math.max(0, Math.min(next, maxTopOf(box))));
}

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
