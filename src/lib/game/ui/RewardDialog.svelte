<!--
  The gift opens (docs/dev/game.md): a native modal over the whole viewport with a transparent
  surface. The box arrives, shakes and opens with confetti ('box'); the cards fly out of it face
  down ('deal'); they turn over, each icon drawing, a shine crossing, the figure counting ('turn');
  one Accept shows and takes focus ('accept'). From md they centre in the room above the page's
  dock (`bottomInset`) when they fit there, else in the viewport. Accept clears the backdrop and
  flies each card to the target the page spots for it ('land'); the next card flies LAND_GAP_MS
  after the page starts the row's flash. Then it asks the page to settle; when the reveal is
  'settled' the dialog closes and calls `onclose`, and its parent unmounts it.

  A press or a key (not a key's auto-repeat) during the box, the deal or the turn jumps to Accept
  with every card face up; during the landing it, or `wide` changing, finishes the flight in
  progress and skips the rest. Escape and Enter press Accept; Tab stays on it. Reduced motion
  opens at Accept (the reveal starts there) and Accept settles at once. Every beat ends on its
  animations' `finished` (Choreo), never on a timer.
-->
<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { BUTTON_PRIMARY } from '$lib/shell/ui';
  import type { GiftReveal } from '../reveal/gift-reveal.svelte';
  import {
    REVEAL_PHASES,
    runLanding,
    type Landing,
    type LandingTarget,
    type RevealPhase
  } from '../reveal/plan';
  import type { RewardCard as RewardCardData } from '../reward-cards';
  import { Choreo } from './choreo';
  import {
    ACCEPT_POP_MS,
    BOX_FADE_DELAY_MS,
    BOX_FADE_MS,
    BOX_IN_MS,
    BOX_SHAKE_MS,
    BACKDROP_MS,
    CONFETTI_COUNT,
    CONFETTI_MS,
    CONFETTI_SPREAD_MS,
    COUNT_MS,
    DEAL_GAP_MS,
    DEAL_MS,
    EASE_CONFETTI,
    EASE_FLIGHT,
    EASE_LID,
    EASE_OUT,
    EASE_OUT_BACK,
    EASE_SOFT,
    FLIGHT_INSET_PX,
    FLIGHT_MS,
    FLIGHT_OPACITY,
    FLIGHT_SCALE,
    ICON_DRAW_MS,
    ICON_STROKE_GAP_MS,
    LAND_GAP_MS,
    LID_OPEN_MS,
    ROW_DROP_MS,
    ROW_DROP_SCALE,
    SHINE_MS,
    TURN_GAP_MS,
    TURN_MS
  } from './motion';
  import RewardCard from './RewardCard.svelte';
  import { loadRewardFonts } from './reward-fonts';

  interface RewardDialogProps {
    reveal: GiftReveal;
    /** (min-width: 768px), live. */
    wide: boolean;
    /** From md, the viewport's bottom the page takes (its dock), in px: the cards and Accept
     *  centre in the room above it when they fit there, else in the viewport. */
    bottomInset?: number;
    spot: (target: LandingTarget) => Promise<HTMLElement | null>;
    landed: (landing: Landing) => Promise<void>;
    /** The page settles the reveal; the dialog closes on 'settled'. */
    onsettle: (how: 'landed' | 'skipped') => void;
    /** After close: the page moves focus. */
    onclose: () => void;
  }

  let {
    reveal,
    wide,
    bottomInset = 0,
    spot,
    landed,
    onsettle,
    onclose
  }: RewardDialogProps = $props();

  const reducedMotion = new MediaQuery('(prefers-reduced-motion: reduce)');
  const reduced = () => reducedMotion.current;
  /** Beats 2 to 4, and the landing: a skip of one does not skip the other. */
  const opening = new Choreo(reduced);
  const landing = new Choreo(reduced);

  // svelte-ignore state_referenced_locally
  const { cards } = reveal;
  // svelte-ignore state_referenced_locally
  const startsFaceUp = REVEAL_PHASES.indexOf(reveal.phase) >= REVEAL_PHASES.indexOf('accept');

  let faces = $state<('up' | 'down')[]>(cards.map(() => (startsFaceUp ? 'up' : 'down')));
  let turning = $state<boolean[]>(cards.map(() => false));
  let shown = $state<(number | undefined)[]>(cards.map(() => undefined));
  /** Cards that have flown or faded: hidden, still holding their place. */
  let flown = $state<boolean[]>(cards.map(() => false));
  // svelte-ignore state_referenced_locally
  let confettiOn = $state(reveal.phase === 'box');

  let dialog = $state<HTMLDialogElement | null>(null);
  let box = $state<HTMLElement | null>(null);
  let lid = $state<SVGGElement | null>(null);
  let row = $state<HTMLElement | null>(null);
  let acceptButton = $state<HTMLButtonElement | null>(null);
  /** The viewport's height, and the cards with Accept: what decides whether they fit above the
   *  page's dock. */
  let viewportHeight = $state(0);
  let contentHeight = $state(0);
  let content = $state<HTMLElement | null>(null);
  /** The dialog's own padding (p-3). */
  const EDGE = 12;
  const lift = $derived(
    wide &&
      bottomInset > 0 &&
      contentHeight > 0 &&
      contentHeight + 2 * EDGE <= viewportHeight - bottomInset
      ? bottomInset
      : 0
  );
  const slots = $state<HTMLElement[]>([]);
  const confetti = $state<HTMLElement[]>([]);
  const CONFETTI_KINDS = ['zoning', 'permitting', 'money'] as const;

  let destroyed = false;
  let accepted = false;
  let closed = false;
  /** `wide` when the landing began: a change mid-landing skips it. */
  let wideAtLand = true;

  const at = (phase: RevealPhase) => REVEAL_PHASES.indexOf(phase);
  const opens = (phase: RevealPhase) => phase === 'box' || phase === 'deal' || phase === 'turn';

  /** Forward to `next` unless the reveal is already there or past it (settled from outside). */
  function advance(next: RevealPhase): boolean {
    if (destroyed || at(reveal.phase) >= at(next)) return false;
    reveal.to(next);
    return true;
  }

  const cardEl = (i: number) => slots[i].querySelector<HTMLElement>('[data-testid=reward-card]')!;

  /** A card's keyframes out of a point (the box) to its place. */
  function fromPoint(node: Element, from: DOMRect, spin: number): Keyframe[] {
    const to = node.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    return [
      { transform: `translate(${dx}px, ${dy}px) scale(.15) rotate(${spin}deg)`, opacity: 0 },
      { transform: 'translate(0, 0) scale(1) rotate(0deg)', opacity: 1 }
    ];
  }

  function throwConfetti(): void {
    const throws = confetti.map((piece) => {
      const angle = Math.random() * Math.PI * 2;
      const distance = 90 + Math.random() * 200;
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance + 60;
      const spin = Math.random() * 720 - 360;
      return opening.animate(
        piece,
        [
          { transform: 'translate(-50%, -50%) rotate(0deg)', opacity: 1 },
          {
            transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px)) rotate(${spin}deg)`,
            opacity: 0
          }
        ],
        {
          duration: CONFETTI_MS + Math.random() * CONFETTI_SPREAD_MS,
          easing: EASE_CONFETTI,
          fill: 'forwards'
        }
      );
    });
    void Promise.all(throws).then(() => (confettiOn = false));
  }

  /** Card i turns over; from its half turn its icon draws, the shine crosses, the figure counts. */
  function turnCard(i: number): Promise<unknown> {
    const card = cardEl(i);
    const start = i * TURN_GAP_MS;
    const half = start + TURN_MS / 2;
    const steps: Promise<void>[] = [
      opening.animate(card, [{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(0deg)' }], {
        duration: TURN_MS,
        delay: start,
        easing: EASE_SOFT,
        fill: 'backwards'
      })
    ];
    card.querySelectorAll('[data-testid=reward-art] path').forEach((path, j) => {
      steps.push(
        opening.animate(path, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
          duration: ICON_DRAW_MS,
          delay: half + j * ICON_STROKE_GAP_MS,
          easing: EASE_OUT,
          fill: 'backwards'
        })
      );
    });
    const shine = card.querySelector('[data-testid=reward-shine]');
    if (shine !== null) {
      steps.push(
        opening.animate(
          shine,
          [{ transform: 'translateX(-130%)' }, { transform: 'translateX(130%)' }],
          { duration: SHINE_MS, delay: half, easing: EASE_OUT }
        )
      );
    }
    const figure = cards[i].figure;
    if (figure !== null) {
      // A spacer with no keyframes holds the count until the half turn.
      steps.push(
        opening
          .animate(card, [], { duration: half })
          .then(() => opening.count(0, figure.amount, COUNT_MS, (v) => (shown[i] = Math.round(v))))
      );
    }
    return Promise.all(steps);
  }

  async function play(): Promise<void> {
    if (box === null || lid === null) return;
    await opening.animate(
      box,
      [
        { transform: 'scale(.2)', opacity: 0 },
        { transform: 'scale(1)', opacity: 1 }
      ],
      { duration: BOX_IN_MS, easing: EASE_OUT_BACK }
    );
    await opening.animate(
      box,
      [
        { rotate: '0deg' },
        { rotate: '-10deg' },
        { rotate: '9deg' },
        { rotate: '-6deg' },
        { rotate: '0deg' }
      ],
      { duration: BOX_SHAKE_MS, easing: EASE_SOFT }
    );
    throwConfetti();
    await opening.animate(
      lid,
      [{ transform: 'none' }, { transform: 'rotate(-30deg) translateY(-3px)' }],
      { duration: LID_OPEN_MS, easing: EASE_LID, fill: 'forwards' }
    );

    if (!advance('deal')) return;
    await tick();
    const from = box.getBoundingClientRect();
    const deal = slots.map((slot, i) =>
      opening.animate(slot, fromPoint(slot, from, -24 + i * 24), {
        duration: DEAL_MS,
        delay: i * DEAL_GAP_MS,
        easing: EASE_OUT_BACK,
        fill: 'backwards'
      })
    );
    deal.push(
      opening.animate(
        box,
        [
          { transform: 'scale(1)', opacity: 1 },
          { transform: 'scale(1.6)', opacity: 0 }
        ],
        { duration: BOX_FADE_MS, delay: BOX_FADE_DELAY_MS, fill: 'forwards' }
      )
    );
    await Promise.all(deal);

    if (!advance('turn')) return;
    faces = cards.map(() => 'up');
    turning = cards.map(() => true);
    shown = cards.map((card) => (card.figure === null ? undefined : 0));
    await tick();
    await Promise.all(cards.map((_, i) => turnCard(i)));
    turning = cards.map(() => false);
    shown = cards.map(() => undefined);

    if (!advance('accept')) return;
    await showAccept();
  }

  async function showAccept(): Promise<void> {
    await tick();
    if (acceptButton === null) return;
    // Not preventScroll: where the dialog scrolls (a landscape phone), focus brings Accept into view.
    acceptButton.focus();
    void opening.animate(acceptButton, [{ transform: 'scale(.3)' }, { transform: 'scale(1)' }], {
      duration: ACCEPT_POP_MS,
      easing: EASE_OUT_BACK
    });
  }

  /** Below md: the cards shrink to half size and drop to the bottom before they fly. */
  async function dropRow(): Promise<void> {
    if (row === null || dialog === null) return;
    const room = dialog.getBoundingClientRect();
    const cardsBox = row.getBoundingClientRect();
    const shift = `translateY(${room.bottom - 12 - cardsBox.bottom}px) scale(${ROW_DROP_SCALE})`;
    await landing.animate(row, [{ transform: 'none' }, { transform: shift }], {
      duration: ROW_DROP_MS,
      easing: EASE_SOFT,
      fill: 'forwards'
    });
  }

  /** The card flies to the target's left (at most FLIGHT_INSET_PX in) and shrinks into it, or
   *  with no target fades in place; then it is hidden. `held` is the row's own scale. */
  async function fly(card: RewardCardData, to: HTMLElement | null, held: number): Promise<void> {
    const i = cards.findIndex((c) => c.key === card.key);
    const slot = slots[i];
    if (to === null) {
      await landing.animate(slot, [{ opacity: 1 }, { opacity: 0 }], {
        duration: FLIGHT_MS,
        easing: EASE_SOFT,
        fill: 'forwards'
      });
    } else {
      const a = slot.getBoundingClientRect();
      const b = to.getBoundingClientRect();
      const dx = (b.left + Math.min(b.width / 2, FLIGHT_INSET_PX) - (a.left + a.width / 2)) / held;
      const dy = (b.top + b.height / 2 - (a.top + a.height / 2)) / held;
      await landing.animate(
        slot,
        [
          { transform: 'translate(0, 0) scale(1)', opacity: 1 },
          {
            transform: `translate(${dx}px, ${dy}px) scale(${FLIGHT_SCALE})`,
            opacity: FLIGHT_OPACITY
          }
        ],
        { duration: FLIGHT_MS, easing: EASE_FLIGHT, fill: 'forwards' }
      );
    }
    flown[i] = true;
  }

  async function pressAccept(): Promise<void> {
    if (reveal.phase !== 'accept' || accepted) return;
    accepted = true;
    if (reveal.motion === 'reduced') {
      onsettle('skipped');
      return;
    }
    dialog?.focus({ preventScroll: true });
    wideAtLand = wide;
    reveal.to('land');
    await tick();
    const held = wide ? 1 : ROW_DROP_SCALE;
    if (!wide) await dropRow();
    const result = await runLanding(reveal.landings, {
      // A skip mid-scroll does not wait the scroll out: the page settles the rows itself.
      spot: (target) => Promise.race([spot(target), landing.skipped.then(() => null)]),
      fly: (card, to) => fly(card, to, held),
      // The page starts the row's flash; the next card flies after the gap, under the flash.
      landed: async (l) => {
        await landed(l);
        if (dialog !== null) await landing.animate(dialog, [], { duration: LAND_GAP_MS });
      },
      skipped: () => landing.skipping || destroyed
    });
    if (!destroyed) onsettle(result);
  }

  /** A press or a key: during beats 2 to 4 jump to Accept, during the landing skip it. */
  function skip(): void {
    if (opens(reveal.phase)) opening.finishAll();
    else if (reveal.phase === 'land') landing.finishAll();
  }

  // Keys in the capture phase, so Escape is handled before the native close runs (a second Escape
  // without a press in between would otherwise close the dialog).
  function onkey(e: KeyboardEvent): void {
    if (dialog === null || !dialog.open) return;
    const atAccept = reveal.phase === 'accept';
    if (e.key === 'Escape' || e.key === 'Tab' || (atAccept && e.key === 'Enter')) {
      e.preventDefault();
    }
    if (atAccept && e.key === 'Tab') acceptButton?.focus({ preventScroll: true });
    // The auto-repeat of the key that pressed the gift is not a choice to skip.
    if (e.repeat) return;
    if (atAccept) {
      if (e.key === 'Escape' || e.key === 'Enter') void pressAccept();
      return;
    }
    skip();
  }

  // A press skips at once, so Accept may already hold focus by the time the press's mousedown
  // would move focus to the dialog: only a press on Accept itself moves focus.
  function onmousedown(e: MouseEvent): void {
    if (!(e.target instanceof Node && acceptButton?.contains(e.target))) e.preventDefault();
  }

  function oncancel(e: Event): void {
    e.preventDefault();
    if (reveal.phase === 'accept') void pressAccept();
    else skip();
  }

  // The width crossing md mid-landing: the page settles for the new width.
  $effect(() => {
    if (reveal.phase === 'land' && wide !== wideAtLand) landing.finishAll();
  });

  $effect(() => {
    if (reveal.phase !== 'settled' || closed) return;
    closed = true;
    if (dialog?.open) dialog.close();
    onclose();
  });

  onMount(() => {
    document.addEventListener('keydown', onkey, { capture: true });
    void (async () => {
      await loadRewardFonts();
      if (destroyed || dialog === null || reveal.phase === 'settled') return;
      dialog.showModal();
      // Measured now, not on the resize observer's later turn: the room is set before Accept's
      // focus could scroll the dialog.
      if (content !== null) contentHeight = content.offsetHeight;
      if (reveal.phase === 'accept') {
        await showAccept();
        return;
      }
      dialog.focus({ preventScroll: true });
      if (reveal.phase === 'box') await play();
    })();
  });

  onDestroy(() => {
    destroyed = true;
    document.removeEventListener('keydown', onkey, { capture: true });
    opening.finishAll();
    landing.finishAll();
  });
</script>

<svelte:window bind:innerHeight={viewportHeight} />

<dialog
  bind:this={dialog}
  data-testid="reward-dialog"
  data-phase={reveal.phase}
  aria-label={reveal.name}
  tabindex="-1"
  onpointerdown={skip}
  {onmousedown}
  {oncancel}
  style:padding-bottom={lift > 0 ? `${lift + EDGE}px` : undefined}
  style:--backdrop-ms="{BACKDROP_MS}ms"
  style:--backdrop-ease={EASE_OUT}
  class="reward-dialog fixed inset-0 m-0 size-full max-h-none max-w-none overflow-x-hidden overflow-y-auto overscroll-contain border-0 bg-transparent p-3 outline-none"
>
  <!-- Centred when it fits; taller than the viewport (a landscape phone, a zoomed page) it grows
       from the top and the dialog scrolls, so Accept is always reachable. -->
  <div class="relative grid min-h-full w-full place-items-center">
    {#if reveal.phase === 'box' || reveal.phase === 'deal'}
      <div class="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden="true">
        <div class="relative">
          <!-- The box: measured from the prototype (104 px, 20 px corners). -->
          <div
            bind:this={box}
            data-testid="reward-box"
            class="grid size-26 place-items-center rounded-[20px] bg-accent text-on-accent shadow-2xl dark:bg-accent-dark dark:text-on-accent-dark"
          >
            <svg
              viewBox="0 0 64 64"
              fill="none"
              stroke="currentColor"
              stroke-width="3"
              stroke-linejoin="round"
              stroke-linecap="round"
              class="size-18"
            >
              <g bind:this={lid} class="lid">
                <path d="M8 20h48v10H8z" />
                <path d="M32 20c-4 0-9-3-7-7s7 0 7 7c0-7 5-11 7-7s-3 7-7 7" />
              </g>
              <path d="M11 30v24h42V30M32 30v24" />
            </svg>
          </div>
          {#if confettiOn}
            {#each { length: CONFETTI_COUNT }, i (i)}
              <i
                bind:this={confetti[i]}
                class="confetto kind-{CONFETTI_KINDS[i % CONFETTI_KINDS.length]}"
              ></i>
            {/each}
          {/if}
        </div>
      </div>
    {/if}

    <div
      bind:this={content}
      class="grid w-full justify-items-center gap-4"
      bind:offsetHeight={contentHeight}
    >
      <div
        bind:this={row}
        data-testid="reward-cards"
        class={[
          'cards flex w-full max-w-md flex-col gap-2 md:max-w-5xl md:flex-row md:flex-wrap md:justify-center md:gap-3',
          reveal.phase === 'box' && 'invisible'
        ]}
      >
        {#each cards as card, i (card.key)}
          <div
            bind:this={slots[i]}
            class="slot min-w-0 md:flex-[0_1_200px]"
            style:visibility={flown[i] ? 'hidden' : undefined}
          >
            <RewardCard {card} face={faces[i]} turning={turning[i]} shown={shown[i]} />
          </div>
        {/each}
      </div>
      <button
        bind:this={acceptButton}
        type="button"
        data-testid="reward-accept"
        class={[BUTTON_PRIMARY, reveal.phase !== 'accept' && 'invisible']}
        onclick={pressAccept}
      >
        Accept
      </button>
    </div>
  </div>
</dialog>

<style>
  .reward-dialog {
    color: inherit;
  }
  .reward-dialog::backdrop {
    background-color: rgb(0 0 0 / 0.5);
    transition: background-color var(--backdrop-ms) var(--backdrop-ease);
  }
  .reward-dialog[data-phase='land']::backdrop,
  .reward-dialog[data-phase='settled']::backdrop {
    background-color: transparent;
  }
  .cards {
    transform-origin: center bottom;
  }
  .slot {
    perspective: 900px;
  }
  .lid {
    transform-box: view-box;
    transform-origin: 8px 30px;
  }
  .confetto {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 8px;
    height: 12px;
    border-radius: 2px;
    opacity: 0;
    pointer-events: none;
  }
  .kind-zoning {
    background: var(--color-kind-zoning);
  }
  .kind-permitting {
    background: var(--color-kind-permitting);
  }
  .kind-money {
    background: var(--color-kind-money);
  }
  @media (prefers-color-scheme: dark) {
    .kind-zoning {
      background: var(--color-kind-zoning-dark);
    }
    .kind-permitting {
      background: var(--color-kind-permitting-dark);
    }
    .kind-money {
      background: var(--color-kind-money-dark);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .reward-dialog::backdrop {
      transition: none;
    }
  }
</style>
