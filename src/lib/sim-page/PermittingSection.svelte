<!--
  "Permitting timelines" (sim-timers plan, Task 4): a preset picker, the set's label with Save and
  Revert, a share input and a timeline for each approval route, and the Local Program line. Every
  change is one labelled store change (Undo names it); a custom edit stays with the set, so
  choosing a preset replaces the edits (Undo brings them back) but keeps the saved snapshot. Share
  inputs commit on `change`, coalesced per route. Each route's timeline is a `RouteTimeline`
  (Task 5): segments, chances, drag handles and the stage details editor. A "Sources and tiers"
  disclosure ends the section: the preset's provenance and the route shares' source.
-->
<script lang="ts">
  import { PATHWAYS, type Calibration, type Pathway } from '$lib/timelapse/types';
  import type { EditStore } from '$lib/timeline/lens';
  import Explain from '$lib/timeline/Explain.svelte';
  import RouteTimeline from './RouteTimeline.svelte';
  import SourceList from './SourceList.svelte';
  import {
    OBSERVED_TIMING,
    PRESETS,
    resolvePreset,
    revertTarget,
    setRouteShare,
    shownRouteShares,
    timingLabel,
    type PresetId,
    type TimingSet
  } from './timing';

  interface Props {
    store: EditStore;
    /**
     * Save and "Revert to saved" (default true). Schema 4 carries a saved set as its own off
     * policy, and each policy has on/off and undo.
     */
    snapshot?: boolean;
    calibration: Calibration;
    /** Speaks a change (WCAG 4.1.3). */
    announce(msg: string): void;
    /** Why the preset cannot change here (a preset is a whole policy's), or null. */
    presetLocked?: string | null;
    /** The presets bought (null: every available one); the policy's own is always listed. */
    presets?: ReadonlySet<string> | null;
    /** False under limits that have not bought custom timings: shares as text, no editing. */
    custom?: boolean;
  }
  let {
    store,
    calibration,
    snapshot = true,
    announce,
    presetLocked = null,
    presets = null,
    custom = true
  }: Props = $props();

  const uid = $props.id();
  const PATHWAY_NAMES: Record<Pathway, string> = {
    discretionary: 'Discretionary',
    streamlined: 'Streamlined',
    permitOnly: 'Permit only'
  };

  const timing = $derived(store.policy.timing);
  const current = $derived(timing.current);
  const available = $derived(
    PRESETS.filter(
      (p) => p.available && (presets === null || presets.has(p.id) || p.id === current.preset)
    )
  );
  const label = $derived(timingLabel(current));
  const preset = $derived(PRESETS.find((p) => p.id === current.preset)!);
  /** The weakest evidence among the preset's values (a higher tier is weaker). */
  const tier = $derived(Math.max(...preset.provenance.map((x) => x.tier)));
  const shares = $derived(shownRouteShares(current, calibration));
  const target = $derived(
    revertTarget(snapshot ? timing : { ...timing, saved: null }, calibration)
  );
  const same = (a: TimingSet, b: TimingSet) => JSON.stringify(a) === JSON.stringify(b);
  const canSave = $derived(!same(current, timing.saved?.set ?? OBSERVED_TIMING.current));

  function choosePreset(id: PresetId): void {
    const set = resolvePreset(id, calibration);
    const name = PRESETS.find((p) => p.id === id)!.name;
    store.apply((p) => ({ ...p, timing: { ...p.timing, current: set } }), `Timelines: ${name}`);
    announce(`Timelines: ${name}`);
  }

  function save(): void {
    const saved = { label, set: structuredClone(current) };
    store.apply((p) => ({ ...p, timing: { ...p.timing, saved } }), 'Saved timelines');
    announce('Saved timelines');
  }

  function revert(): void {
    if (!target) return;
    const set = structuredClone(target.set);
    const msg = `Reverted to ${target.label}`;
    store.apply((p) => ({ ...p, timing: { ...p.timing, current: set } }), msg);
    announce(msg);
  }

  const sharesList = (r: Record<Pathway, number>) =>
    PATHWAYS.map((p) => `${PATHWAY_NAMES[p].toLowerCase()} ${r[p]} %`).join(', ');

  function sharesText(r: Record<Pathway, number>): string {
    return `Shares now: ${sharesList(r)}`;
  }

  /** The route shares in the records, for comparison with custom shares. */
  const observedShares = $derived(shownRouteShares(OBSERVED_TIMING.current, calibration));

  /** Commits on `change`; an empty or non-numeric entry restores the shown value. */
  function commitShare(p: Pathway, input: HTMLInputElement): void {
    const text = input.value;
    const pct = Number(text);
    if (text.trim() === '' || !Number.isFinite(pct)) {
      input.value = String(shares[p]);
      return;
    }
    const next = setRouteShare(current, calibration, p, pct);
    const after = shownRouteShares(next, calibration);
    if (PATHWAYS.some((x) => after[x] !== shares[x])) {
      store.apply(
        (po) => ({ ...po, timing: { ...po.timing, current: next } }),
        `Route share: ${PATHWAY_NAMES[p]} ${after[p]} %`,
        `share:${p}`
      );
      announce(sharesText(after));
    }
    input.value = String(shownRouteShares(store.policy.timing.current, calibration)[p]);
  }

  const btn =
    'min-h-6 min-w-6 rounded-md border border-control-line text-ink hover:bg-surface-raised dark:border-control-line-dark dark:text-ink-dark dark:hover:bg-surface-dark-raised px-2 font-semibold disabled:opacity-40';
</script>

<div class="flex flex-col gap-3 text-sm">
  <div class="flex flex-col gap-1 font-semibold">
    <Explain text="{preset.summary} Evidence tier {tier}." label="Preset: about {preset.name}">
      <span id="{uid}-preset-label">Preset</span>
    </Explain>
    <select
      aria-labelledby="{uid}-preset-label"
      class="min-h-6 min-w-6 rounded-md border border-control-line bg-surface px-1 font-normal text-ink dark:border-control-line-dark dark:bg-surface-dark dark:text-ink-dark"
      disabled={presetLocked !== null}
      value={current.preset}
      onchange={(e) => choosePreset(e.currentTarget.value as PresetId)}
    >
      {#each available as p (p.id)}
        <option value={p.id}>{p.name}</option>
      {/each}
    </select>
  </div>
  {#if presetLocked !== null}
    <span class="text-xs text-ink-muted dark:text-ink-dark-muted">
      <Explain text={presetLocked}>Preset fixed</Explain>
    </span>
  {/if}

  <p class="font-semibold" data-testid="timing-label">{label}</p>
  <div class="flex flex-wrap gap-2">
    {#if snapshot && custom}
      <button type="button" class={btn} disabled={!canSave} onclick={save}>Save timelines</button>
    {/if}
    {#if custom}
      <button
        type="button"
        class={btn}
        disabled={target === null}
        aria-describedby={snapshot && timing.saved ? `${uid}-revert-desc` : undefined}
        onclick={revert}
      >
        {snapshot && timing.saved ? 'Revert to saved' : `Revert to ${preset.name}`}
      </button>
    {/if}
    {#if custom && snapshot && timing.saved}
      <span id="{uid}-revert-desc" class="sr-only">
        Restores the saved timelines: {timing.saved.label}
      </span>
    {/if}
  </div>

  {#each PATHWAYS as p (p)}
    <div class="flex flex-col gap-1">
      <div class="flex items-center justify-between gap-2">
        <h4 class="font-semibold">{PATHWAY_NAMES[p]}</h4>
        {#if custom}
          <label class="flex items-center gap-1">
            {PATHWAY_NAMES[p]} share, %
            <input
              type="number"
              min="0"
              max="100"
              step="1"
              class="min-h-6 w-16 rounded-md border border-control-line bg-surface px-1 text-ink dark:border-control-line-dark dark:bg-surface-dark dark:text-ink-dark"
              value={shares[p]}
              onchange={(e) => commitShare(p, e.currentTarget)}
            />
          </label>
        {:else}
          <span>{PATHWAY_NAMES[p]} share: {shares[p]} %</span>
        {/if}
      </div>
      <RouteTimeline {store} {calibration} pathway={p} {announce} {custom} />
    </div>
  {/each}

  <p>
    <Explain
      text="Family Zoning Plan Local Program lots {current.localProgramStreamlined
        ? 'use'
        : 'do not use'} the streamlined route."
    >
      Local Program lots streamlined
    </Explain>: {current.localProgramStreamlined ? 'yes' : 'no'}
  </p>

  <details class="text-xs text-ink-muted dark:text-ink-dark-muted">
    <summary
      class="flex min-h-6 min-w-6 cursor-pointer items-center font-semibold text-ink dark:text-ink-dark"
    >
      Sources and tiers
    </summary>
    <div class="mt-1 flex flex-col gap-1">
      <p>{preset.name}:</p>
      <SourceList items={preset.provenance} />
      {#if current.routeShares !== null}
        <p>
          Route shares: your values (custom, not sourced). Observed: {sharesList(observedShares)}.
        </p>
        <SourceList items={[calibration.pathwayForNew.provenance]} />
      {:else if current.presetRouteShares !== null}
        <p>Route shares, from the preset:</p>
        <SourceList items={[...preset.provenance, calibration.pathwayForNew.provenance]} />
      {:else}
        <p>Route shares, as observed:</p>
        <SourceList items={[calibration.pathwayForNew.provenance]} />
      {/if}
      <p>Each stage's own source is in its details: select the stage in a timeline.</p>
    </div>
  </details>
</div>
