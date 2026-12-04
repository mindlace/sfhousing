<!--
  The reward dialog over a fake timeline: one positioned target per kind, `spot` resolving to it,
  the dialog mounted under a `dialogOpen` flag its `onclose` clears (as SimPage does), and
  `onsettle` settling the reveal.
-->
<script lang="ts">
  import type { GiftReveal } from '../../reveal/gift-reveal.svelte';
  import type { Landing, LandingTarget } from '../../reveal/plan';
  import RewardDialog from '../RewardDialog.svelte';

  interface RewardDialogHostProps {
    reveal: GiftReveal;
    wide: boolean;
    bottomInset?: number;
    spot: (target: LandingTarget) => void;
    landed: (landing: Landing) => void;
    onsettle: (how: 'landed' | 'skipped') => void;
    onclose: () => void;
  }

  let props: RewardDialogHostProps = $props();

  let dialogOpen = $state(true);
  const targets: Record<string, HTMLElement | null> = $state({
    zoning: null,
    permitting: null,
    money: null
  });

  async function spot(target: LandingTarget): Promise<HTMLElement | null> {
    props.spot(target);
    return targets[target.kind];
  }

  async function landed(landing: Landing): Promise<void> {
    if (landing.target !== null) props.reveal.release(landing.target.policyIds);
    props.landed(landing);
  }

  function onsettle(how: 'landed' | 'skipped'): void {
    props.onsettle(how);
    props.reveal.settle();
  }

  function onclose(): void {
    dialogOpen = false;
    props.onclose();
  }
</script>

<div class="relative h-96 w-full">
  {#each ['zoning', 'permitting', 'money'] as kind, i (kind)}
    <div
      bind:this={targets[kind]}
      data-testid="target-{kind}"
      class="absolute left-4 h-6 w-60 bg-surface-raised"
      style:top="{40 + i * 40}px"
    ></div>
  {/each}
</div>

{#if dialogOpen}
  <RewardDialog
    reveal={props.reveal}
    wide={props.wide}
    bottomInset={props.bottomInset}
    {spot}
    {landed}
    {onsettle}
    {onclose}
  />
{/if}
