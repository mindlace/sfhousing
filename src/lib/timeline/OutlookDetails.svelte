<!--
  The outlook's details (the Inspector's Outlook branch): its line, each change in words, and for
  a sourced change a "Sources" list with the size's and the date's provenance. Read-only here; the
  editing parts arrive with the editor.
-->
<script lang="ts">
  import { TIER_LABEL } from '$lib/fzp/labels';
  import type { Day } from '$lib/timelapse/time';
  import type { Calibration, Provenance } from '$lib/timelapse/types';
  import { CUSTOM_NOT_SOURCED, type OutlookView } from './outlook-view';
  import type { WorldSetting } from './world-setting';

  interface Props {
    view: OutlookView;
    calibration: Calibration;
    asOf: Day;
    /** The document's own setting, which the editor edits. */
    world: WorldSetting | undefined;
    onworld(world: WorldSetting | undefined, label: string, coalesce?: string): void;
  }

  // The other props are the editor's, which Task 7 adds.
  // eslint-disable-next-line svelte/no-unused-props
  let { view }: Props = $props();

  const muted = 'text-ink-muted dark:text-ink-dark-muted';
  const link = 'underline underline-offset-2 hover:no-underline';
  const OWNER = /owner's assumption/i;

  const name = (p: Provenance): string =>
    p.tier === 4 && OWNER.test(p.label) ? "Owner's assumption" : p.label;
</script>

<div class="flex flex-col gap-3" data-testid="outlook-details">
  {#if view.line}
    <p>{view.line}</p>
  {/if}
  {#each view.lines as line, i (i)}
    <div class="flex flex-col gap-1">
      <p>{line.text}</p>
      {#if line.size && line.date}
        <details>
          <summary class="flex min-h-6 cursor-pointer items-center {muted}">Sources</summary>
          <dl class="flex flex-col gap-2 pt-1">
            {#each [{ term: 'Size', p: line.size }, { term: 'Date', p: line.date }] as row (row.term)}
              <div>
                <dt class={muted}>{row.term}</dt>
                <dd>
                  {#if row.p.sources[0]}
                    <a
                      class={link}
                      href={row.p.sources[0].url}
                      target="_blank"
                      rel="noopener noreferrer">{name(row.p)}</a
                    >
                  {:else}
                    {name(row.p)}
                  {/if}
                  <span class={muted}>{TIER_LABEL[row.p.tier]}</span>
                </dd>
              </div>
            {/each}
          </dl>
        </details>
      {:else}
        <p class={muted}>{CUSTOM_NOT_SOURCED}</p>
      {/if}
    </div>
  {/each}
  {#if view.fade}
    <p class={muted}>{view.fade}</p>
  {/if}
</div>
