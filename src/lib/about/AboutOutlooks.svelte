<!--
  Assumptions' costs and values over time: the cost parts and their shares, the outlooks with
  their sources. Nothing without outlooks. Colours only from --about-muted and --about-line.
-->
<script lang="ts">
  import { TIER_LABEL } from '$lib/fzp/labels';
  import type { Calibration } from '$lib/timelapse/types';
  import { OUTLOOK_ABOUT, OUTLOOK_HEADING, OUTLOOK_ID } from './copy';
  import { outlookRows, partShares } from './outlooks';

  let { calibration, level }: { calibration: Calibration; level: 3 | 4 } = $props();

  const rows = $derived(outlookRows(calibration));
  const shares = $derived(partShares(calibration));
</script>

{#if rows.length > 0}
  <section id={OUTLOOK_ID} class="mt-3">
    <svelte:element this={`h${level}`} class="font-semibold">{OUTLOOK_HEADING}</svelte:element>
    <p class="mt-2">{OUTLOOK_ABOUT[0]}</p>
    {#if shares.length > 0}
      <ul class="mt-2 list-disc pl-5">
        {#each shares as s (s.label)}
          <li>{s.label} {s.text}</li>
        {/each}
      </ul>
    {/if}
    <p class="mt-2">{OUTLOOK_ABOUT[1]}</p>
    <div class="mt-2 overflow-x-auto">
      <table class="w-full text-left">
        <caption class="sr-only">Outlooks</caption>
        <thead>
          <tr class="border-b border-(--about-line)">
            <th scope="col" class="pr-4 pb-1">Outlook</th>
            <th scope="col" class="pr-4 pb-1">What changes</th>
            <th scope="col" class="pb-1">Sources</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.label)}
            <tr class="align-top">
              <th scope="row" class="pr-4 text-left font-normal">
                {r.label}{r.isDefault ? ' (default)' : ''}
              </th>
              <td class="pr-4">{r.line}</td>
              <td>
                {#each r.sources as s (`${s.label}\n${s.url}`)}
                  <div>
                    {#if s.url}<a
                        class="inline-flex min-h-6 items-center underline"
                        href={s.url}
                        rel="noopener noreferrer"
                      >
                        {s.label}
                      </a>{:else}{s.label}{/if}
                    <span class="text-(--about-muted)">{TIER_LABEL[s.tier]}</span>
                  </div>
                {/each}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p class="mt-2">{OUTLOOK_ABOUT[2]}</p>
    <p class="mt-2">{OUTLOOK_ABOUT[3]}</p>
  </section>
{/if}
