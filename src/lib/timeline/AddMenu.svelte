<!--
  What "+" offers on a kind (rule 12): one button per `addChoices` entry, in its order. A pick is
  handed to the Inspector, which adds it at the playhead's month (or, for "Your own pool", opens
  the pool draft). Nothing is added here.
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
  import { fundingPresets } from '$lib/sim-page/funding-presets';
  import type { Calibration } from '$lib/timelapse/types';
  import { addChoices, type AddOffer } from './add';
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

  const choices = $derived(addChoices(kind, calibration, doc, limits));
  const uid = $props.id();
  const lines = $derived(
    choices.map((c) => {
      if (c.choice.kind !== 'money' || c.choice.what !== 'preset') return null;
      const id = c.choice.preset;
      const p = fundingPresets(calibration).find((x) => x.id === id);
      return p === undefined ? null : earliestLine(p, calibration.asOf);
    })
  );
  const link =
    'min-h-6 min-w-6 rounded-md px-1 text-left font-semibold underline hover:bg-surface-raised dark:hover:bg-surface-dark-raised';
</script>

<div
  data-add-menu
  role="group"
  aria-label="Add to {KIND_LABEL[kind]}"
  class="flex flex-col gap-1 text-sm"
>
  <ul class="flex flex-col items-start gap-1">
    {#each choices as c, i (i)}
      <li>
        <button
          type="button"
          class={link}
          aria-describedby={lines[i] === null ? undefined : `${uid}-${i}`}
          onclick={() => onpick(c.choice, c.label)}>{c.label}</button
        >
        {#if lines[i] !== null}
          <span id="{uid}-{i}" class="block text-ink-muted dark:text-ink-dark-muted"
            >{lines[i]}</span
          >
        {/if}
      </li>
    {/each}
  </ul>
</div>
