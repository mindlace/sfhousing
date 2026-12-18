<!-- The history key in the map key control, over a map-sized box (HistoryKey.svelte.spec.ts). -->
<script lang="ts">
  import MapKeyControl from '$lib/map/key/MapKeyControl.svelte';
  import HistoryKey from '../HistoryKey.svelte';
</script>

<div class="relative w-full" style:height="700px">
  <MapKeyControl openFromMd>
    {#snippet key()}
      <HistoryKey />
    {/snippet}
  </MapKeyControl>
</div>
