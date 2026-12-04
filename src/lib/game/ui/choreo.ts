// The reveal's beats on Web Animations: each step is an animation (or a count) whose end is a
// promise, so a beat ends on its last step's `finished`, never on a timer. finishAll jumps every
// running step to its end and runs every later one at 0 ms.
import { countUp } from './motion';

export class Choreo {
  readonly #reduced: () => boolean;
  readonly #running = new Set<Animation>();
  readonly #abort = new AbortController();
  #skipping = false;
  readonly #skipped: Promise<void>;

  /** `reduced` is read at each step, so a change of the setting mid-sequence applies. */
  constructor(reduced: () => boolean) {
    this.#reduced = reduced;
    const signal = this.#abort.signal;
    this.#skipped = new Promise((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true })
    );
  }

  /** Resolves when finishAll runs: what a wait the Choreo does not run (a scroll) races. */
  get skipped(): Promise<void> {
    return this.#skipped;
  }

  get skipping(): boolean {
    return this.#skipping;
  }

  get #instant(): boolean {
    return this.#skipping || this.#reduced();
  }

  /** el.animate(...).finished, at 0 ms while reduced or skipping; resolves, never rejects. */
  animate(el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): Promise<void> {
    const timing = this.#instant ? { ...options, duration: 0, delay: 0, endDelay: 0 } : options;
    const animation = el.animate(keyframes, timing);
    this.#running.add(animation);
    return animation.finished.then(
      () => void this.#running.delete(animation),
      () => void this.#running.delete(animation)
    );
  }

  /** Task 3's countUp, with a signal finishAll aborts, and ms 0 while reduced or skipping. */
  count(from: number, to: number, ms: number, onvalue: (value: number) => void): Promise<void> {
    return countUp({
      from,
      to,
      ms: this.#instant ? 0 : ms,
      onvalue,
      signal: this.#abort.signal
    });
  }

  /** Every running step jumps to its end now; later steps run at 0 ms. */
  finishAll(): void {
    this.#skipping = true;
    this.#abort.abort();
    for (const animation of this.#running) {
      try {
        animation.finish();
      } catch {
        // An animation that cannot finish (infinite, or paused at rate 0) is cancelled instead.
        animation.cancel();
      }
    }
  }
}
