<!--
  A reward card (docs/dev/ui-parts.md, Reward card): five things and nothing else, the kind's
  colour and icon art, the kind's name, the policy's name (its heading), one figure and one line.
  From md it stands upright (art on top); below md it lies flat (art at the left). Face down it
  shows the back (the accent, crossed stripes, the gift) and its face is hidden from assistive
  tech, the article unnamed. `shown` draws the figure at a counted value; it defaults to the figure's amount. The
  title and figure use the two Barlow faces (`loadRewardFonts` before the card shows).
-->
<script lang="ts">
  import '@fontsource/barlow-semi-condensed/latin-600.css';
  import '@fontsource/barlow-condensed/latin-700.css';
  import { figureText, type RewardCard as RewardCardData } from '../reward-cards';
  import { GIFT_PATH, REWARD_ICON_PATHS } from './reward-icons';

  interface RewardCardProps {
    card: RewardCardData;
    face: 'up' | 'down';
    shown?: number;
  }

  let { card, face, shown }: RewardCardProps = $props();

  const headingId = $props.id();
  const figure = $derived(card.figure === null ? null : figureText(card.figure, shown));
</script>

<article
  data-testid="reward-card"
  data-kind={card.kind ?? 'every'}
  data-face={face}
  aria-labelledby={face === 'up' ? headingId : undefined}
  class="reward-card relative flex h-full flex-row overflow-hidden rounded-lg bg-surface text-ink shadow-xl ring-1 ring-line md:flex-col dark:bg-surface-dark dark:text-ink-dark dark:ring-line-dark"
>
  <div
    class={['contents', face === 'down' && 'invisible']}
    aria-hidden={face === 'down' ? 'true' : undefined}
    inert={face === 'down'}
  >
    <div
      data-testid="reward-art"
      class="art grid w-19 flex-none place-items-center p-2 md:w-auto md:p-4"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="block size-11 md:size-15"
      >
        {#each REWARD_ICON_PATHS[card.icon] as d, i (i)}
          <path pathLength="1" {d} />
        {/each}
      </svg>
    </div>
    <div data-testid="reward-body" class="grid min-w-0 content-start gap-1 px-3 py-2 md:p-3">
      {#if card.kindName !== null}
        <p class="kind-ink text-xs font-bold">{card.kindName}</p>
      {/if}
      <h2 id={headingId} class="title text-lg leading-tight text-balance">{card.title}</h2>
      {#if figure !== null}
        <p
          data-testid="reward-figure"
          class="figure kind-ink text-2xl leading-none tabular-nums md:mt-1 md:text-4xl"
        >
          {figure}
        </p>
      {/if}
      <p class="text-sm leading-snug text-ink-muted dark:text-ink-dark-muted">{card.line}</p>
    </div>
  </div>
  <div
    data-testid="reward-back"
    aria-hidden="true"
    hidden={face === 'up'}
    class="back absolute inset-0 grid place-items-center rounded-lg bg-accent text-on-accent dark:bg-accent-dark dark:text-on-accent-dark"
  >
    <svg viewBox="0 0 16 16" fill="none" class="size-10">
      <path d={GIFT_PATH} stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
    </svg>
  </div>
</article>

<style>
  /* The kind's colour (the timeline's tokens); "Every policy" takes the accent. Each passes AA as
     text on the card's surface in its theme. */
  .reward-card {
    --k: var(--color-accent);
    --on-k: var(--color-on-accent);
  }
  .reward-card[data-kind='zoning'] {
    --k: var(--color-kind-zoning);
    --on-k: var(--color-on-kind);
  }
  .reward-card[data-kind='permitting'] {
    --k: var(--color-kind-permitting);
    --on-k: var(--color-on-kind);
  }
  .reward-card[data-kind='money'] {
    --k: var(--color-kind-money);
    --on-k: var(--color-on-kind);
  }
  @media (prefers-color-scheme: dark) {
    .reward-card {
      --k: var(--color-accent-dark);
      --on-k: var(--color-on-accent-dark);
    }
    .reward-card[data-kind='zoning'] {
      --k: var(--color-kind-zoning-dark);
      --on-k: var(--color-on-kind-dark);
    }
    .reward-card[data-kind='permitting'] {
      --k: var(--color-kind-permitting-dark);
      --on-k: var(--color-on-kind-dark);
    }
    .reward-card[data-kind='money'] {
      --k: var(--color-kind-money-dark);
      --on-k: var(--color-on-kind-dark);
    }
  }
  .art {
    background-color: var(--k);
    color: var(--on-k);
    background-image: repeating-linear-gradient(
      135deg,
      color-mix(in srgb, var(--on-k) 12%, transparent) 0 2px,
      transparent 2px 10px
    );
  }
  .art path {
    stroke-dasharray: 1;
  }
  .kind-ink {
    color: var(--k);
  }
  .title {
    font-family: 'Barlow Semi Condensed', ui-sans-serif, system-ui, sans-serif;
    font-weight: 600;
  }
  .figure {
    font-family: 'Barlow Condensed', ui-sans-serif, system-ui, sans-serif;
    font-weight: 700;
  }
  .back {
    background-image:
      repeating-linear-gradient(
        45deg,
        color-mix(in srgb, currentColor 14%, transparent) 0 2px,
        transparent 2px 12px
      ),
      repeating-linear-gradient(
        135deg,
        color-mix(in srgb, currentColor 14%, transparent) 0 2px,
        transparent 2px 12px
      );
  }
</style>
