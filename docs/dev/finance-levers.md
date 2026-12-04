# Funding levers: `FinanceLevers` and `buildFinance`

The funding part of the lever document, and how it compiles onto the dataset's baseline funding for the plan. Source: `src/lib/sim/levers/finance.ts` (parser, limits, `buildFinance`), `types.ts` (`FinanceLevers`, schema 3), `apply.ts` (`planOf`, `bare()`, `twinInput`), and the timeline host (`src/lib/sim/world/host.ts`, the worker's guard). Spec: `docs/superpowers/specs/2026-11-09-finance-levers-design.md` (sections 4.1 and 4.4). Everything here is worker-safe and pure except the host. The page side (the policy, the schema-3 loader, presets) is in [sim-funding.md](sim-funding.md) and [plan-sharing.md](plan-sharing.md); the engine that consumes the result is in [finance-engine.md](finance-engine.md) and [world-funding.md](world-funding.md).

## The document

```ts
interface FinanceLevers {
  baselineScale: { pool: string; from: Day; scale: number }[];
  pools: Pool[];
  programmes: Programme[];
  terms: Partial<Record<TermKey, number>>;
}
```

`SimLevers.finance` carries it, and `DEFAULT_LEVERS.finance` is `{ baselineScale: [], pools: [], programmes: [], terms: {} }`: the baseline as the dataset gives it. `baselineScale` multiplies the inflows of a baseline pool that arrive on or after `from` (scale 0 to 10; the latest entry at or before a day applies). `pools` and `programmes` are the user's additions. `terms` are market terms the user typed (`finance-model`): a typed term replaces the sourced or unsourced one and is labelled "custom, not sourced" wherever it is read.

## Parse rules in brief

`parseFinanceLevers(v, path)` uses the house guards (`record()` rejects unknown and missing keys) and throws `LeverFormatError(path, message)` on the first bad field. Under a policy the same error is re-pathed to `funding.…` (`viaLevers`), and under a stored document to `/policy/funding/…` (`pointer`, `sim-doc.ts`).

- **Limits** (`FINANCE_LIMITS`, tier 4): 12 added pools, 12 inflows a pool, 24 added programmes, 24 scale entries, labels of 1 to 80 characters (stored trimmed), ids of at most 40 characters.
- **Ids.** Every id matches `^[a-z0-9][a-z0-9-]{0,39}$`. An added id (a pool or a programme) also starts `u-` and is unique in its own list (pools and programmes are separate id spaces). Baseline ids never start `u-`, so the parser tells an added pool reference from a baseline one without the dataset: a scale entry's `pool` must **not** start `u-`; a programme's `pool` that starts `u-` must name an added pool. An added id can never equal a baseline id, so there is no collision check.
- **Days** are integers from `FIRST_DAY` 10957 (2000-01-01) to `LAST_DAY` 47482 (2100-01-01). The parser cannot see `asOf`, so it never compares a day with it.
- **Pools** go through the shared `checkPool` (`src/lib/timelapse/model.ts`) after the key check: the one function the dataset's baseline pools and an added pool are checked by (kind, inflow shapes, `to` null or at least `from`, `debt` non-null exactly for `goBond` and `cop`, leverage above 0 and 1 unless `bank`). Its `CalibrationFormatError` is rethrown as a `LeverFormatError` with the same path and text. An `uncapped` key on an added pool (an older stored document's) is accepted with any value and ignored: the parsed pool never has it, so a re-serialised document has none and parses to the same document. Then the added-only rules: inflows are 1 to 12, dollars are integers from 1 to `MAX_DOLLARS` (100 billion), a bank's leverage is at most 10. A fractional inflow `dollars` fails the shared `checkPool` first (`expected an integer`), so the table's whole-dollars message (`expected whole dollars from 1 to 100000000000`) shows only for an out-of-range integer.
- **Programmes** do not use `checkProgramme` (that one validates the grants-only baseline, with `minHomes` of at least 1). An added programme may be a loan or a guarantee, may have `minHomes` 0 (0 to 10,000), and may name a baseline pool. The instrument must have exactly the keys of its `kind`, then `validateInstrument` (`finance-model`) must return null. `tiers` are non-null exactly for `affordable` reach: the four income tiers, each at least 0, summing to 1 within 1e-9, stored as given. An invalid `pool` id gives `expected a pool id`; a negative tier gives `expected a number of 0 or more`.
- **Scale entries** are sorted by `pool` (code-unit order), then strictly ascending `from`, with no two on one day. An order error is reported at the **later** of the two entries (`finance.baselineScale[i]` with `i` the second).
- **Terms.** Each key is one of the five `TermKey`s, optional. A typed term is a finite number that `resolveTerms(MARKET_TERMS, { [key]: x })` accepts (ranges are `finance-model`'s input bounds: `constructionRate` 0 to 0.25, `constructionYears` 0.25 to 10, `requiredReturn` 0.01 to 0.25, `guaranteeRateCut` 0 to 0.05, `lossOnExit` 0 to 1); a `RangeError` becomes a `LeverFormatError` at `terms.<key>`. A typed term is kept even when it equals the sourced value.
- **A term an instrument needs is not a parse rule.** `MARKET_TERMS` is code and a later release may un-source a term; a stored policy must not turn corrupt when it does. Missing terms are dropped on load with a report entry ([sim-funding.md](sim-funding.md)), refused on publish ([plan-sharing.md](plan-sharing.md)), and guarded in `buildFinance`.

## `buildFinance(base, f, asOf)`

`planOf` sets `finance: buildFinance(base.finance, levers.finance, base.asOf)` on the plan, and leaves the key out when the result is undefined, so a run without public money is unchanged. The steps, in order:

1. **No model.** `base` undefined (the dataset has no `baselineFunding` or `market`, so `buildSimInput` set none): return undefined whatever `f` holds. The funding stays in the policy but is not used, and the loader reports it as `unusable`. Without a market model there is no slope, so no programme can be priced; refusing the levers instead would leave a policy from a newer dataset unable to run on an older one.
2. **Identity.** `f` with no scale entry, no added pool, no added programme and no typed term returns `base` itself (the same object), or `base` with the round setting given where it differs, so a run with no funding changes has an input identical to the twin's, and the memoised precompute is shared. This is exact: `base.terms` is `resolveTerms(MARKET_TERMS)`.
3. **The id check**, throwing `LeverFormatError`: `finance.baselineScale[i].pool` and then `finance.programmes[i].pool` (not starting `u-`) with `no baseline pool <id> in this data`.
4. **Terms and the missing-term guard.** `terms = resolveTerms(MARKET_TERMS, f.terms)`. Every programme, baseline and added, whose `missingTerms(instrument, terms)` is non-empty throws at `finance.programmes[i].instrument` (a baseline one at `base.programmes[i].instrument`) with `<kind> needs <key>, which is not sourced`. The page drops such programmes on load and never sends one.
5. **Scaling.** A baseline pool with no entry keeps its object. For one with entries, the entries cut time into runs from `asOf` (run 0 up to the day before the first entry, then one run from each entry's `from`, the last open). Arrivals always come from `inflowArrivals(inflow, lo, hi)` (the engine's own function, `lo` never below `asOf`, `hi` the run's last day or `LAST_DAY`), so the plan gets exactly the arrivals the engine would, and none before `asOf`.
   - Every baseline pool is scaled this way, the federal pool included. A pool's `once` inflow becomes a `once` of `round(dollars × scale)` on its arrival day, dropped at 0. A `yearly` inflow becomes, per bounded run at a scale above 0, one `once` per arrival; for the open run, a `yearly` inflow restarted at `a`, the first arrival that falls on the inflow's own month and day (so a 29 February inflow never restarts from a 28 February), with earlier arrivals of the run as `once`s. New inflows are in day order.
   - **Off spans** (below).
6. **Order.** Pools are the baseline's in dataset order, then the added ones in document order; programmes likewise; `off` is `base.off` then the new spans by baseline pool order and then `from`; `terms` is step 4's. Added pools pass as written (the engine's `inflowArrivals` clips an inflow dated before `asOf`). Under rounds the result also carries `rounds` and `roundSetting`, and leaves out every programme of reach `market` and an added pool it leaves with no programme (`withoutMarket`). The result is a new object; `base` is never mutated.

### Off spans (F7)

For a stretch of a baseline pool's `baselineScale` entries at scale 0, `buildFinance` emits one `off` span `{ pool, from, to }`: `from` is the first zero entry's `from` (not clipped at `asOf`), `to` the day before the next entry above 0, or null. The pool's arrivals inside the span are scaled to 0 and dropped, so they are absent from `plan.finance` inflows; the engine and the score skip off days themselves as well. Programme ids are never split or renamed.

The test that pins it is `'scale 0 then 1 on a pool: one off span, no arrival inside it'` in `src/lib/sim/levers/finance.spec.ts`. Its neighbours pin scale 0 to the end (`to: null`), scale 0 on the federal pool (an off span, its earlier arrivals kept) and a scale of 1.5 on the federal pool (its inflow scaled from the entry's day).

## What the engine does with added money

Under rounds (the dataset's `calibration.rounds`, [affordable-records.md](affordable-records.md)) a
policy's money reaches the engine by the pool it names or adds:

- **A scale on a round pool** (a State or federal source) scales its programme's odds from its day; a
  scale of 0 switches the source off, and the programme's rounds stop when no pool pays them. **A
  scale on a balance pool** (a City source) scales its arrivals. The entry `state` names every State
  round pool.
- **An added pool of kind `state`** adds money to a State programme, `addedState`'s or, for a renewal
  (`u-renew-<pool>-<n>`), the programme of the pool it renews. It holds no balance and no round of its
  own; its programme's odds rise in proportion to its dollars.
- **An added pool of kind `federal`** raises the bond and credit programme's odds in proportion to its
  dollars and pays no project itself.
- **An added pool of any other kind** is a balance pool the City commits from. A grant on it joins the
  City tier; a `bank` pool lends at the commitment ([finance-engine.md](finance-engine.md), The City's
  commitment).
- **A programme of reach `market`** is dropped on reconcile and left out of the input: public money
  funds affordable homes only. A fund policy left with no programme in any span is dropped with its pool
  ([sim-funding.md](sim-funding.md), Notices on load).
- **Money keeps.** A balance pool keeps what it has; past its last arrival with nothing left it has
  nothing. A round pool past its last arrival holds no round once its twelve months run out.

**The twelve-month money rule.** A pool's money at a round is its inflows dated in the twelve months
ending on the round's day, a baseline pool's and an added pool's alike; a pool pays a round only with
money above 0 then. So a source that ends holds its last round within twelve months of its last
arrival, and a renewal dated a year after it carries the rounds on with no gap. An inference from the
data's own dates, tier 2 ([world-funding.md](world-funding.md), The money frame).

**Odds scale with money** (tier 2, an inference, a stated limit). A round's odds are the programme's,
times the setting's multiple, times the programme's money at the round, never above 1: the scale on
the paying pool plus each added State pool's money over the pool's recorded yearly inflow. A source the
size of the recorded yearly inflow doubles the odds. An added federal pool multiplies the bond odds by
1 plus its money over the bond pool's recorded yearly inflow. Added money moves nothing for a pool with
no recorded inflow. No count: neither rule is in play under current law; each is a rule of a policy a
reader adds.

- **Dates.** The baseline's inflows arrive on the dated arrivals of `funding-dates.json`, with an
  opening on the dataset date where a source has one ([funding-dates.md](funding-dates.md));
  `baselineScale` scales those arrivals as they fall.
- **The bonus on an affordable building.** An affordable start's building comes from the lot's options
  under the month's view, the bonus envelope's where the density bonus opens the lot (`affordableBuilding`,
  `affordableUpTo`; [bonus.md](bonus.md)). Its income tiers are its programmes' in force in its award
  month ([finance-score.md](finance-score.md)).

## The twin and `bare()`

`bare()` in `apply.ts` strips only `newProjects` and `inFlightScale`; `market` and `finance` pass through `applyPolicies` and `bare()` unchanged, and a test asserts both survive `baseZoning` and `planOf` by identity with timers set. In `twinInput` the `'preFzp'` twin is `bare(applyPolicies([baseZoning], base))`, carrying `base.finance`; the `'fzp'` twin is `planOf(base, ctx, DEFAULT_LEVERS, r)`, whose empty `finance` returns `base.finance` by identity (step 2). So both twins run the unscaled baseline on the sourced terms with no `off` span, under the same market, and the memo key stays (base, ctx, compare): the twin depends on the levers only through `compare`. Typed terms reach the plan only.

`compileLevers` keeps `compare: isDefaultPolicy(p) ? 'preFzp' : 'fzp'`; `funding` is part of the policy, so any scale entry, added pool or programme, or typed term makes it non-default and compares it with FZP as written on the baseline funding (a typed term alone changes the plan: `lossOnExit` applies to the baseline's grants too).

## The worker

A policy document reaches the engine through `openTimeline` and `setPolicy` ([ensemble-runner.md](ensemble-runner.md)); a schema-2 or malformed `finance` is a `bad-request` with `levers <path>: <message>`. Both messages carry the document's round setting as `rounds` (absent for the dataset's default); a `rounds` that is not a string is refused. The runner puts it in the input after the world setting: `buildFinance(base, f, asOf, roundSetting)` sets the input's `finance.roundSetting`, and refuses an id the rounds model does not list (`no round setting <id> in this data`, rooted at `rounds`). A changed setting is a changed input; an equal one changes nothing. The scripts' engine runner runs the dataset's default. The baseline check runs where the baseline is known, at the compile. On a `LeverFormatError` (the only error it catches; any other is `'timeline'`) the host posts `{ type: 'error', rev, code: 'bad-request', message: 'levers ' + message }` and keeps the previous revision in force.

## The bench levers

`benchFundingLevers(asOf)` in `world/fixtures/bench-finance.ts` is `benchFunding(asOf)` with every pool and programme id prefixed `u-` (and programme `pool` references following), no baseline scale and no terms.

## Tests

`finance.spec.ts` (parser tables, `buildFinance` steps, spans, leap days), `apply.spec.ts` (identity of `finance` and `market` through `baseZoning` and `planOf`, twins), `types.spec.ts` and the host's specs (`world/host.spec.ts`, the guard). `maxFunding()` and `fundingOnly()` are in `src/lib/sim/levers/fixtures/finance.ts`; `maxFunding()` sits at every limit and `sim-doc.spec.ts` asserts it serialises under 32,768 bytes.
