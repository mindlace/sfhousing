<script lang="ts">
  // Test double for SimMap: hands BrushEditor a recording handle at mount (no WebGL, no map).
  import { onMount } from 'svelte';
  import type { SimMapHandle, SimMapProps } from '$lib/map/types';
  import { stubHandle, stubProps } from './sim-map-stub';

  let {
    onready,
    view,
    historyLots
  }: {
    onready?: (h: SimMapHandle) => void;
    view?: SimMapProps['view'];
    historyLots?: SimMapProps['historyLots'];
  } = $props();

  $effect.pre(() => {
    stubProps.view = view && { ...view };
    stubProps.historyLots = historyLots && [...historyLots];
  });
  onMount(() => onready?.(stubHandle));

  /** SimMap's own export (a page with the component bound calls it before onready). */
  export function setBottomInset(px: number): void {
    stubHandle.setBottomInset(px);
  }
</script>
