# The density bonus and re-filed projects

How a start builds over its story limit under the State Density Bonus, how a recorded project filed
again is tied to its earlier filing, and the card's lines for both. Specs:
`docs/superpowers/specs/2026-11-27-bonus-fit-design.html` (B1),
`2026-11-27-bonus-engine-design.html` (B2) and `2026-11-27-refile-links-design.html` (R1). The
option set and the choice the bonus extends are [building-choice.md](building-choice.md); the
funded sizes it changes are [finance-levers.md](finance-levers.md).

## The model (`calibration.bonus`)

`BonusModel` (`src/lib/sim/choice/types.ts`), written by `fitBonus`
(`pipeline/lib/fzp-cal/bonus.ts`) from `pipeline/enrichment/bonus-law.json` (schema
`bonus-law-schema.ts`). Absent means no start uses a bonus.

```ts
interface BonusModel {
  room: Record<'market' | 'affordable', Record<PrototypeId, number>>;
  storyRoom: Record<PrototypeId, number>;
  takeUp: Record<'market' | 'affordable', { upTo: number[]; share: number[] }>;
  localProgramStacks: boolean;
  nearTransit: { addedStories: number; lots: string } | null;
  provenance: Record<
    'room' | 'storyRoom' | 'takeUp' | 'localProgramStacks' | 'nearTransit',
    Provenance
  >;
}
```

### The room

The share a bonus adds to the most homes an in-limit building holds, by the prototype that
building prices as (`roomPrototype`: E for Type V under 25 homes, A other Type V, B Type III, C
Type I up to the C anchor's stories, D above).

| Prototype | Base (stories, homes) | Bonus (stories, homes) | Market room | Affordable room |
| --------- | --------------------- | ---------------------- | ----------- | --------------- |
| A         | 5, 45                 | 7, 60                  | 0.333333    | 0.8             |
| B         | 8, 130                | 11, 172                | 0.323077    | 0.8             |
| C         | 13, 227               | 18, 301                | 0.325991    | 0.8             |
| D         | 24, 341               | 32, 452                | 0.325513    | 0.8             |
| E         | 4, 13                 | 6, 20                  | 0.538462    | 0.8             |

- Market: the Controller's bonus homes over base homes, less 1 (2026 feasibility review, page 11,
  base and State Density Bonus prototypes).
- Affordable: the larger of the market room and 0.8, the share for an all-affordable project in
  Government Code §65915(b)(1)(G), (f)(3)(D)(i), as amended by AB 87 (effective 2026-01-01).
- Tier 1 with the statute read; with no statute the affordable room is the market room, tier 4.
- Near transit, modelled: an all-affordable bonus on a lot within 805 metres of a major transit stop
  has no density cap (§65915(f)(3)(D)(ii)) and up to three more stories (§65915(d)(2)(D)).

### The near-transit rule (`nearTransit`)

`nearTransitOf` (`pipeline/lib/fzp-cal/bonus.ts`) writes `{ addedStories, lots }` when
`bonus-law.json`'s statute block holds the rule (its `nearTransitRules`, `nearTransitStories`,
`majorTransitStop` and `majorStopBusIntervalMinutes`, all four or none), else null. `addedStories`
is 3, the statute's own number (§65915(d)(2)(D)); the `nearTransit` provenance is tier 2, since its
lots are an inference from the statute's definition on the transit network. `lots` is a base64 bit
set over the rows of `parcels.bin`: a lot is in it when it lies within `NEAR_TRANSIT_METRES` (805,
half a mile) of a major transit stop (`nearTransitBits`). A major transit stop (`majorStopPoints`,
Public Resources Code §21064.3 by way of §65915(o)(5) and §21155(b)) is a stop on a pattern of any
mode but bus, or a bus stop where two or more routes each run at least 60 ÷ 20 = 3 peak trips an
hour. Ferry terminals and planned stops are out of scope. On `2026-12-04-fd00b53d` the set holds
97.45% of the dataset's lots (151,067 of 155,020) and 98.10% of the lots open to the bonus (57,587
of 58,700: the bonus gate open and an envelope, in current law's first month): the cohort, more than
the place, sets the rule's reach.

The engine reads the set with `nearTransitOn` (`src/lib/sim/world/pipeline.ts`). It applies only to
an affordable-cohort bonus: a funded affordable start (`sizeIn`, `funding/clocks.ts`) and an
affordable recorded project in flight (`bonusCapsOf`). Given `addedStories`, `bonusEnvelope`
(`src/lib/sim/choice/bonus.ts`) takes as its stories the larger of the story room's and the limit
plus 3, and as its cap the larger of the ordinary cap and the most homes any option above the limit
within those stories holds: no density cap, and never fewer homes than the ordinary bonus. Both stay
within the lot's physical maximum. A near-transit pick is taken only for more homes (`pickBonus`):
its candidates hold more than the in-limit option the same size draw picks, so with none the start
keeps that in-limit size.

### The take-up

The share of starts that take the bonus, by band of the most homes an in-limit building holds (the
base), per cohort. `bonusRecords` reads the choice records first recorded in the ten record years to
the dataset date's year (not before 2015); a record counts when its lot has an in-limit option that
gains a home after the cap and an option above the limit that gains a home. A counted record is over
when its proposed stories exceed its base stories at filing. The share is the records over out of
the records in each band.

- Starting band edges 9, 49, any (`BONUS_SIZE_EDGES`, tier 4, invented); a band under `sizeMinN`
  records (30 live) joins the band below, the first the one above (`mergeBands`).
- The affordable cohort takes the market's bands when it has fewer than `sizeMinN` counted records.
- Live provenance tier 0 (SF permits and planning projects); with no counted market record, one
  band at share 0, tier 4. A live build whose market take-up has no band above 0 fails
  (`bonusProblems`).
- fixture-0's model has the law's room and `takeUp` `[0]` in one band for both cohorts
  (`fixtureBonus`): no bonus fires on the fixture.
- Live bands (`2026-12-04-fd00b53d`): up to 9 homes 0.148699 (40 of 269 records over), 10 to 49
  0.411765 (35 of 85), 50 and more 0.410959 (30 of 73). The affordable cohort has too few counted
  records and takes the market's bands.
- Known limit (ruling closing-31): a multi-building project's permit can set a record against the
  whole project's primary parcel. On `2026-11-28-8c36a64c`: 11 in-year site-part records, 2 over;
  take-up 0.150376/0.416667/0.410959 against left out 0.151163/0.416667/0.422535; largest
  over-limit share change +0.0125. No record-check line changes outcome. A later build that moves a
  band or an over-limit target by more than one standard error is a question.

### `localProgramStacks`

Whether a Local Program project may also use the State Density Bonus. `false`, tier 1: San
Francisco Planning Code §206.10(b)(5) (Housing Choice-San Francisco Program, Ord. 245-25 as amended
by Ord. 136-26) requires an HC-SF project not to receive any other density or development bonus
(`finding: 'bars'`). With no ordinance read it is `false`, tier 3, from the research note.

Report section `## 19. Building over the limit`: the room, the Local Program finding, the
near-transit rule (its statute, its definition of a major transit stop and its lots), the take-up,
the counted records by band and cohort, the share over by five-year band of first record year, and
the Local Program lots where the bonus would allow more homes than the envelope.

## A bonus project in the world (B2)

`src/lib/sim/choice/bonus.ts`; the start is `startProject` in `src/lib/sim/world/world.ts`.

- **The gate**: `bonusOpenOn` (`src/lib/sim/world/pipeline.ts`) closes the bonus only on a lot the
  dataset marks Local Program (`Statics.localProgram`) whose limit the plan owns, while
  `localProgramStacks` is false. A frame with no compile behind it closes it there too.
- **The envelope**: `bonusEnvelope` takes `base`, the most homes an in-limit option holds after the
  lot's cap; `cap = round(base × (1 + room))` with the room of the prototype the base's option
  prices as at the frame's cost step; `stories = round(limit × (1 + storyRoom))` of the same
  prototype, never above the lot's physical maximum. Near transit, the rule above widens both. Null
  when no in-limit option gains a home over the existing ones, or no option above the limit holds
  more than them.
- **The draw**: an ordinary start draws its size (`P.SIZE`) among the in-limit options as before.
  Then, with a model and the gate open, it draws `P.BONUS` (index 0 of the same stream) and
  `takesBonus` compares it with its base's band share. A start that takes it chooses among the
  options above the limit, homes capped at the envelope's cap, by its choice rule (an ordinary
  start's is the market rule: residual land value over `choiceSpread`), with the same size draw
  (`bonusRow`, `pickBonus`).
- **The row**: a bonus row keeps the envelope's cap and stories as its resize ceilings (`optCap`,
  `env`), the base (`bonusBase`), the in-limit option the same draw picked (`withinUnits`,
  `withinStories`) and the lot's limit (`limitStories`); every other row holds 0 there. `bonusOf`
  (`columns.ts`) reads them into the schedule's `bonus`.
- **Funded sizes**: `sizeIn` (`src/lib/sim/world/funding/clocks.ts`) draws the bonus with the
  attempt's `P.BONUS` draw for the start's cohort, with that cohort's room. `largestFundedSize`, the
  bound eligibility tests against, ignores the gate and uses the larger of the C and D rooms for
  both, since a cost step moves the base between C and D; eligibility (`canFund`) reads draw 0,
  which takes the bonus wherever a band's share is above 0. A funded start above the limit
  recomputes its envelope at the start.
- **Recorded projects in flight**: `bonusCapsOf` raises a recorded row's resize ceilings to the
  envelope's cap and stories when it is on one lot, short of construction at the dataset date,
  within its lot's capacity and limit, the gate is open, the envelope opens, and its `P.BONUS` draw
  on its job's stream takes it. Its cohort is affordable when its recorded affordable homes are at
  least 95% of its homes. Its size is not changed; only how far it may resize.

## Re-filed projects (R1)

The records hold each filing's current count only, so a project withdrawn and filed again is two
histories. A reviewed list ties such pairs into one project whose size changed
(`pipeline/project-records/refile.ts`, run inside `deriveProjects`).

### Candidates

`refileCandidates`, on the linked projects that write a history (`writesHistory` in `derive.ts`:
not a pipeline row alone, in the population, with an entered stage) and have a primary Planning
record. Two projects are a candidate when:

- their primary records differ, they share no anchor record, and their parcel lists share an id;
- each proposes a home: a Planning record or permit of it states more proposed units than the
  existing units the same record states, a blank existing count being 0;
- each was first recorded on or after 2015-01-01 (`firstRecordedDay`: the earliest day any of its
  Planning records, child records or permits carries, in any field);
- the later was first recorded strictly after the earlier;
- the earlier never entered construction and is not complete.

`inputHash` is the SHA-256 of both primary records' address, open day, status, proposed units and
description, the earlier first. Candidates sort by earlier id, then later id.

### Labels and the reviews file

`pipeline/enrichment/refiles.json` (schema `refiles-schema.ts`): one review per pair, `{ earlier,
later, label, confidence: 'high' | 'low', reason, inputHash }`.

- `refile`: the later record proposes housing on the site in place of the earlier proposal. One
  history under the later's id: the earlier's stage days before the later's first recorded day,
  then the later's; units at first filing the earlier's; everything else the later's; rule
  `pr.history.refiled`. Chains apply in order of first recorded day. The earlier leaves flight.
- `addition`: the later record adds homes to the building the earlier one proposes or built, by a
  filing of its own. Both projects stay; the later carries `pr.units.addition`, has no `resized`
  entry and gives the resize fit no first pair. In flight beside its in-flight earlier and with more
  units than it, the later's existing homes are at least the earlier's units, so the two count the
  building's homes once. Counted as `refiles.additions`.
- `unrelated`: two projects. Nothing changes.

`refiles.json` holds 71 reviews labelled `addition`. On `2026-12-04-fd00b53d`, 6 of them act
(`refiles.additions`), 11 homes: 81 Ervine +2, three on Twin Peaks +1 each, 65 Fresno +5 and 97
Leland +1 (the 97 Leland pair in flight at 8 homes, not 15).

A review applies only while its `inputHash` is the candidate's; otherwise the candidate is
unreviewed, treated as unrelated and listed in the build report. A review whose pair is not a
candidate applies to nothing. The schema refuses equal ids, an unknown label, an empty reason, a
hash that is not 64 hex digits, two `refile` reviews sharing an earlier or a later, and two
`addition` reviews sharing a later. Reviews are
added by hand or a labelling run, never by the build.

`npm run pipeline -- refiles` prints the candidates with no current review from the build report of
the tree's dataset version, each with both records and the hash to record; it changes nothing and
exits 2 with no report.

The build's counts on dataset `2026-12-04-fd00b53d`:

- `refiles.candidates`: 86
- `refiles.tied`: 49
- `refiles.additions`: 6 (of the 71 reviews labelled `addition`)
- `refiles.unrelated`: 27
- `refiles.unreviewed`: 4 (3230 24th St, 2513 Irving St twice, 1528 Newcomb Ave; see the known
  limit below)
- `refiles.lowConfidence`: 10

Low-confidence reviews (listed in the build report as `refiles: low confidence …`):

- refile PRJ:2016-000556PRJ → PRJ:2018-001982PRJ (284 Roosevelt Way)
- refile PRJ:2017-004921PRJ → PRJ:2024-000223PRJ (650 Harrison St)
- refile PRJ:2020-001600PRJ → PRJ:2020-002325PRJ (no address, 94131)
- refile PRJ:2021-012570PRJ → PRJ:2022-011376PRJ (424 Texas St)
- refile PRJ:2022-000613PRJ → PRJ:2025-011975PRJ (249 Pennsylvania Ave)
- unrelated PRJ:2016-011099PRJ → PRJ:2024-008190PRJ (1010 and 1000 Broadway)
- unrelated PRJ:2016-011104PRJ → PRJ:2024-008190PRJ (1623 Taylor St and 1000 Broadway)
- unrelated PRJ:2017-016050PRJ → PRJ:2024-002394PRJ (49 Hopkins Ave)
- unrelated PRJ:2018-014766PRJ → PRJ:2025-004954PRJ (1045 and 1027 Clayton St)
- unrelated PRJ:2025-011323PRJ → PRJ:2025-011852PRJ (no address, 94105; 329 Bryant St)

**Known limit: pairs with no current review** (ruling closing-35). A candidate no current review
covers is treated as unrelated: both records stand as the records give them. On
`2026-12-04-fd00b53d` four pairs are unreviewed (`npm run pipeline -- refiles`):

| Pair             | Earlier                                    | Later                                       | In flight     |
| ---------------- | ------------------------------------------ | ------------------------------------------- | ------------- |
| 3230 24th St     | PRJ:2016-014062PRJ, 2016, closed, 21 homes | PRJ:2026-005716PRJ, 2026, under review, 20  | the later     |
| 2513 Irving St   | PRJ:2021-007458PRJ, 2021, cancelled, 8     | PRJ:2026-007180PRJ, 2026, accepted, 9       | the later     |
| 2513 Irving St   | PRJ:2021-010891PRJ, 2021, withdrawn, 8     | PRJ:2026-007180PRJ                          | the later     |
| 1528 Newcomb Ave | PRJ:2026-007978PRJ, 2026, submitted, 1     | PRJ:2026-010312PRJ, 2026, intake pending, 6 | both: 1 and 6 |

The reviews `refiles.json` holds for the first three no longer apply: their records changed, so the
hashes differ. A review could take at most 1 home off the homes in flight, at 1528 Newcomb Ave (the
earlier filing, if the later replaces it); the other earlier filings are not in flight. A review
changes the dataset, so the pairs are labelled in the next build that changes the dataset. A
follow-up package takes up their reviews.

### Earlier sizes in flight

**The second site test** (`markSiteParts`, `derive.ts`; rulings conductor-13 and refile-links-15).
A project with a new-construction permit of its own and fewer homes at permit filing than its
present filing proposed, on one of whose parcels another project holds a new-construction permit
filed on or after its first recorded day, carries `pr.units.site-part`: its permit count is one
building's, so it gets no `resized` entry. Another project is any other, in flight or not, whatever
its permit's status; one in the same refile chain is the same project.

**Known limit: weak fires.** The test can fire where the other project may not be a second building
of the site (1275 Fell and 2608 Post are such cases); each such fire loses a `resized` entry it may
deserve. On `2026-12-04-fd00b53d` the test fires 209 times of 4,295. The rule is not narrowed now; if refile-links has another round, the
condition to add is that the other project's permit proposes at least one home.

`recordedSizes` gives a project in flight its `sizes` (`RecordedSize`,
`src/lib/timelapse/projects.ts`), oldest first: one `refiled` entry per filing it replaced (that
filing's units and stories, `until` the next filing's first recorded day, its record), and one
`resized` entry when its present filing's units at filing differ from its units at permit filing
(stories null, `until` the permit's filing day). A multi-phase project and a history with
`pr.units.split-filed` or `pr.units.filed-zero` get no `resized` entry. A filing with no count
above 0 gives none; with none the key is absent.

## The card's lines

`sizeChangeLines` (`src/lib/fzp/card.ts`), on every day the card shows:

- `Upsized with the density bonus: <homes>, <stories> to <homes>, <stories>`: a bonus start, from
  the in-limit option the same draw picked (`card.bonus.within`) to its size at the start.
- `Re-filed: 62 → 89 homes, Aug 2026`: a `refiled` entry, linked to its record.
- `Resized: 24 → 30 homes, Mar 2025, recorded`: a `resized` entry, linked to its record.

**Known limit: the in-limit size at the start's cost step.** A funded project that waited across
cost steps compares its bonus size with the in-limit size at the step it starts in, so its
"Upsized with the density bonus" line can stand on a building a few homes smaller than that later
in-limit size. It follows from two rules that both stand: the pick's floor holds at the size draw
(closing-33; `pickBonus`, `src/lib/sim/choice/bonus.ts`), and a waiting application keeps its
building and cost step (closing-38), while the world recomputes the in-limit option at the start
(`src/lib/sim/world/world.ts:379-405`). On `2026-12-04-fd00b53d`, current law to November 2066, one
of 340 bonus starts stands below its in-limit size: lot 148123, a sponsor's own project started
December 2050, 202 homes against 211, at the cost step it filed at. In months 1 to 120 none of 35
does.

The card copies `sizes` from a recorded project in flight; a phase shows none (the sizes are its
master's). A simulated resize after the start is a `revisionLines` line ending "simulated".

## The record check's over-limit lines

`scripts/record-check.ts`, per limit bucket (≤ 4, ≤ 6, ≤ 8, ≤ 12, above 12 stories):

- judged against `record-targets.json`'s `overLimit` (`overLimitTargets`, over the records that
  count toward the take-up): `over limit ≤ n: share of starts` (simulated starts with a limit of 1 or
  more and bonus room built over their limit) and `over limit ≤ n: median stories ÷ limit` among
  those;
- reported beside the height ÷ limit checks: `records over their limit` per bucket, and the mean and
  near-limit share over the records within their limit (`inLimitHeightRatio`).
