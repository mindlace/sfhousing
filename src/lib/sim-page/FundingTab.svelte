<!--
  The Funding tab (funding-ui spec 4.4, 4.5, 4.9, 4.10). One column, the same at every width:
  - the coverage line and the "Coverage over time" disclosure (status: above every control);
  - "Today's funding": the baseline groups as select buttons (aria-pressed), each expanding its
    FundingGroupEditor in place under it. With a round `schedule`, a State or federal group shows
    no yearly amount: after its button, a list of its programmes that hold rounds, each with its
    next round and odds (or "No round") and the sources listed under it (money-page spec);
  - "Money you add": the added pools (FundingPoolRow, each expanding its editor in place), the
    open draft pool after them, or "Nothing added yet.", then "+ Add money" (AddMoney: the
    presets and "Your own source");
  - the closed "Sources and tiers" details.
  Every edit is one labelled store change, its coalesce key suffixed with the run number (a run
  ends when the selection changes or the tab remounts), announced with the new coverage summary
  when the coverage text changed. The open draft lives in SimPage's FundingDrafts, not here.
-->
<script module lang="ts">
  /** Coalesce runs, numbered across mounts, so a remounted tab never resumes an old run. */
  let runs = 0;
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import {
    COVERAGE_CHANCE_NOTE,
    COVERAGE_OFF_SHORT_SENTENCE4,
    COVERAGE_RUN_SENTENCE4,
    coverageShortLine
  } from '$lib/timeline/money-copy';
  import Explain from '$lib/timeline/Explain.svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    AFFORDABLE,
    AVERAGE_DRAWN,
    DRAW_UP_FRONT,
    MARKET_TERMS,
    resolveTerms
  } from '$lib/sim/finance';
  import type { Calibration, Day, Pool, TermKey } from '$lib/timelapse/types';
  import {
    COVERAGE_PRIVATE_SENTENCE,
    COVERAGE_RULE_SENTENCE,
    COVERAGE_SIZE_SENTENCE,
    DRAFT_OPEN_DESC,
    MONTH_OFFER_CAVEAT,
    NOTHING_ADDED,
    NO_CEILING,
    NO_ROUND,
    POOL_LIMIT_DESC,
    addProgrammeName,
    PROGRAMME_LIMIT_DESC,
    SWITCHED_OFF,
    TERM_NAME,
    affordableCostText,
    checkLineText,
    coverageStepText,
    coverageSummaryText,
    customValueText,
    groupChangesText,
    groupLendsText,
    groupPaysText,
    nextRoundText,
    noSourcedValueText,
    notOfferedText,
    perYearText,
    smallProjectsCaveat,
    typedTermText,
    winsText
  } from './funding-copy';
  import type { FundingDrafts } from './funding-drafts.svelte';
  import {
    addPresetEdit,
    completeDraft,
    isRefused,
    newOwnPool,
    newProgramme,
    type FundingEdit,
    type PoolDraft,
    type ProgrammeDraft,
    type Refused
  } from './funding-edit';
  import { FINANCE_LIMITS } from '$lib/sim/levers/finance';
  import { fundingPresets, pastItems, type FundingPreset } from './funding-presets';
  import {
    addedPresets,
    baselineGroups,
    coverageSizeMixed,
    coverageSteps,
    customValues,
    groupOf,
    poolsOf,
    roundRows,
    termRows,
    windowEnd,
    type BaselineGroup,
    type FundingRowId,
    type RoundRow
  } from './funding-view';
  import type { RoundSchedule } from './round-view';
  import AddMoney from './AddMoney.svelte';
  import FundingGroupEditor from './FundingGroupEditor.svelte';
  import FundingPoolRow from './FundingPoolRow.svelte';
  import MarketTerms from './MarketTerms.svelte';
  import ProgrammeList from './ProgrammeList.svelte';
  import type { ProgrammeHost } from './ProgrammeEditor.svelte';
  import type { EditStore } from '$lib/timeline/lens';
  import SourceList from './SourceList.svelte';

  interface Props {
    store: EditStore;
    /** Only those rows (no "Add money"); absent: the whole tab. */
    only?: { tag: 'baseline' } | { tag: 'fund'; pool: string } | { tag: 'terms' };
    /** Debt terms render as text: an existing fund policy's terms change by ending it. */
    termsReadOnly?: boolean;
    /** The day the coverage figure and a programme's cost per home are priced on. */
    priceDay?: Day;
    /** A calibration with `market` and `baselineFunding` (`simTabs` offers the tab only then). */
    calibration: Calibration;
    /** The page's one unfinished pool or programme (Tasks 6 and 7 open it). */
    drafts: FundingDrafts;
    /** Speaks an edit's label, then the new coverage summary when it changed (WCAG 4.1.3). */
    announce: (m: string) => void;
    /** The document's rounds (Inspector); absent or null: no round rows. */
    schedule?: RoundSchedule | null;
  }

  let {
    store,
    only = undefined,
    termsReadOnly = false,
    priceDay = undefined,
    calibration,
    drafts,
    announce,
    schedule = null
  }: Props = $props();

  const uid = $props.id();
  let rowsEl = $state<HTMLDivElement>();

  const baseline = $derived(calibration.baselineFunding);
  const asOf = $derived(calibration.asOf);
  /** What the figures are priced on; dates are still checked against `asOf`. */
  const priced = $derived(priceDay ?? calibration.asOf);
  const showBaseline = $derived(only === undefined || only.tag === 'baseline');
  const showPools = $derived(only === undefined || only.tag === 'fund');
  const showTerms = $derived(only === undefined || only.tag === 'terms');
  const f = $derived(store.policy.funding);
  const presets = $derived(fundingPresets(calibration));

  const steps = $derived(baseline ? coverageSteps(f, baseline, priced, windowEnd(asOf)) : []);
  const summary = $derived(steps.length > 0 ? coverageSummaryText(steps) : '');
  const sized = $derived(steps.map((s) => coverageSizeMixed(f, baseline, s.from)));
  const groups = $derived(baseline ? baselineGroups(f, baseline, priced) : []);
  /** R22: the smallest project size today's affordable programmes reach. */
  const smallest = $derived(
    Math.min(
      ...(baseline?.programmes ?? []).filter((g) => g.reach === 'affordable').map((g) => g.minHomes)
    )
  );

  let coverageOpen = $state(false);
  /** A refused edit's text: always present, spoken when it appears (WCAG 4.1.3). */
  let alertText = $state('');

  // ---- selection (one row at a time) ----

  let picked = $state.raw<FundingRowId | null>(null);
  /**
   * The selected row, while it still exists: an undo or redo that removes the selected pool
   * clears the selection in the same render (4.9), as `liveSelection` does for layers.
   */
  const selected = $derived.by((): FundingRowId | null => {
    if (picked === null) return null;
    if (picked.kind === 'pool') {
      const id = picked.id;
      return f.pools.some((p) => p.id === id) ? picked : null;
    }
    const g = picked.group;
    return groups.some((x) => x.group === g) ? picked : null;
  });
  // The effect forgets a row that left the policy, so a Redo does not bring its selection back
  // (SimPage's rule for layers and painted areas).
  $effect(() => {
    if (picked !== null && selected === null) picked = null;
  });
  const rowKey = (r: FundingRowId | null): string =>
    r === null ? '' : r.kind === 'pool' ? `pool:${r.id}` : `group:${r.group}`;
  const selKey = $derived(rowKey(selected));

  /**
   * The current coalesce run: renewed on mount and on every selection change, so a later edit of
   * the same field is a new undo step. A different key is PolicyStore's run boundary.
   */
  let run = ++runs;
  $effect.pre(() => {
    void selKey;
    run = ++runs;
  });

  function select(r: FundingRowId | null): void {
    picked = r;
    if (r === null) return;
    const key = rowKey(r);
    void tick().then(() =>
      rowsEl?.querySelector(`[data-funding-row="${key}"]`)?.scrollIntoView({ block: 'nearest' })
    );
  }

  // ---- edits ----

  function onedit(e: FundingEdit | Refused): void {
    if (isRefused(e)) {
      alertText = e.refused;
      return;
    }
    alertText = '';
    // Read before the change: `summary` is derived from the store and follows it at once.
    const said = summary;
    const before = store.policy;
    store.apply(e.change, e.label, e.coalesce === undefined ? undefined : `${e.coalesce}@${run}`);
    if (store.policy === before || !baseline) return;
    const after = coverageSummaryText(
      coverageSteps(store.policy.funding, baseline, priced, windowEnd(asOf))
    );
    announce(`${e.label}.${after === said ? '' : ` ${after}`}`);
  }

  // ---- row text ----

  function groupAmount(g: BaselineGroup): string {
    if (g.off) return SWITCHED_OFF;
    return g.noCeiling ? NO_CEILING : perYearText(g.perYear);
  }

  /** A State or federal group's programmes that hold rounds; none without a schedule. */
  function roundsOf(g: BaselineGroup): RoundRow[] {
    const model = calibration.rounds;
    if (schedule === null || model === undefined || !baseline || g.group === 'city') return [];
    return roundRows(baseline, model, f, schedule, g.group, priced);
  }

  const roundText = (r: RoundRow): string[] =>
    r.next === null ? [NO_ROUND] : [nextRoundText(r.next.day), winsText(r.next.odds)];

  /** A round group shows no amount: only whether it is switched off. */
  const groupHead = (g: BaselineGroup, rounds: RoundRow[]): string =>
    rounds.length === 0
      ? `${g.name} · ${groupAmount(g)}`
      : g.off
        ? `${g.name} · ${SWITCHED_OFF}`
        : g.name;

  /** What the sibling status speaks: the amount, or a round group's first programme. */
  const groupStatus = (g: BaselineGroup, rounds: RoundRow[]): string =>
    rounds.length === 0
      ? `${g.name}: ${groupAmount(g)}; ${groupPays(g)}`
      : `${g.name}: ${rounds[0].label}, ${roundText(rounds[0]).join(', ')}; ${groupPays(g)}`;

  function groupPays(g: BaselineGroup): string {
    return (
      groupPaysText(g.perHome) + (g.lentPerHome > 0 ? `; ${groupLendsText(g.lentPerHome)}` : '')
    );
  }

  // ---- adding money (4.6) ----

  let addOpen = $state(false);
  /** A refused preset's text, in the chooser's alert line. */
  let addAlert = $state('');
  // The alert belongs to the open chooser: closing it clears the text.
  $effect.pre(() => {
    if (!addOpen) addAlert = '';
  });

  const poolDraft = $derived(drafts.draft?.kind === 'pool' ? drafts.draft.pool : null);
  const addDisabled = $derived(
    drafts.isOpen
      ? DRAFT_OPEN_DESC
      : f.pools.length >= FINANCE_LIMITS.pools
        ? POOL_LIMIT_DESC
        : null
  );
  const past = $derived(pastItems(f, asOf));
  const pastOf = (id: string) => ({
    pool: past.pools.includes(id),
    inflows: past.inflows.filter((x) => x.pool === id).map((x) => x.index)
  });
  /** Pools whose name the page generated and the user never edited (page memory, 4.9). */
  const autoNamed = new SvelteSet<string>();

  const rowEl = (key: string): HTMLElement | null =>
    rowsEl?.querySelector<HTMLElement>(`[data-funding-row="${key}"]`) ?? null;
  const addButton = (): HTMLElement | null =>
    rowsEl?.querySelector<HTMLElement>('[data-funding-add]') ?? null;

  /** Focuses `field` in a row after the next render. */
  async function focusIn(key: string, field: string): Promise<void> {
    await tick();
    rowEl(key)?.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus();
  }

  function onpreset(p: FundingPreset): void {
    const e = addPresetEdit(store.policy, p);
    if (isRefused(e)) {
      addAlert = e.refused;
      return;
    }
    addAlert = '';
    const had = new Set(f.pools.map((x) => x.id));
    onedit(e);
    addOpen = false;
    const added = store.policy.funding.pools.find((x) => !had.has(x.id));
    if (added !== undefined) {
      select({ kind: 'pool', id: added.id });
      void focusIn(`pool:${added.id}`, 'kind');
      return;
    }
    // Only dated changes: select the affected group and focus its new change (4.6).
    const entry = p.baselineScale[0];
    const target = baseline?.pools.find((x) => x.id === entry?.pool);
    if (entry === undefined || target === undefined) return;
    const group = groupOf(target.kind);
    select({ kind: 'baselineGroup', group });
    void tick().then(() =>
      rowEl(`group:${group}`)
        ?.querySelector<HTMLElement>(`[data-scale-line][data-scale-from="${entry.from}"]`)
        ?.focus()
    );
  }

  function onownpool(): void {
    addAlert = '';
    addOpen = false;
    drafts.open({ kind: 'pool', pool: newOwnPool(asOf) });
    void focusIn('draft', 'kind');
  }

  /**
   * A draft's next state: kept as a draft while incomplete, else added in one store change and
   * shown as its row, focus staying in the field just committed (4.6).
   */
  function ondraft(d: PoolDraft, field: string): void {
    if (drafts.draft?.kind !== 'pool') return;
    const next = { kind: 'pool' as const, pool: d };
    const e = completeDraft(next, store.policy, baseline);
    if (e === null) {
      drafts.open(next);
      return;
    }
    const had = new Set(f.pools.map((x) => x.id));
    drafts.discard();
    onedit(e);
    const added = store.policy.funding.pools.find((x) => !had.has(x.id));
    if (added === undefined) return;
    if (!d.labelEdited) autoNamed.add(added.id);
    select({ kind: 'pool', id: added.id });
    void focusIn(`pool:${added.id}`, field);
  }

  function ondiscard(): void {
    drafts.discard();
    void tick().then(() => addButton()?.focus());
  }

  /** A pool row's edit; after its removal, focus the row now at its index, else Add money. */
  function poolEdit(i: number, id: string, e: FundingEdit | Refused): void {
    onedit(e);
    if (store.policy.funding.pools.some((x) => x.id === id)) return;
    void tick().then(() => {
      const next = store.policy.funding.pools[i];
      const el =
        next === undefined ? null : rowEl(`pool:${next.id}`)?.querySelector<HTMLElement>('button');
      (el ?? addButton())?.focus();
    });
  }

  /** With `only` naming a City pool (no pool of the policy's own): that baseline pool. */
  const cityPool = $derived(
    only?.tag === 'fund' && !f.pools.some((p) => p.id === only.pool)
      ? baseline?.pools.find((p) => p.id === only.pool)
      : undefined
  );

  // ---- programmes and market terms (4.8, 4.8a) ----

  const slope = $derived(calibration.market?.slope.perCostShare ?? null);
  const progDraft = $derived(drafts.draft?.kind === 'programme' ? drafts.draft.prog : null);
  /** Programmes in the policy, with a new programme's draft (4.6: a draft counts). */
  const progCount = $derived(
    f.programmes.length + (progDraft !== null && progDraft.replaces === null ? 1 : 0)
  );
  const progAddDisabled = $derived(
    drafts.isOpen
      ? DRAFT_OPEN_DESC
      : progCount >= FINANCE_LIMITS.programmes
        ? PROGRAMME_LIMIT_DESC
        : null
  );
  /**
   * A programme draft is shown only in its pool's list, or in the row of the programme it
   * replaces. An undo or redo that removes that pool or programme leaves it nowhere, its Discard
   * unreachable and every add control disabled, so it is discarded (4.6). Not announced: the
   * live region already says "Undid: …", naming the step that took the draft's place away.
   * A pool draft names nothing in the store and cannot be stranded this way.
   */
  $effect(() => {
    if (progDraft === null) return;
    const placed =
      poolsOf(f, baseline).some((p) => p.id === progDraft.pool) &&
      (progDraft.replaces === null || f.programmes.some((g) => g.id === progDraft.replaces));
    if (!placed) drafts.discard();
  });
  const termInputId = (k: TermKey): string => `${uid}-term-${k}`;
  const terms = $derived(termRows(f, ['grant', 'loan', 'guarantee']));

  /** Focuses `field` in a programme row after the next render. */
  async function focusProg(key: string, field: string): Promise<void> {
    await tick();
    rowsEl?.querySelector<HTMLElement>(`[data-prog-row="${key}"] [data-field="${field}"]`)?.focus();
  }

  /**
   * A draft programme's next state: kept while incomplete; added (or, for a stored programme's
   * new instrument, changed) in one store change once complete, focus staying in the field just
   * committed (4.6). A draft that completes to the stored programme unchanged is closed.
   */
  function onprogdraft(d: ProgrammeDraft, field: string): string | null {
    if (!baseline) return null;
    const next = { kind: 'programme' as const, prog: d };
    const e = completeDraft(next, store.policy, baseline);
    if (e === null) {
      const inst = d.prog.instrument;
      const open = d.replaces === null || (inst.kind === 'loan' && inst.rate === null);
      if (open) drafts.open(next);
      else drafts.discard();
      return null;
    }
    const had = new Set(f.programmes.map((g) => g.id));
    drafts.discard();
    onedit(e);
    const key =
      d.replaces ?? store.policy.funding.programmes.find((g) => !had.has(g.id))?.id ?? null;
    if (key !== null) void focusProg(key, field);
    return key;
  }

  /** "+ What it pays for": a new programme on `pool`, added at once when every field has a value. */
  function onaddprog(pool: Pool): string | null {
    if (!baseline || progAddDisabled !== null) return null;
    const { label: _label, ...prog } = newProgramme(pool, baseline);
    void _label;
    const d: ProgrammeDraft = { replaces: null, pool: pool.id, prog };
    const e = completeDraft({ kind: 'programme', prog: d }, store.policy, baseline);
    if (e === null) {
      drafts.open({ kind: 'programme', prog: d });
      return 'draft';
    }
    const had = new Set(f.programmes.map((g) => g.id));
    onedit(e);
    return store.policy.funding.programmes.find((g) => !had.has(g.id))?.id ?? null;
  }

  function ongoterms(): void {
    void tick().then(() => document.getElementById(termInputId('guaranteeRateCut'))?.focus());
  }

  const host = $derived<ProgrammeHost | undefined>(
    baseline
      ? {
          baseline,
          asOf,
          priceDay: priced,
          slope,
          presets,
          draft: progDraft,
          addDisabled: progAddDisabled,
          onadd: onaddprog,
          ondraft: onprogdraft,
          ondiscard: () => drafts.discard(),
          ongoterms,
          onpick: () => {
            run = ++runs;
          }
        }
      : undefined
  );

  // ---- sources and tiers ----

  /** Presets in the policy with provenance to list (a dated-change preset today has none). */
  const presetSources = $derived(addedPresets(f, presets).filter((p) => p.provenance.length > 0));
  /** Every evidence field holding a custom value (4.10), as "{name}: {field} is your value …". */
  const customLines = $derived(
    baseline ? customValues(f, baseline, presets).map((c) => customValueText(c.name, c.field)) : []
  );
  const typedTerms = $derived(resolveTerms(MARKET_TERMS, f.terms).custom);
  const unsourcedTerms = (Object.keys(MARKET_TERMS) as TermKey[]).flatMap((k) => {
    const e = MARKET_TERMS[k];
    return e.value === null && 'reason' in e ? [{ key: k, reason: e.reason }] : [];
  });

  const rowClass = (on: boolean): string =>
    `flex flex-col rounded-md border p-1 ${
      on
        ? 'border-accent bg-surface-raised dark:border-accent-dark dark:bg-surface-dark-raised'
        : 'border-line bg-surface dark:border-line-dark dark:bg-surface-dark'
    }`;
  const rowButton =
    'flex min-h-6 w-full flex-col items-start rounded-md px-1 py-1 text-left hover:bg-surface-raised dark:hover:bg-surface-dark-raised';
  const muted = 'text-ink-muted dark:text-ink-dark-muted';
  const link = 'min-h-6 min-w-6 rounded-md px-1 font-semibold underline aria-disabled:opacity-40';
</script>

<div class="flex flex-col gap-4 text-sm text-ink dark:text-ink-dark">
  {#if baseline && steps.length > 0}
    <!-- Status of the policy, not a control: above every button (owner's rule). -->
    <div class="flex flex-col items-start gap-1">
      <p class="font-semibold">
        {#if steps[0].certain}
          {coverageShortLine(steps[0])}
        {:else}
          <Explain text={COVERAGE_CHANCE_NOTE}>{coverageShortLine(steps[0])}</Explain>
        {/if}
      </p>
      <button
        type="button"
        aria-expanded={coverageOpen}
        aria-controls="{uid}-coverage"
        class={link}
        onclick={() => (coverageOpen = !coverageOpen)}
        >Coverage over time <span aria-hidden="true">{coverageOpen ? '−' : '+'}</span></button
      >
      <div id="{uid}-coverage" hidden={!coverageOpen} class="flex flex-col gap-1">
        <!-- One line per date the bundle changes; today is the coverage line above. -->
        {#if steps.length > 1}
          <ul class="flex flex-col gap-1">
            {#each steps.slice(1) as s, i (s.from)}
              <li>{coverageStepText(s, sized[i + 1])}</li>
            {/each}
          </ul>
        {/if}
        <p>{COVERAGE_RUN_SENTENCE4}</p>
        <p>{COVERAGE_RULE_SENTENCE}</p>
        <p>{COVERAGE_OFF_SHORT_SENTENCE4}</p>
        {#if sized.some((x) => x)}
          <p>{COVERAGE_SIZE_SENTENCE}</p>
        {/if}
        <p>{COVERAGE_PRIVATE_SENTENCE}</p>
        <!-- The model's known limits come last: they bound the line rather than explain it. -->
        {#if Number.isFinite(smallest) && smallest > 0}
          <p class={muted}>{smallProjectsCaveat(smallest)}</p>
        {/if}
        <p class={muted}>{MONTH_OFFER_CAVEAT}</p>
      </div>
    </div>

    <div bind:this={rowsEl} class="flex flex-col gap-4">
      {#if showBaseline}
        <section class="flex flex-col gap-2">
          <h3 class="font-semibold">Today's funding</h3>
          <ul class="flex flex-col gap-2">
            {#each groups as g (g.group)}
              {@const on = selected?.kind === 'baselineGroup' && selected.group === g.group}
              {@const rounds = roundsOf(g)}
              <li data-funding-row="group:{g.group}" class={rowClass(on)}>
                <button
                  type="button"
                  aria-pressed={on}
                  class={rowButton}
                  onclick={() => select(on ? null : { kind: 'baselineGroup', group: g.group })}
                >
                  <span class="font-semibold">{groupHead(g, rounds)}</span>
                  <span class={muted}>{groupPays(g)}</span>
                  {#if g.changesFrom !== null}
                    <span class={muted}>{groupChangesText(g.changesFrom)}</span>
                  {/if}
                </button>
                <!-- A button's children are presentational: a changed amount is also a sibling
                   status, so it is spoken (WCAG 4.1.3). -->
                <span role="status" class="sr-only">{groupStatus(g, rounds)}</span>
                {#if rounds.length > 0}
                  <ul class="flex flex-col gap-1 px-1 pb-1" data-round-rows>
                    {#each rounds as r (r.pool)}
                      <li class="flex flex-col">
                        <span class="font-semibold">{r.label}</span>
                        <span class="flex flex-wrap gap-x-2">
                          {#each roundText(r) as t (t)}<span>{t}</span>{/each}
                        </span>
                        {#if r.under.length > 0}
                          <ul class="flex flex-col pl-2 {muted}">
                            {#each r.under as u, i (i)}<li>{u}</li>{/each}
                          </ul>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if on}
                  <FundingGroupEditor
                    group={g}
                    policy={store.policy}
                    {baseline}
                    {asOf}
                    {onedit}
                    host={host!}
                  />
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if showPools}
        <section class="flex flex-col gap-2">
          {#if only === undefined}
            <h3 class="font-semibold">Money you add</h3>
          {/if}
          {#if only === undefined && f.pools.length === 0 && poolDraft === null}
            <p class={muted}>{NOTHING_ADDED}</p>
          {:else}
            <ul class="flex flex-col gap-2">
              {#each f.pools as pool, i (pool.id)}
                {#if only === undefined || (only.tag === 'fund' && only.pool === pool.id)}
                  <!-- With `only` naming this pool, its editor is open: the policy is selected. -->
                  {@const on =
                    only !== undefined || (selected?.kind === 'pool' && selected.id === pool.id)}
                  <FundingPoolRow
                    {pool}
                    id={pool.id}
                    selected={on}
                    policy={store.policy}
                    {presets}
                    past={pastOf(pool.id)}
                    {asOf}
                    autoName={autoNamed.has(pool.id)}
                    onselect={only === undefined
                      ? () => select(on ? null : { kind: 'pool', id: pool.id })
                      : undefined}
                    onedit={(e) => poolEdit(i, pool.id, e)}
                    {host}
                    {termsReadOnly}
                  />
                {/if}
              {/each}
              {#if only === undefined && poolDraft !== null}
                <!-- The draft in the place the pool will take (4.6). -->
                <FundingPoolRow
                  pool={poolDraft}
                  id={null}
                  selected={true}
                  policy={store.policy}
                  {presets}
                  past={{ pool: false, inflows: [] }}
                  {asOf}
                  onselect={() => {}}
                  {onedit}
                  {ondraft}
                  {ondiscard}
                />
              {/if}
            </ul>
          {/if}
          {#if cityPool !== undefined && host !== undefined}
            <!-- Programmes a user added to a City pool: the pool is the City's, the list theirs. -->
            <section data-funding-row="pool:{cityPool.id}" class="flex flex-col gap-1">
              <h4 class="font-semibold">{cityPool.label}</h4>
              <ProgrammeList
                pools={[cityPool]}
                addPool={cityPool}
                poolChoices={null}
                addName={addProgrammeName(cityPool.label)}
                added
                policy={store.policy}
                {host}
                {onedit}
              />
            </section>
          {/if}
          {#if only === undefined}
            <AddMoney
              {presets}
              disabledReason={addDisabled}
              alert={addAlert}
              {onpreset}
              {onownpool}
              bind:open={addOpen}
            />
          {/if}
        </section>
      {/if}

      {#if showTerms}
        <MarketTerms rows={terms} policy={store.policy} {onedit} inputId={termInputId} />
      {/if}
    </div>

    <p role="alert" class="text-red-800 dark:text-red-300 {alertText ? '' : 'sr-only'}">
      {alertText}
    </p>

    {#if showBaseline}
      <details class="text-xs {muted}">
        <summary
          class="flex min-h-6 min-w-6 cursor-pointer items-center font-semibold text-ink dark:text-ink-dark"
          >Sources and tiers</summary
        >
        <div class="mt-1 flex flex-col gap-1">
          <p>Today's funding:</p>
          <SourceList items={baseline.provenance} />
          <p>
            {checkLineText(baseline.check.impliedHomesPerYear, baseline.check.observedHomesPerYear)}
          </p>
          <SourceList items={[baseline.check.provenance]} />
          {#each presetSources as p (p.id)}
            <p>{p.label}:</p>
            <SourceList items={p.provenance} />
          {/each}
          {#each customLines as line, i (i)}
            <p>{line}</p>
          {/each}
          {#each typedTerms as k (k)}
            <p>{typedTermText(k)}</p>
          {/each}
          <p>{COVERAGE_RULE_SENTENCE}</p>
          <p>
            {affordableCostText(
              AFFORDABLE.value.costPerHome,
              AFFORDABLE.value.ownPerHome,
              AFFORDABLE.provenance.tier
            )}
          </p>
          <SourceList items={[AFFORDABLE.provenance]} />
          {#each unsourcedTerms as t (t.key)}
            <p>{TERM_NAME[t.key]}: {noSourcedValueText(t.reason)}</p>
          {/each}
          <p>How a loan is drawn, an assumption:</p>
          <SourceList items={[DRAW_UP_FRONT.provenance, AVERAGE_DRAWN.provenance]} />
          {#each presets.filter((p) => !p.available) as p (p.id)}
            <p>{notOfferedText(p.label, p.reason ?? '')}</p>
          {/each}
        </div>
      </details>
    {/if}
  {/if}
</div>
