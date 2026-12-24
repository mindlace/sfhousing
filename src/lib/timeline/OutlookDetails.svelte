<!--
  The outlook's details (the Inspector's Outlook branch): its line, each change in words, and for
  a sourced change a "Sources" list with the size's and the date's provenance. A custom outlook is
  edited here: a list of changes, each stored when its field commits.
-->
<script lang="ts">
  import { TIER_LABEL } from '$lib/fzp/labels';
  import type { Day } from '$lib/timelapse/time';
  import type { Calibration } from '$lib/timelapse/types';
  import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
  import { monthFirstDay } from '$lib/sim/world/months';
  import {
    CUSTOM_ID,
    CUSTOM_NOT_SOURCED,
    ERR_MONTH,
    addCustomRow,
    chooseOutlook,
    customWorld,
    editWhats,
    fromOfMonth,
    monthValueOf,
    multipleOf,
    percentOf,
    provenanceName,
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

  /** Each row's identity, in the order of `changes`; it stays with a change when a month edit
   *  re-sorts. */
  let ids = $state<number[]>([]);
  let nextId = 0;
  const rowIds = $derived(ids.length === changes.length ? ids : changes.map((_, i) => -1 - i));

  function rangeText(what: string): string {
    const w = whats.find((x) => x.what === what);
    return `Enter ${w?.min ?? -75} to ${w?.max ?? 300}`;
  }

  /** Stores the rows (each with its id) sorted by month; the ids follow their changes. */
  function commit(
    rows: { id: number; c: CustomChange }[],
    key: string | null,
    text: string,
    failure?: string
  ): void {
    const sorted = rows
      .map((r, i) => ({ r, i }))
      .sort((x, y) => x.r.c.from - y.r.c.from || x.i - y.i)
      .map(({ r }) => r);
    const res = customWorld(sorted.map((r) => r.c));
    if (!res.ok) {
      if (key) setDraft(key, text, failure ?? res.message);
      return;
    }
    if (key) setDraft(key, text, null);
    ids = sorted.map((r) => r.id);
    onworld(res.world, 'Outlook edited', key ? `outlook-${key}` : undefined);
  }

  /**
   * Checks a field on input (the error shows as the reader types) and, with `store`, stores it on
   * change. A valid draft keeps its text with no error so the field is not reset under the cursor.
   */
  function edit(
    row: number,
    field: 'what' | 'month' | 'percent',
    text: string,
    store = true
  ): void {
    const id = rowIds[row];
    const key = `${id}-${field}`;
    const c = changes[row];
    let next: CustomChange;
    if (field === 'what') {
      // The shown percent keeps its meaning for the new what when it is in that what's range.
      const to = multipleOf(text, String(percentOf(c.what, c.to)));
      next = { ...c, what: text, to: to ?? 1 };
      setDraft(`${id}-percent`, '', null);
    } else if (field === 'month') {
      const from = fromOfMonth(asOf, text);
      if (from === null) return setDraft(key, text, ERR_MONTH);
      next = { ...c, from };
    } else {
      const to = multipleOf(c.what, text);
      if (to === null) return setDraft(key, text, rangeText(c.what));
      next = { ...c, to };
    }
    if (!store) return setDraft(key, text, '');
    const rows = changes.map((x, i) => ({ id: rowIds[i], c: i === row ? next : x }));
    commit(rows, key, text, field === 'percent' ? rangeText(c.what) : undefined);
  }

  function add(): void {
    const next = addCustomRow(calibration, asOf, changes);
    if (next === null) return;
    const rows = next.map((c, i) => ({ id: i < changes.length ? rowIds[i] : nextId++, c }));
    commit(rows, null, '');
  }

  function remove(row: number): void {
    drafts = {};
    const rows = changes.map((c, i) => ({ id: rowIds[i], c })).filter((_, i) => i !== row);
    ids = rows.map((r) => r.id);
    const res = customWorld(rows.map((r) => r.c));
    if (res.ok) onworld(res.world, 'Outlook edited');
  }

  const control =
    'min-h-6 min-w-6 rounded-md border border-control-line bg-surface px-1 text-ink disabled:opacity-40 dark:border-control-line-dark dark:bg-surface-dark dark:text-ink-dark';
  const btn =
    'min-h-6 min-w-6 rounded-md border border-control-line px-2 font-semibold text-ink hover:bg-surface-raised disabled:opacity-40 dark:border-control-line-dark dark:text-ink-dark dark:hover:bg-surface-dark-raised';
  const errCls = 'text-red-800 dark:text-red-300';

  const muted = 'text-ink-muted dark:text-ink-dark-muted';
  const link = 'underline underline-offset-2 hover:no-underline';
  const name = provenanceName;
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
    <p class={muted}>{CUSTOM_NOT_SOURCED}</p>
    <ul class="flex flex-col gap-3">
      {#each changes as c, row (rowIds[row])}
        {@const id = rowIds[row]}
        {@const text = (field: string, stored: string) => drafts[`${id}-${field}`]?.text ?? stored}
        <li class="flex flex-col gap-1">
          <div class="flex flex-wrap items-end gap-2">
            {#each [{ f: 'what', l: 'What' }, { f: 'month', l: 'Month' }, { f: 'percent', l: 'Percent' }] as fld (fld.f)}
              {@const err = drafts[`${id}-${fld.f}`]?.error}
              <div class="flex flex-col">
                <label for="{uid}-{id}-{fld.f}" class={muted}>{fld.l}</label>
                {#if fld.f === 'what'}
                  <select
                    id="{uid}-{id}-what"
                    class={control}
                    value={c.what}
                    aria-invalid={err ? 'true' : undefined}
                    aria-describedby={err ? `${uid}-${id}-what-err` : undefined}
                    onchange={(e) => edit(row, 'what', e.currentTarget.value)}
                  >
                    {#each whats as w (w.what)}
                      <option value={w.what}>{w.label}</option>
                    {/each}
                  </select>
                {:else if fld.f === 'month'}
                  <input
                    id="{uid}-{id}-month"
                    type="month"
                    class={control}
                    min={minMonth}
                    max={maxMonth}
                    value={text('month', monthValueOf(c.from))}
                    aria-invalid={err ? 'true' : undefined}
                    aria-describedby={err ? `${uid}-${id}-month-err` : undefined}
                    oninput={(e) => edit(row, 'month', e.currentTarget.value, false)}
                    onchange={(e) => edit(row, 'month', e.currentTarget.value)}
                  />
                {:else}
                  <input
                    id="{uid}-{id}-percent"
                    type="number"
                    step="1"
                    class="{control} w-20"
                    value={text('percent', String(percentOf(c.what, c.to)))}
                    aria-invalid={err ? 'true' : undefined}
                    aria-describedby={err ? `${uid}-${id}-percent-err` : undefined}
                    oninput={(e) => edit(row, 'percent', e.currentTarget.value, false)}
                    onchange={(e) => edit(row, 'percent', e.currentTarget.value)}
                  />
                {/if}
              </div>
            {/each}
            <button type="button" class={btn} onclick={() => remove(row)}>Remove</button>
          </div>
          {#each ['what', 'month', 'percent'] as f (f)}
            {@const err = drafts[`${id}-${f}`]?.error}
            {#if err}
              <p id="{uid}-{id}-{f}-err" class={errCls}>{err}</p>
            {/if}
          {/each}
        </li>
      {/each}
    </ul>
    <div>
      <button type="button" class={btn} disabled={full} onclick={add}>Add a change</button>
      {#if changes.length >= WORLD_MAX_CHANGES}
        <span class={muted}>At most {WORLD_MAX_CHANGES} changes</span>
      {:else if full}
        <span class={muted}>At most 12 months</span>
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
                        rel="noopener noreferrer"
                      >
                        {name(row.p)}
                      </a>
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
