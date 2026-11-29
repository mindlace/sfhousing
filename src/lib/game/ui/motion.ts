/** The win's gift jiggles once every period: a 600 ms turn (the keyframes' first 15%), then
 *  still. */
export const JIGGLE_MS = 4000;

/** The win in the header: line 2 counts up to the margin, the ripple leaves the box, the gift
 *  pops in. */
export const WIN_COUNT_MS = 500;
export const RIPPLE_MS = 700;
export const GIFT_POP_MS = 480;

/** A card lands on its row: the row's label and lane flash in the kind's colour, its New pill
 *  (below md the kind's new count) pops. */
export const ROW_FLASH_MS = 1400;
export const PILL_POP_MS = 360;

/** Overshoots a little: the gift pop and the box. */
export const EASE_OUT_BACK = 'cubic-bezier(.2,.9,.3,1.25)';
/** A soft settle. */
export const EASE_SOFT = 'cubic-bezier(.2,.7,.2,1)';
/** A card in flight: slow out, quick in. */
export const EASE_FLIGHT = 'cubic-bezier(.5,0,.6,1)';

/**
 * onvalue on each animation frame, ease-out cubic from `from` to `to` over `ms`; at once to `to`
 * when ms is 0 or `signal` aborts; resolves after the value `to` was reported.
 */
export function countUp(o: {
  from: number;
  to: number;
  ms: number;
  onvalue: (value: number) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { from, to, ms, onvalue, signal } = o;
  return new Promise((resolve) => {
    let frame = 0;
    let finished = false;
    const end = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(frame);
      signal?.removeEventListener('abort', end);
      onvalue(to);
      resolve();
    };
    if (ms <= 0 || signal?.aborted) return end();
    signal?.addEventListener('abort', end, { once: true });
    let start: number | null = null;
    const tick = (now: number) => {
      if (finished) return;
      start ??= now;
      const k = Math.min(1, (now - start) / ms);
      if (k >= 1) return end();
      onvalue(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      if (finished) return;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });
}
