<!--
  The round setting's details (the Inspector's Outlook branch, under the outlook's choice): a
  labelled choice of the dataset's settings, its one line, and a "Sources" list with the setting's
  provenance. Read-only: the choice in words and its line.
-->
<script lang="ts">
  import { TIER_LABEL } from '$lib/fzp/labels';
  import { provenanceName } from './outlook-view';
  import type { RoundSettingView } from './round-setting-view';

  interface Props {
    view: RoundSettingView;
    /** The pick: the setting's id and the undo step's label. */
    onrounds(rounds: string | undefined, label: string): void;
  }

  let { view, onrounds }: Props = $props();

  const uid = $props.id();
  const muted = 'text-ink-muted dark:text-ink-dark-muted';
  const link = 'underline underline-offset-2 hover:no-underline';
  const control =
    'min-h-6 min-w-6 rounded-md border border-control-line bg-surface px-1 text-ink dark:border-control-line-dark dark:bg-surface-dark dark:text-ink-dark';

  function pick(id: string): void {
    const label = view.choices.find((c) => c.id === id)?.label.replace(/ \(default\)$/, '') ?? id;
    onrounds(id === view.defaultId ? undefined : id, `State and federal rounds: ${label}`);
  }
</script>

<div class="flex flex-col gap-3" data-testid="round-setting-details">
  {#if view.editable}
    <div class="flex flex-wrap items-center gap-2">
      <label for="{uid}-rounds" class="font-semibold">State and federal rounds</label>
      <select
        id="{uid}-rounds"
        class={control}
        value={view.id}
        onchange={(e) => pick(e.currentTarget.value)}
      >
        {#each view.choices as c (c.id)}
          <option value={c.id}>{c.label}</option>
        {/each}
      </select>
    </div>
  {:else}
    <p class="font-semibold">State and federal rounds</p>
    <p>{view.label}</p>
  {/if}
  <p>{view.line}</p>
  <details>
    <summary class="flex min-h-6 cursor-pointer items-center {muted}">Sources</summary>
    <p class="pt-1">
      {#if view.provenance.sources[0]}
        <a
          class={link}
          href={view.provenance.sources[0].url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {provenanceName(view.provenance)}
        </a>
      {:else}
        {provenanceName(view.provenance)}
      {/if}
      <span class={muted}>{TIER_LABEL[view.provenance.tier]}</span>
    </p>
  </details>
</div>
