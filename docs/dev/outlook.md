# Outlooks

How cost per home splits into parts, the named outlooks a dataset ships, the world setting a
document carries, how the engine applies it, and the Outlook row on the simulation. Specs:
`docs/superpowers/specs/2026-11-27-cost-parts-design.html` (K1, K2),
`2026-11-27-outlook-engine-design.html` (K3) and `2026-11-27-outlook-ui-design.html` (U1). The
prices the parts scale are [finance-model.md](finance-model.md) and
[building-choice.md](building-choice.md); the residual an outlook may hold is
[market.md](market.md).

The outlook is the world, not the policy: it is carried by the document's `world` key, never by the
levers.

## Cost parts (K1)

`pipeline/enrichment/cost-parts.json` (schema `pipeline/enrichment/cost-parts-schema.ts`) holds the
Controller's 2026 feasibility review, page 11, base programme, per home: hard costs, impact fees,
other soft costs and the printed total for prototypes A to E, and the split of hard cost into
materials and labour. `fitCostParts` (`pipeline/lib/fzp-cal/cost-parts.ts`) writes
`calibration.choice.parts` (`CostParts`, `src/lib/sim/choice/types.ts`): four parts in this order,
and each prototype's shares in that order, summing to 1.

| Part         | Share of cost per home                               | Tier | Source                                                                      |
| ------------ | ---------------------------------------------------- | ---- | --------------------------------------------------------------------------- |
| `materials`  | hard costs over the sum of the three rows, times 0.6 | 2    | the review; the Controller's cost-index blend (FZP impact report, slide 30) |
| `labour`     | hard costs over the sum of the three rows, times 0.4 | 2    | the same; cross-check BLS Bulletin 1892 (1971 data, 61/39)                  |
| `city-fees`  | impact fees over the sum of the three rows           | 1    | the review                                                                  |
| `soft-costs` | other soft costs over the sum of the three rows      | 1    | the review                                                                  |

| Prototype | materials | labour | city-fees | soft-costs |
| --------- | --------- | ------ | --------- | ---------- |
| A         | 49.3%     | 32.9%  | 2.6%      | 15.2%      |
| B         | 49.9%     | 33.3%  | 2.5%      | 14.3%      |
| C         | 50.1%     | 33.4%  | 2.2%      | 14.3%      |
| D         | 50.4%     | 33.6%  | 2.0%      | 14.0%      |
| E         | 47.2%     | 31.5%  | 3.0%      | 18.4%      |

- `soft-costs` holds design and consultants, financing during construction, insurance and the
  developer's fee. `NOT_SPLIT` lists the candidates no San Francisco source sizes (financing,
  contractor overhead and profit, insurance); none becomes a part. A further part needs an official
  San Francisco figure (tier 0 or 1) for every prototype of the table.
- No source splits hard cost by building type; every prototype takes 60/40.
- **Prototype E**: its three rows sum to 959,700; the printed total is 929,700. The schema requires
  E's rows to exceed the printed total by exactly 30,000 and its note to say so. `PROTOTYPES`
  (`src/lib/sim/finance/prototypes.ts`) prices E at 959,700 a home with shortfall 353,000, so its
  anchor value is 606,700; its provenance names the printed total, and `prototypeEProblems` fails
  the build when it does not.
- An absent file, and a calibration without `parts`, read as `NEUTRAL_COST_PARTS`: one part,
  `soft-costs`, share 1. A live build with the neutral reading fails (`costPartsProblems`).
- Report section `## 17. Cost parts`: the shares, each part with its tier, E's printed total, and
  what has no source.

## Outlooks (K2)

`pipeline/enrichment/outlooks.json` (schema `outlooks-schema.ts`) names each outlook's sources and
paths; `buildOutlooks` (`pipeline/lib/fzp-cal/outlooks.ts`) turns it into `calibration.outlooks`
(`OutlookSet`: `default` and `outlooks`, in the order below). An `Outlook` is an id, a label, one
line and its `changes`: each `{ what, from, to, size, date }`, `what` a part id, `value` (home
value) or `residual` (today's start-odds residual), `to` the multiple in force from `from` (a model
month's first day), `size` and `date` provenances.

| Id                | Label                   | Changes                                                                                                                                                                                                 | Sources                                                                                               |
| ----------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `today-holds`     | Today's costs hold      | one `residual` change to 1 on month 1's first day: today's residual held for the whole window                                                                                                           | owner's assumption, tier 4                                                                            |
| `controller-low`  | Controller, low growth  | `value` at 1.8% a year, written as one change every 48 model months from month 25, each at the path's value 24 months after its own day                                                                 | Controller, FZP impact report, slides 15 and 16, tier 3; past 2045 the rate continued                 |
| `controller-high` | Controller, high growth | `value` on slide 15's high-growth line (read 2025 to 2043 from the PDF's vector path), on the same 48-month days; after 2043 the rate of its last five years continues; a multiple above 4 is held at 4 | Controller, slides 12, 15 and 16, tier 3                                                              |
| `tariffs-end`     | Tariffs end             | `value` as `controller-low`, and `materials` to 1 / 1.06 from the first model month starting on or after 2028-01-01                                                                                     | size: Cushman & Wakefield tariff report (6.0% on materials), tier 3; date: owner's assumption, tier 4 |

- `controller-high` is kept only when its chart grows more than 10% a year from 2025 to 2030
  (`chartGrowthTo2030`); otherwise the report says it was left out.
- No named outlook changes labour: no source gives a labour size.
- Default: `controller-low` live, `today-holds` on the fixture (fixture-0 ships all four).
  `buildOutlooks(undefined, …)` returns only `today-holds`, the default.
- An outlook with no residual change takes the fitted fade ([market.md](market.md)); from its first
  residual change on the stated multiples hold and the fade does not resume.
- Limits (K2, checked by `buildOutlooks` and `outlooksProblems`): a part's or the value's multiple
  0.25 to 4, a residual's 0 to 2; at most 24 changes on at most 12 days, ascending, no two of one
  `what` on one day; every `from` a model month's first day after the dataset date; part and value
  sizes tier 3 or better; no `custom` id; a line at most 120 characters. A live build also needs
  `controller-low` as the default and `tariffs-end` in the set.
- Report section `## 18. Outlooks`: each outlook and change with its tiers, the sources, and what
  has no source (a labour size, a tariff end date, a split by building type, financing as a line).

## The world setting

`WorldSetting` (`src/lib/timeline/world-setting.ts`) is the document's `world` key (`SimDoc4`,
`src/lib/timeline/sim-doc4.ts`):

```ts
type WorldSetting =
  | { kind: 'named'; outlook: string }
  | { kind: 'custom'; changes: { what: string; from: Day; to: number }[] };
```

- Absent means the dataset's default outlook, or no change on a dataset with no outlooks. A stored
  document with no `world` stays valid.
- `parseWorldSetting` rejects an unknown key and a change outside K2's limits; the strict document
  parse and the lenient load both call it.
- `reconcileWorldSetting` fits a setting to a dataset: a named id the dataset lacks becomes absent, a
  custom change whose `what` it lacks, or dated on or before the dataset date, is dropped, and a
  `from` snaps to its model month's first day; `dropped` names what went, for the page's notice.
- `worldWhats(cal)`: the parts, `value`, and `residual` when the dataset has a market model.

## Applying it (K3)

`src/lib/sim/world/input/outlook.ts`:

- `resolveOutlook(cal, asOf, world)` gives `ResolvedOutlook`: `days` (the dataset date, then each
  distinct change day), each part's multiple in force on each day, the value's, and the residual's
  (`null` before its first change: the fitted fade). The latest change of a `what` at or before a
  day is in force; before it a part and the value are at 1. A named id the set lacks, or a custom
  setting outside K2's limits, throws a `LeverFormatError` at `world`. Id `none` when nothing
  resolves.
- `applyOutlook(base, world)` returns `base` itself when no multiple differs from 1 on any day and
  the market steps are the base's own. Otherwise a new `SimInput` whose choice model has one price
  step per change day (`scaledPriceStep`: each anchor's cost times the share-weighted sum of its
  parts' multiples, its value times the value's multiple, whole dollars; carrying and
  `aboveTopCostRatio` the dataset's), and whose market steps are the residual path
  (`outlookMarketSteps`). Memoised by base input and the canonical JSON of the resolution, four
  entries.
- The plan, the comparison and the pre-plan twin all compile on the applied input.
- **The columns**: `Precompute.columns(step)` (`src/lib/sim/world/input/build.ts`) builds a cost
  step's per-lot choice columns when a frame first reads that step, never all at once; rates and
  parking read them through it, and parking prices at the frame's cost step. No compile slice grows
  with the number of an outlook's steps.
- **`costMultiple`**: `optionPrototype` (`src/lib/sim/choice/pricing.ts`) sets it on a prototype
  priced at a later step: the option's cost per home there over its cost at the dataset date's
  step; absent means 1. An affordable home priced as `p` costs its dataset-date cost times
  `p.costMultiple`; the bundle-price memo and the funding line's waiting groups key an affordable
  application by it. The funded-size cache is keyed by the choice context, so two outlooks never
  share an entry.
- **The worker's messages**: `openTimeline` and `setPolicy` (`src/lib/sim/timeline-protocol.ts`)
  carry the whole `world`; the client (`TimelineClient.open` / `setPolicy`) leaves the key out when
  its argument is absent, which means the default. The page reconciles before sending. The runner
  (`src/lib/sim/world/runner/runner.ts`) resolves each document's world (`WorldInForce`, keyed by
  the canonical resolution): one that resolves differently from the world in force recompiles both
  sides and is accepted from month 1 (a `refill` from 0); one that does not resolve is answered
  `bad-request` at its rev.
- Scripts run the dataset's default outlook: the engine runner (`scripts/lib/engine-runner.ts`),
  the record check and the effect audit build their input through `applyOutlook`; the reach check
  and `cap-measure` take `--outlook <id>`.

## The page

- **The row**: the timeline's first row, `Outlook` (`tl-outlook`, `Timeline.svelte`), shows the
  label of the outlook in play, with a mark on each change day (`outlookMarks`). Its view is
  `outlookViewOf` (`src/lib/timeline/outlook-view.ts`).
- **Its details**: selecting it opens the Inspector's Outlook branch (`OutlookDetails.svelte`, "The
  world · whole window"): the outlook's line, each change in words ("Materials 6% lower from Jan
  2028"), and per sourced change a Sources list with the size's and the date's provenance and tier
  (a tier 4 owner's assumption reads "Owner's assumption"). With no residual change it adds the fade
  sentence ("Today's slowdown halves about every n years", from `market.persistence`).
- **The choice**: a select of the named outlooks (the default marked "(default)") and Custom.
  Choosing the default stores an absent world; Custom copies the shown outlook's changes into a
  custom setting, edited as rows of what, month and percent ("custom, not sourced"). Each choice
  and edit is one undoable store step (`store.setWorld`).
- **Where it is offered**: `editable` is `outlookEditable(readonly, limits)`: true while every lever
  is open (`limits.whole`): the open game, `/` with no game, and a finished game. In a game's rounds
  it is false and `worldInPlay` runs the default outlook. On `/s/<id>` (read-only) it is false; the
  page opens on the outlook the policy was published with.
- About this model lists the parts' shares and the outlooks with their sources
  (`src/lib/about/outlooks.ts`).

## Current law under each outlook

On dataset <!-- closing-figure: dataset version on the final dataset -->:

| Outlook                    | Net homes at the window's end                                                   | Goal month                                                                           |
| -------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `controller-low` (default) | <!-- closing-figure: current law homes, controller-low on the final dataset --> | <!-- closing-figure: current law goal month, controller-low on the final dataset --> |
| `today-holds`              | <!-- closing-figure: current law homes, today-holds on the final dataset -->    | <!-- closing-figure: current law goal month, today-holds on the final dataset -->    |
