<script lang="ts">
  import { useHeldRound } from '../header-actions.svelte';

  let { words }: { words: string } = $props();
  const hold = useHeldRound();
  // svelte-ignore state_referenced_locally
  hold(words);
</script>
