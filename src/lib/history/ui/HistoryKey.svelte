<!--
  The history page's key panel (inside MapKeyControl): every look the map draws beside its
  swatch, in the order of a site's life, then a link to how the headline counts homes.
-->
<script module lang="ts">
  import { REPO_URL } from '$lib/config';
  /** How homes are counted: the page's doc, on the code's host. */
  export const COUNTING_URL = `${REPO_URL}/blob/main/docs/dev/history-page.md#how-homes-are-counted`;
</script>

<script lang="ts">
  import KeySwatch from '$lib/map/key/KeySwatch.svelte';
  import { KEY_COUNTING, KEY_ROWS, KEY_SWATCH } from '../copy';
</script>

<ul class="space-y-1">
  {#each KEY_ROWS as row (row.look)}
    <li class="flex items-center gap-2" data-key-row={row.look}>
      <KeySwatch swatch={KEY_SWATCH[row.look]} />
      <!-- The mark the map draws for the look from afar (look-mark-layer.ts), beside the near one. -->
      <span class="flex w-3 shrink-0 items-center justify-center" aria-hidden="true">
        {#if row.look === 'stalled'}
          <span
            class="inline-block h-2.5 w-2.5 border-2"
            data-far="square"
            style="background-color: var(--map-look-stalled); border-color: var(--map-look-stalled-edge)"
          ></span>
        {:else if row.look === 'demolition'}
          <span
            class="inline-block h-2 w-2 rotate-45 border"
            data-far="diamond"
            style="border-color: var(--map-look-tape-dark); background-image: repeating-linear-gradient(90deg, var(--map-look-tape) 0 2px, var(--map-look-tape-dark) 2px 4px)"
          ></span>
        {:else if row.look === 'cleared'}
          <span
            class="inline-block h-2.5 w-2.5 rounded-full"
            data-far="disc"
            style="background-color: var(--map-look-sand); background-image: radial-gradient(var(--map-look-sand-dot) 0.75px, transparent 1.25px); background-size: 3px 3px"
          ></span>
        {/if}
      </span>
      <span>{row.label}</span>
    </li>
  {/each}
</ul>
<p class="mt-2 border-t border-line pt-2 dark:border-line-dark">
  <a
    class="inline-flex min-h-6 items-center underline"
    href={COUNTING_URL}
    target="_blank"
    rel="noopener noreferrer"
  >
    {KEY_COUNTING}
  </a>
</p>
