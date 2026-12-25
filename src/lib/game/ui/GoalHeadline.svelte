<!--
  The header's pinned goal: the round's result state (P19), pending, win or late. From sm line 1 the
  round's words, a bar (the homes at the playhead's month over the amount), line 2 what beating it
  brings or by how much it was early or late. Below sm one line from `words.phone`, from the bar's
  left up to the Menu, the bar under it: "homes" hides first as the box narrows, then the short
  count replaces the full one; the month is always shown, and the early or late part wraps beneath
  it when the line has no room for it (never cut off). A win carries the gift (with `ongift`), a
  30 px filled accent button that jiggles (still under reduced motion), and an accent border on top
  of its words. Win and late arriving after mount are announced in `goal-live`. With `panel` the
  lines are a button that opens it under the goal; without, plain text. The panel is a header
  overlay (`headerOverlay`): opening it closes the Menu and the reverse. It is not modal and holds
  nothing focusable. Escape and a press outside close it, and focus ends on the button. While the
  gift is being opened (`giftOpening`) it stays, disabled, with no jiggle or ring.
-->
<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { headerOverlay } from '$lib/shell/header-actions.svelte';
  import { useGame } from '../store.svelte';
  import { spanText } from '../rounds';
  import {
    EASE_OUT_BACK,
    GIFT_POP_MS,
    JIGGLE_MS,
    RIPPLE_MS,
    WIN_COUNT_MS,
    countUp
  } from './motion';
  import type { PinnedWords } from './round-words';

  interface GoalHeadlineProps {
    state: 'pending' | 'win' | 'late';
    words: PinnedWords;
    /** 0..1: homes at the playhead's month over the amount; clamped. */
    fill: number;
    ongift?: () => void;
    /** The gift is being opened (its reveal runs): drawn, but disabled and still. */
    giftOpening?: boolean;
    panel?: Snippet;
  }

  // `state` is the prop's name; `$state` is the rune, so it is read as `result`.
  let {
    state: result,
    words,
    fill,
    ongift,
    giftOpening = false,
    panel
  }: GoalHeadlineProps = $props();

  const game = useGame();
  const uid = $props.id();
  const panelId = `${uid}-panel`;
  let open = $state(false);
  let button = $state<HTMLButtonElement>();
  let box = $state<HTMLElement>();
  let area = $state<HTMLElement>();
  let giftButton = $state<HTMLButtonElement>();
  let ripple = $state<HTMLElement>();

  const openOnly = headerOverlay(panelId, () => (open = false));

  function toggle(): void {
    open = !open;
    if (open) openOnly();
  }

  /** Escape: unless a modal dialog or something above took the key first. */
  function onkeydown(e: KeyboardEvent): void {
    if (!open || e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.querySelector('dialog:modal')) return;
    open = false;
    button?.focus();
  }

  /**
   * A press outside the goal and its panel closes it. The pressed thing takes focus if it can; if
   * nothing does, focus goes back to the button once the press ends.
   */
  function onpointerdown(e: PointerEvent): void {
    const t = e.target as Node | null;
    if (!open || !t || box?.contains(t) || area?.contains(t)) return;
    open = false;
    if (document.querySelector('dialog:modal')) return;
    window.addEventListener(
      'pointerup',
      () => {
        const a = document.activeElement;
        if (!a || a === document.body) button?.focus();
      },
      { once: true }
    );
  }

  const shown = $derived(Math.max(0, Math.min(1, Number.isFinite(fill) ? fill : 0)));
  const gift = $derived(result === 'win' && ongift && words.gift ? words.gift : null);

  /** What the live region says: nothing for the state at mount, then each win or late arriving. */
  let live = $state('');
  let last: string | null = null;
  $effect(() => {
    const s = result;
    const said = words.live;
    untrack(() => {
      if (last === null || s === last) {
        last = s;
        return;
      }
      last = s;
      live = s === 'pending' ? '' : (said ?? '');
    });
  });

  // The win beat: a win arriving after mount (pending to win), motion allowed. A ripple leaves the
  // box, the gift pops in, line 2 counts up to the margin; `data-arrival` stays until all three
  // have finished. Reduced motion reads live and skips it: the state just changes.
  const reduced = new MediaQuery('(prefers-reduced-motion: reduce)');
  let arrival = $state(false);
  /** The months line 2 and the phone result show while counting; null when they show the words. */
  let counted = $state<number | null>(null);
  let before: string | null = null;
  let stopBeat: (() => void) | null = null;

  const line2 = $derived(counted === null ? words.line2 : `${spanText(counted)} early`);
  const phoneResult = $derived(
    counted === null ? words.phone.result : `${spanText(counted)} early`
  );

  async function playArrival(margin: number | null): Promise<void> {
    stopBeat?.();
    const ctl = new AbortController();
    const animations: Animation[] = [];
    stopBeat = () => {
      ctl.abort();
      for (const a of animations) a.cancel();
    };
    const mine = stopBeat;
    arrival = true;
    if (margin !== null) counted = 0;
    const done: Promise<unknown>[] = [];
    if (ripple) {
      const a = ripple.animate(
        [
          { transform: 'scale(1)', opacity: 0.9 },
          { transform: 'scale(1.25, 1.9)', opacity: 0 }
        ],
        { duration: RIPPLE_MS }
      );
      animations.push(a);
      done.push(a.finished);
    }
    if (giftButton) {
      const a = giftButton.animate(
        [{ transform: 'scale(0) rotate(-40deg)' }, { transform: 'scale(1) rotate(0deg)' }],
        { duration: GIFT_POP_MS, easing: EASE_OUT_BACK }
      );
      animations.push(a);
      done.push(a.finished);
    }
    if (margin !== null) {
      done.push(
        countUp({
          from: 0,
          to: margin,
          ms: WIN_COUNT_MS,
          signal: ctl.signal,
          onvalue: (v) => (counted = Math.round(v))
        })
      );
    }
    await Promise.allSettled(done);
    if (stopBeat !== mine) return;
    stopBeat = null;
    counted = null;
    arrival = false;
  }

  $effect(() => {
    const s = result;
    const margin = words.margin;
    untrack(() => {
      const was = before;
      before = s;
      if (was === 'pending' && s === 'win' && !reduced.current) void playArrival(margin);
      else if (s !== 'win' && stopBeat) {
        stopBeat();
        stopBeat = null;
        counted = null;
        arrival = false;
      }
    });
  });
  $effect(() => () => stopBeat?.());
</script>

{#snippet lines()}
  <span data-testid="goal-line1" class="truncate font-semibold max-sm:hidden">{words.line1}</span>
  <!-- One line when it fits; else the early or late part wraps beneath the first part, with no
       leading dot: the row starts one separator to the left of the clipped line, so a separator
       that begins a line falls outside it. -->
  <span
    data-testid="goal-phone"
    class="goal-phone block text-xs leading-tight font-semibold sm:hidden"
  >
    <span class="goal-wrap flex flex-wrap items-baseline">
      <span class="goal-first">
        <span class="goal-count">{words.phone.count}</span><span class="goal-short">
          {words.phone.short}
        </span><span class="goal-homes">{words.phone.homes}</span>
        <span class="goal-rest">{words.phone.rest}</span>
      </span>{#if words.phone.result !== ''}<span class="goal-tail">
          <span class="goal-sep"> · </span><span class="goal-result">{phoneResult}</span>
        </span>{/if}
    </span>
  </span>
  <span
    aria-hidden="true"
    data-testid="goal-bar"
    data-fill={Math.floor(shown * 100)}
    class="block h-1 w-full rounded-full bg-line dark:bg-line-dark"
  >
    <span
      class="block h-full rounded-full bg-accent transition-[width] duration-150 motion-reduce:transition-none dark:bg-accent-dark"
      style:width="{shown * 100}%"
    ></span>
  </span>
  <span
    data-testid="goal-line2"
    class={[
      'truncate text-xs leading-tight max-sm:hidden',
      result === 'win'
        ? 'font-bold text-accent dark:text-accent-dark'
        : 'font-medium text-ink-muted dark:text-ink-dark-muted'
    ]}
  >
    {line2}
  </span>
{/snippet}

<svelte:window {onkeydown} {onpointerdown} />

{#if !game.open}
  <span
    class="inline-flex min-w-0 max-sm:flex-1"
    data-testid="goal-headline"
    data-state={result}
    data-arrival={arrival ? 'running' : undefined}
  >
    <!-- At most 44 px: line 1 17.5, the bar 4, line 2 15 (text-xs sets its own 16 px line
         height, hence leading-tight), two 2 px gaps and the border; no vertical padding. The
         win's 30 px gift sits inside that: 30 + 2 border = 32 px, within the lines' height. -->
    <span
      bind:this={box}
      data-testid="goal-box"
      class={[
        'relative flex max-w-80 min-w-6 items-center gap-1 rounded-md border bg-surface px-2 text-sm leading-tight whitespace-nowrap text-ink tabular-nums max-sm:max-w-none max-sm:flex-1 max-sm:px-1 dark:bg-surface-dark dark:text-ink-dark',
        result === 'win'
          ? 'border-accent dark:border-accent-dark'
          : 'border-gray-300 dark:border-gray-600'
      ]}
    >
      <span bind:this={ripple} aria-hidden="true" class="goal-ripple"></span>
      {#if panel}
        <button
          bind:this={button}
          type="button"
          data-testid="goal-headline-button"
          class="flex min-w-0 flex-1 flex-col justify-center gap-0.5 self-stretch text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:focus-visible:outline-accent-dark"
          aria-expanded={open}
          aria-controls={panelId}
          onclick={toggle}
        >
          {@render lines()}
        </button>
      {:else}
        <span
          data-testid="goal-headline-button"
          class="flex min-w-0 flex-1 flex-col justify-center gap-0.5"
        >
          {@render lines()}
        </span>
      {/if}
      {#if gift}
        <!-- 30 px (size-[30px]), measured: the largest square that keeps the box at its 44 px
             ceiling beside the two lines, and the prototype's size; above the 24 px target. -->
        <button
          bind:this={giftButton}
          type="button"
          data-testid="goal-gift"
          class="goal-gift relative inline-flex size-[30px] shrink-0 items-center justify-center rounded-lg bg-accent text-on-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent enabled:hover:bg-accent-hover dark:bg-accent-dark dark:text-on-accent-dark dark:focus-visible:outline-accent-dark dark:enabled:hover:bg-accent-dark-hover"
          aria-label={gift}
          title={gift}
          disabled={giftOpening}
          style:animation-duration="{JIGGLE_MS}ms"
          style:--gift-period="{JIGGLE_MS}ms"
          onclick={() => ongift?.()}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none">
            <path
              d="M2.5 6.5h11v2.5h-11zM3.5 9v5h9V9M8 6.5V14M8 6.5C6.5 6.5 4.5 5.5 5 4s2.5-.5 3 2.5c.5-3 2.5-4 3-2.5s-1.5 2.5-3 2.5"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      {/if}
    </span>
    {#if panel}
      <div
        bind:this={area}
        id={panelId}
        class={open
          ? 'absolute top-full z-40 mt-1 max-w-sm rounded-lg border bg-surface p-3 shadow-lg dark:border-gray-700 dark:bg-chrome-dark'
          : 'hidden'}
      >
        {@render panel()}
      </div>
    {/if}
  </span>
  <span class="sr-only" aria-live="polite" data-testid="goal-live">{live}</span>
{/if}

<style>
  /* The phone line measures its own width: "homes" goes first, then the full count. */
  .goal-phone {
    /* The separator's width: the row starts this far left of the line, which clips it. */
    --goal-sep: 0.75em;
    container-type: inline-size;
    overflow: hidden;
  }
  .goal-short {
    display: none;
  }
  .goal-wrap {
    margin-left: calc(-1 * var(--goal-sep));
  }
  .goal-first {
    padding-left: var(--goal-sep);
  }
  .goal-sep {
    display: inline-block;
    width: var(--goal-sep);
    text-align: center;
  }
  @container (max-width: 17rem) {
    .goal-homes {
      display: none;
    }
  }
  @container (max-width: 13rem) {
    .goal-count {
      display: none;
    }
    .goal-short {
      display: inline;
    }
  }
  /* A 600 ms turn, the first 15% of the 4 s JIGGLE_MS period (set inline), then still. */
  .goal-gift {
    animation-name: goal-jiggle;
    animation-iteration-count: infinite;
    animation-timing-function: ease-in-out;
  }
  /* Being opened: still, no ring. */
  .goal-gift:disabled {
    animation: none;
    cursor: default;
  }
  .goal-gift:disabled::after {
    animation: none;
    opacity: 0;
  }
  @keyframes goal-jiggle {
    0%,
    15%,
    100% {
      transform: rotate(0);
    }
    3.75% {
      transform: rotate(-14deg);
    }
    7.5% {
      transform: rotate(12deg);
    }
    11.25% {
      transform: rotate(-6deg);
    }
  }
  /* A slow ring leaves the gift on the jiggle's period, drawing the eye without a sound. */
  .goal-gift::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    border: 2px solid var(--color-accent);
    pointer-events: none;
    animation: goal-pulse var(--gift-period) ease-out infinite;
  }
  @media (prefers-color-scheme: dark) {
    .goal-gift::after,
    .goal-ripple {
      border-color: var(--color-accent-dark);
    }
  }
  @keyframes goal-pulse {
    0%,
    20% {
      transform: scale(1);
      opacity: 0.7;
    }
    60%,
    100% {
      transform: scale(1.7);
      opacity: 0;
    }
  }
  /* The ripple of the win leaves the box (unseen until the win arrives). */
  .goal-ripple {
    opacity: 0;
    position: absolute;
    inset: -1px;
    border-radius: 6px;
    border: 2px solid var(--color-accent);
    pointer-events: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .goal-gift,
    .goal-gift::after {
      animation: none;
    }
  }
</style>
