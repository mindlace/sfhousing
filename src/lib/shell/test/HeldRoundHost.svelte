<script lang="ts">
  import { provideHeaderActions } from '../header-actions.svelte';
  import HeldRoundChild from './HeldRoundChild.svelte';

  let { showA = true, showB = false }: { showA?: boolean; showB?: boolean } = $props();
  const slot = provideHeaderActions();
</script>

<div data-testid="round">{slot.round ?? 'none'}</div>
{#if showA}<HeldRoundChild words="Round A" />{/if}
{#if showB}<HeldRoundChild words="Round B" />{/if}
