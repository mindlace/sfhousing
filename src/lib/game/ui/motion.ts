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

/** The box (beat 2): it scales in, shakes, its lid comes up, confetti fly out. */
export const BOX_IN_MS = 320;
export const BOX_SHAKE_MS = 440;
export const LID_OPEN_MS = 280;
export const CONFETTI_COUNT = 28;
/** Each confetto flies for this, plus up to CONFETTI_SPREAD_MS more. */
export const CONFETTI_MS = 800;
export const CONFETTI_SPREAD_MS = 400;

/** The deal (beat 3): the cards fly out of the box face down, one after another; the box fades. */
export const DEAL_MS = 520;
export const DEAL_GAP_MS = 90;
export const BOX_FADE_MS = 320;
export const BOX_FADE_DELAY_MS = 200;

/** The turn (beat 4): each card turns over; from its half turn, its icon draws (path by path), a
 *  shine crosses and its figure counts up. */
export const TURN_MS = 560;
export const TURN_GAP_MS = 200;
export const ICON_DRAW_MS = 520;
export const ICON_STROKE_GAP_MS = 80;
export const SHINE_MS = 700;
export const COUNT_MS = 600;

/** Accept pops in (beat 5), as a New pill does. */
export const ACCEPT_POP_MS = PILL_POP_MS;

/** The landing (beat 6): the backdrop clears; below md the cards first shrink and drop; each card
 *  flies to its row. */
export const BACKDROP_MS = 300;
export const ROW_DROP_MS = 380;
/** The cards' scale below md while they wait at the bottom. */
export const ROW_DROP_SCALE = 0.5;
export const FLIGHT_MS = 520;
/** A card ends its flight this far into its row at most (px), at this scale and opacity. */
export const FLIGHT_INSET_PX = 90;
export const FLIGHT_SCALE = 0.1;
export const FLIGHT_OPACITY = 0.4;
/** After a card lands, the next flies this long after its row starts to flash: the flash runs on
 *  under the next flight. */
export const LAND_GAP_MS = 240;

/** The settle: the ruler's goal flag slides from the old target to the new one. */
export const GOAL_SLIDE_MS = 600;

/** The lid's spring: overshoots more than the box. */
export const EASE_LID = 'cubic-bezier(.2,.9,.3,1.5)';
/** The icon drawing, the shine and the backdrop clearing: the platform's ease-out. */
export const EASE_OUT = 'ease-out';
/** The confetti: fast out, long glide. */
export const EASE_CONFETTI = 'cubic-bezier(.1,.7,.3,1)';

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
