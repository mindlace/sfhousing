<!--
  The outlook's details (the Inspector's Outlook branch): its line, each change in words, and for
  a sourced change a "Sources" list with the size's and the date's provenance. Read-only here; the
  editing parts arrive with the editor.
-->
<script lang="ts">
  import { TIER_LABEL } from '$lib/fzp/labels';
  import type { Day } from '$lib/timelapse/time';
  import type { Calibration, Provenance } from '$lib/timelapse/types';
  import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
  import { monthFirstDay } from '$lib/sim/world/months';
  import {
    CUSTOM_ID,
    CUSTOM_NOT_SOURCED,
    ERR_MONTH,
    ERR_TWICE,
    addCustomRow,
    chooseOutlook,
    customWorld,
    editWhats,
    fromOfMonth,
    monthValueOf,
    multipleOf,
    percentOf,
    type OutlookView
  } from './outlook-view';
  import { WORLD_MAX_CHANGES, type CustomChange, type WorldSetting } from './world-setting';

  interface Props {
    view: OutlookView;
    calibration: Calibration;
    asOf: Day;
    /** The document's own setting, which the editor edits. */
    world: WorldSetting | undefined;
    onworld(world: WorldSetting | undefined, label: string, coalesce?: string): void;
  }

  let { view, calibration, asOf, world, onworld }: Props = $props();

  const uid = $props.id();
  const whats = $derived(editWhats(calibration));
  const changes = $derived<CustomChange[]>(world?.kind === 'custom' ? world.changes : []);
  const minMonth = $derived(monthValueOf(monthFirstDay(asOf, 1)));
  const maxMonth = $derived(monthValueOf(monthFirstDay(asOf, WINDOW_MONTHS)));
  const full = $derived(addCustomRow(calibration, asOf, changes) === null);

  /** What the reader typed in a field that did not store, and why, by `row-field`. */
  let drafts = $state<Record<string, { text: string; error: string }>>({});

  function pick(id: string): void {
    const label = view.choices.find((c) => c.id === id)?.label.replace(/ \(default\)$/, '') ?? id;
    drafts = {};
    onworld(chooseOutlook(calibration, asOf, world, id), `Outlook: ${label}`);
  }

  function setDraft(key: string, text: string, error: string | null): void {
    const next = { ...drafts };
    if (error === null) delete next[key];
    else next[key] = { text, error };
    drafts = next;
  }

  function edit(row: number, field: 'what' | 'month' | 'percent', text: string): void {
    const key = `${row}-${field}`;
    const c = changes[row];
    let next: CustomChange;
    if (field === 'what') {
      const w = whats.find((x) => x.what === text);
      const keep = w && multipleOf(text, String(percentOf(c.what, c.to))) !== null;
      next = { ...c, what: text, to: keep ? c.to : 1 };
    } else if (field === 'month') {
      const from = fromOfMonth(asOf, text);
      if (from === null) return setDraft(key, text, ERR_MONTH);
      next = { ...c, from };
    } else {
      const to = multipleOf(c.what, text);
      if (to === null) {
        const w = whats.find((x) => x.what === c.what);
        return setDraft(key, text, `Enter ${w?.min ?? -75} to ${w?.max ?? 300}`);
      }
      next = { ...c, to };
    }
    const res = customWorld(changes.map((x, i) => (i === row ? next : x)));
    if (!res.ok) return setDraft(key, text, res.message === ERR_TWICE ? ERR_TWICE : res.message);
    setDraft(key, text, null);
    onworld(res.world, 'Outlook edited', `outlook-${row}-${field}`);
  }

  function add(): void {
    const next = addCustomRow(calibration, asOf, changes);
    if (next === null) return;
    const res = customWorld(next);
    if (res.ok) onworld(res.world, 'Outlook edited');
  }

  function remove(row: number): void {
    drafts = {};
    const res = customWorld(changes.filter((_, i) => i !== row));
    if (res.ok) onworld(res.world, 'Outlook edited');
  }

  const control =
    'min-h-6 min-w-6 rounded-md border border-control-line bg-surface px-1 text-ink disabled:opacity-40 dark:border-control-line-dark dark:bg-surface-dark dark:text-ink-dark';
  const btn =
    'min-h-6 min-w-6 rounded-md border border-control-line px-2 font-semibold text-ink hover:bg-surface-raised disabled:opacity-40 dark:border-control-line-dark dark:text-ink-dark dark:hover:bg-surface-dark-raised';
  const errCls = 'text-red-800 dark:text-red-300';

  const muted = 'text-ink-muted dark:text-ink-dark-muted';
  const link = 'underline underline-offset-2 hover:no-underline';
  const OWNER = /owner's assumption/i;

  const name = (p: Provenance): string =>
    p.tier === 4 && OWNER.test(p.label) ? "Owner's assumption" : p.label;
</script>

<div class="flex flex-col gap-3" data-testid="outlook-details">
  {#if view.editable}
    <div class="flex flex-wrap items-center gap-2">
      <label for="{uid}-outlook" class="font-semibold">Outlook</label>
      <select
        id="{uid}-outlook"
        class={control}
        value={view.id}
        onchange={(e) => pick(e.currentTarget.value)}
      >
        {#each view.choices as c (c.id)}
          <option value={c.id}>{c.label}</option>
        {/each}
      </select>
    </div>
  {/if}
  {#if view.line}
    <p>{view.line}</p>
  {/if}
  {#if view.editable && view.id === CUSTOM_ID}
    <ul class="flex flex-col gap-3">
      {#each changes as c, row (row)}
        {@const text = (field: string, stored: string) => drafts[`${row}-${field}`]?.text ?? stored}
        <li class="flex flex-col gap-1">
          <div class="flex flex-wrap items-end gap-2">
            {#each [{ f: 'what', l: 'What' }, { f: 'month', l: 'Month' }, { f: 'percent', l: 'Percent' }] as fld (fld.f)}
              {@const err = drafts[`${row}-${fld.f}`]?.error}
              <div class="flex flex-col">
                <label for="{uid}-{row}-{fld.f}" class={muted}>{fld.l}</label>
                {#if fld.f === 'what'}
                  <select
                    id="{uid}-{row}-what"
                    class={control}
                    value={c.what}
                    aria-invalid={err ? 'true' : undefined}
                    aria-describedby={err ? `${uid}-${row}-what-err` : undefined}
                    onchange={(e) => edit(row, 'what', e.currentTarget.value)}
                  >
                    {#each whats as w (w.what)}
                      <option value={w.what}>{w.label}</option>
                    {/each}
                  </select>
                {:else if fld.f === 'month'}
                  <input
                    id="{uid}-{row}-month"
                    type="month"
                    class={control}
                    min={minMonth}
                    max={maxMonth}
                    value={text('month', monthValueOf(c.from))}
                    aria-invalid={err ? 'true' : undefined}
                    aria-describedby={err ? `${uid}-${row}-month-err` : undefined}
                    oninput={(e) => edit(row, 'month', e.currentTarget.value)}
                  />
                {:else}
                  <input
                    id="{uid}-{row}-percent"
                    type="number"
                    step="1"
                    class="{control} w-20"
                    value={text('percent', String(percentOf(c.what, c.to)))}
                    aria-invalid={err ? 'true' : undefined}
                    aria-describedby={err ? `${uid}-${row}-percent-err` : undefined}
                    oninput={(e) => edit(row, 'percent', e.currentTarget.value)}
                  />
                {/if}
              </div>
            {/each}
            <button type="button" class={btn} onclick={() => remove(row)}>Remove</button>
          </div>
          {#each ['what', 'month', 'percent'] as f (f)}
            {@const err = drafts[`${row}-${f}`]?.error}
            {#if err}
              <p id="{uid}-{row}-{f}-err" class={errCls}>{err}</p>
            {/if}
          {/each}
        </li>
      {/each}
    </ul>
    <div>
      <button type="button" class={btn} disabled={full} onclick={add}>Add a change</button>
      {#if changes.length >= WORLD_MAX_CHANGES}
        <span class={muted}>At most {WORLD_MAX_CHANGES} changes</span>
      {/if}
    </div>
  {:else}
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
  {/if}
  {#if view.fade}
    <p class={muted}>{view.fade}</p>
  {/if}
</div>
