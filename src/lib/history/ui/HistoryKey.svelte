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
      <span>{row.label}</span>
    </li>
  {/each}
</ul>
<p class="mt-2 border-t border-line pt-2 dark:border-line-dark">
  <a
    class="inline-flex min-h-6 items-center underline"
    href={COUNTING_URL}
    target="_blank"
    rel="noopener noreferrer">{KEY_COUNTING}</a
  >
</p>
