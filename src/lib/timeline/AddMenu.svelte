<!--
  What "+" offers on a kind (rule 12): one button per `addChoices` entry, in its order, the
  renewals (group 'renew') after the others under the heading RENEW_GROUP, which is absent when
  there are none. A pick is handed to the Inspector, which adds it at the playhead's month (or,
  for "Your own source", opens the source draft). Nothing is added here.
-->
<script lang="ts" module>
  import { formatShortMonthYear } from '$lib/fzp/format';
  import { earliestDay } from '$lib/sim-page/funding-sources';
  import type { FundingPreset } from '$lib/sim-page/funding-presets';
  import type { Day } from '$lib/timelapse/time';

  /** "Earliest: Jul 2027": the calendar month its money could first arrive; none at once. */
  export function earliestLine(preset: FundingPreset, asOf: Day): string | null {
    if (preset.earliest.after === 'now') return null;
    const day = earliestDay(preset.earliest, asOf);
    return day === null ? null : `Earliest: ${formatShortMonthYear(day)}`;
  }
</script>

<script lang="ts">
  import { OPEN_LIMITS, type Limits } from '$lib/game/limits';
  import { menuPresets } from '$lib/sim-page/funding-presets';
  import type { Calibration } from '$lib/timelapse/types';
  import { addChoices, RENEW_GROUP, type AddOffer } from './add';
  import type { PolicyKind, SimPolicy4 } from './policy4';
  import { KIND_LABEL } from './rows';

  interface Props {
    kind: PolicyKind;
    calibration: Calibration;
    doc: SimPolicy4;
    /** A pick, with the label it was offered under. */
    onpick(choice: AddOffer, label: string): void;
    /** What is bought: only the choices it allows are offered. */
    limits?: Limits;
  }

  let { kind, calibration, doc, onpick, limits = OPEN_LIMITS }: Props = $props();

  const uid = $props.id();
  const entries = $derived.by(() => {
    const presets = menuPresets(calibration);
    return addChoices(kind, calibration, doc, limits).map((c, i) => {
      let line: string | null = null;
      if (c.choice.kind === 'money' && c.choice.what === 'preset') {
        const id = c.choice.preset;
        const p = presets.find((x) => x.id === id);
        line = p === undefined ? null : earliestLine(p, calibration.asOf);
      }
      return { ...c, line, key: `${uid}-${i}` };
    });
  });
  const main = $derived(entries.filter((c) => c.group === undefined));
  const renew = $derived(entries.filter((c) => c.group === 'renew'));
  const link =
    'min-h-6 min-w-6 rounded-md px-1 text-left font-semibold underline hover:bg-surface-raised dark:hover:bg-surface-dark-raised';
</script>

<div
  data-add-menu
  role="group"
  aria-label="Add to {KIND_LABEL[kind]}"
  class="flex flex-col gap-1 text-sm"
>
  {@render list(main)}
  {#if renew.length > 0}
    <h4 class="mt-1 font-semibold">{RENEW_GROUP}</h4>
    {@render list(renew)}
  {/if}
</div>

{#snippet list(items: typeof entries)}
  <ul class="flex flex-col items-start gap-1">
    {#each items as c (c.key)}
      <li>
        <button
          type="button"
          class={link}
          aria-describedby={c.line === null ? undefined : c.key}
          onclick={() => onpick(c.choice, c.label)}
        >
          {c.label}
        </button>
        {#if c.line !== null}
          <span id={c.key} class="block text-ink-muted dark:text-ink-dark-muted">{c.line}</span>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}
