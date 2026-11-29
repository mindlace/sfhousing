# Finance engine

The engine's funded starts: a second possible start per lot and project kind, the line of applications
waiting for money, the pools that pay them, the ledger of that money and the card fields that say
what paid a project. This page covers `SimInput.finance`, `off`, the latents of an attempt, the
line and its order, the award rule, re-pricing and lapse, `sampleAdvance` and
`buildSimInput`'s table. The step engine runs on months: its line order, once-a-month serving, re-making and respelling are rules 9 to 19 in [world-funding.md](world-funding.md), which holds them. This page states the rules the world follows: the award rule, the key's parts, lapse conditions, event amounts and the ledger identities. Design:
`docs/superpowers/specs/2026-11-09-finance-engine-design.md`. The prices come from the finance model
([finance-model.md](finance-model.md)); the baseline pools and programmes from the dataset
([finance-data.md](finance-data.md)); the market shift from [market.md](market.md).

Code:

| File                                      | Holds                                                                                                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/sim/world/rules/funding.ts`      | `inflowArrivals`, `PIPELINE_FUNDED`, `coverageLevel`, `cappedShift`, `below`, pool state, `FinanceIndex`, `poolRuleOf`, `streamPoolsOf`, `requiredAbsentShare`, `passesAward`, `chooseStream`, `everAwardable`, `awardSet`, `lineKey` |
| `src/lib/sim/world/funding/roster.ts`     | `admit`, `overSize`, `federalLimits`, `largestArrival`, `homesWaiting`: who joins the line                                                                                                                                            |
| `src/lib/sim/finance/instruments.ts`      | `fundBundle`, `isCityTier`, `CITY_GAP_CEILING`                                                                                                                                                                                        |
| `src/lib/sim/world/rules/stages.ts`       | `pathwayFrom` and the stage rules a funded start shares with an ordinary one                                                                                                                                                          |
| `src/lib/sim/world/input/build.ts`        | `buildSimInput`, `Precompute.logit`, `parcelRankOf`                                                                                                                                                                                   |
| `src/lib/sim/world/input/market.ts`       | `marketLevel`, `residualPath`                                                                                                                                                                                                         |
| `src/lib/sim/world/score/project-card.ts` | `projectCard` copies `kind` and `funding`                                                                                                                                                                                             |
| `src/lib/timelapse/model.ts`              | `sampleAdvance`                                                                                                                                                                                                                       |
| `src/lib/sim/world/funding/`              | the funding system: the line, serving, re-making, the ledger events                                                                                                                                                                   |

## The latents of an attempt

A lot's attempt k has its ordinary start and one **funded latent start** for each project
kind (`market`, `affordable`) that some programme reaches. All draws are on the attempt's stream
`streamOf(sh, entity, k)` (`rng.ts`):

| Draw                | Purpose               | Number | Used by                                        |
| ------------------- | --------------------- | ------ | ---------------------------------------------- |
| `uO` (month)        | `INIT`                | 1      | the ordinary start and the market funded start |
| `vO` (day in month) | `INIT_DAY`            | 2      | the same                                       |
| `uA` (month)        | `INIT_AFFORDABLE`     | 7      | the affordable funded start                    |
| `vA` (day in month) | `INIT_DAY_AFFORDABLE` | 10     | the same                                       |
| `uS` (size level)   | `SIZE`                | 5      | every start; made first                        |
| `uB` (bonus)        | `BONUS`               | 13     | a start that may take the density bonus        |

(The numbers of `INIT`, `INIT_DAY` and `SIZE` are those in `rng.ts` `P`; the two affordable purposes
are the ones the paired-draw fix reserved, and no existing draw moved.) So a market funded start is
never later than the ordinary start: it is the same draw at a rate that is never above the ordinary
one.

**Segments.** A spell's months split into segments where the policy frame changes (`world/funding/clocks.ts`). A lot-month takes the view, the market step and the offer of the frame in force on its first day (`viewMonth` is that frame's model month, `frameMoney` its offers and bundles). A programme's or an `off` entry's day dates reach a clock only through the frames compiled from them. The clocks store nothing: each is recomputed from the spell over the frames the lot has lived through.

**Rates per segment.** `z` is the lot's log-odds in the segment's frame (`Precompute.logit`) and `m`
the frame's market step:

- Market kind: `z + m` (plus the frame's parking shift, `frame.parking`, in the world engine;
  `world-core.md`, The car hook), plus the bundle's shift when the bundle is not empty. The
  rate used is `min(ordinary rate, shifted rate)` (the min-rate rule, below).
- Affordable kind: `z + m − slope × (uncoveredPerHome('affordable') − uncoveredPerHome('market')) ÷
costPerHome('affordable')`, plus the bundle's shift when the bundle is not empty.
- The bundle's shift is `cappedShift` (`funding.ts`): `oddsShift` of the grant-equivalent
  capped at the uncovered cost, so coverage above 1 shifts as coverage 1. Every rate is finite: a
  fully funded bundle starts at the ordinary odds at full coverage, not at once (the funding award
  rule, R2 and its clamp). A segment where the view has no size, or the lot has no hazard, gives no
  start.

`piecewiseMonth` turns the draw and the rates into the latent lot-month `T`. Every latent starts on
`r + 1 + floor((T − 1 + v) × MONTH_DAYS)`: there is no first-day rule, so fully funded
applications spread over their month like any other.

A certain bundle starts at the ordinary odds at full coverage (`world/funding/clocks.ts`).

**No application in a month without a bundle.** The month's bundle is the programmes of its kind
that the frame in force on the month's first day offers (active, pool not off) and whose `minHomes`
the drawn size meets. A latent that falls in a month where that bundle is empty makes no application, so money
that is not on offer moves nothing. (Spec 4.3's letter is kept: the application uses its month's
first-day bundle and is not re-made on joining.)

**Memo of prices.** The bundle is priced with `fundBundle`, memoised per input by (kind, programme
set, prototype; the affordable price ignores the prototype). A funded latent's prototype is its
option's (`optionPrototype` on the price step of the cost step its size was drawn at), one object
per (PriceKey, price step), so the memo keys on both (`FinanceIndex.price`). The engine always passes items in
`finance.programmes` order, so a set fixes the order and the memo key may be the set.

## What `off` does

`finance.off` is a list of `{ pool, from, to }` spans (`to` inclusive, null for no end; overlapping
spans of one pool mean their union).

- A programme is **offered** on day d when it is active (`from ≤ d` and `to` null or `d ≤ to`) and
  its pool is not off on d. Only offered programmes enter a bundle. Switching a pool off never
  splits or renames a programme.
- A programme's or an off span's dates change the frames compiled from them; the clocks read the frame in force on a lot-month's first day.
- An arrival on a day its pool is off is not received: no `in` event, `received` unchanged.
- A pool's commitments run on while it is off: what is committed stays committed and is spent,
  repaid, released or lost as scheduled, and what is left stays unspent. Nothing new is committed
  from it, because it is in no bundle.

## The line key

The line holds the applications waiting for money, across all lots and both kinds. Applications
compare, in this order (`lineKey` in `world/rules/funding.ts`):

1. The month applied: a month's applications join after every waiting row ([world-funding.md](world-funding.md), rule 9); `applied` orders nothing.
2. `keyDay`, the first day of the month the lot's own draw for that kind gives at the lot's
   unshifted hazard (no bundle shift, not certain; for the market kind, the ordinary start's
   month). A month never reached, and any day after 2^28 (`NEVER_KEY_DAY`), compare equal, after
   every other day. The first day of the month and not the month count is used because lots at
   risk from different days count months from different `r`. For the market kind this serves
   applicants in the order they would have started without money. For the affordable kind it is
   the lot's site odds on its own draw: a funded project's site is drawn the way a private
   project's is, on a separate draw.
3. The parcel id, through `parcelRankOf(ids)` (each row's position in the JavaScript string order,
   memoised by the id array). Never a row index, so permuting rows changes nothing.
4. The kind, `market` before `affordable`, for a lot with two applications on equal keys.

`lineKey(keyDay, rank, kind)` packs the key's parts, 2 to 4, into one number below 2^53 (`keyDay` capped at 2^28
times 2^20, plus rank × 2 plus the kind bit; the rank must be below 2^19).

## The award rule

Terms. The **coverage level** is `coverageLevel(c)` = `isCertain(c) ? 1 : c`: coverage counted up to
1, with `isCertain`'s tolerance (`CERTAIN_TOLERANCE`, 1e-9). `below(x, y)` is `x < y − 1e-9`; every
comparison of two levels uses it. A **bundle** B is an application's programmes; **certain** is
level 1. An **ask** of a set S on a pool is the sum, over S's items on that pool, of
`projectDollars` of the item's `granted`, `lent` and `reserve` at the application's start size. A
pool is **short for S** when `available < ask`. A pool S asks nothing of is never short. Every pool
pays only from what it has received, the federal pool included.

**Pricing a set** (`fundBundle`, `src/lib/sim/finance/instruments.ts`). Loans and guarantees count
at full value. Federal grants, then state grants, each after their own tier's loans, fit in what
remains of the uncovered cost or are scaled by one fraction to cover exactly it; then `bank` grants
the same, after the bank and City loans. The **City tier** is every grant programme on a pool of
kind `goBond`, `cop`, `generalRevenue` or `dedicatedTax` (`isCityTier`; a `bank` pool is outside
it). Its grants **share-fill** the gap left: one factor, up or down, makes them pay exactly that gap,
less `requiredAbsentShare` of the uncovered cost, and never more than `CITY_GAP_CEILING` a home
(490,000, the top of MOHCD's tier estimates of $405,000 to $490,000, tier 1). So the City never
stands in for a required grant the set lacks.

**Pool rules** (`poolRuleOf`, `world/rules/funding.ts`). A pool is baseline when its id does not
start `u-` (every added pool and programme id does). Only the baseline `federal` pool is
**required** (`POOL_REQUIRED`): its baseline grants of a reach are that reach's **required grants**
(`requiredGrantsOf`), and `requiredAbsentShare` is the share those absent from a set would pay,
held to 1. A baseline `bank` pool **waits on a grant** (`POOL_WAITS_ON_GRANT`). Every City-tier
pool, every state stream's pool and every added pool, whatever its kind, is **dropped** when short
(`POOL_DROPS`).

**The City tier is one pot** (`potOf`, `splitPot`, `rules/funding.ts`; ruling closing-38). It covers
its grants' gap when its pools together hold it, each pool able to pay what it holds beyond its
other asks. The gap is split by the pools' weights; a pool that holds less than its part pays all it
has, and the pools that hold more pay the rest in proportion to their weights, the step repeated
until the gap is paid. No City pool is left out for holding less than its part; the City tier's
pools are short together, when the pot is. The bundle's price does not change; the split among the
pools is settled at the award from the balances then. MOHCD's Allocations Tool shows projects paid
from differing mixes of its funds.

**The state award** (`chooseStream`, `funding.ts`). Each state stream is a pool of its own with one
grant programme ([finance-data.md](finance-data.md)). An affordable application takes at most one
state award, and it is whole: the first state award programme, by pool index then programme index
(the dataset's streams in listed order, then a policy's added state grants), whose pool can pay it
for all the application's homes. The other state programmes leave the set. When no state pool can
pay, the set has no state award and the City tier's gap is larger by it (P1); the application does
not wait for state money. No home requires a state award. A market application takes none.

`awardSet` (`funding.ts`) for an application with bundle B:

1. S₀ = B with the state award `chooseStream` gives (one stream's programme or none).
2. Price the current set and find the short pools. If none, stop. If a short pool is required, or
   is a bank pool holding a grant of the set, the application **waits** with that round's set.
   Otherwise remove **every programme of every short pool at once**, then repeat. If the set becomes
   empty, it waits.
3. The application is **awarded with S** when S is not empty and passes for its kind
   (`passesAward`): an **affordable** set only at full coverage (`isCertain`), so an affordable
   application is awarded only when the set it keeps covers its whole uncovered cost and otherwise
   waits; a **market** set at a level above 0 (the fallback award: rule 16 as amended on
   2026-11-25, [spec](../superpowers/specs/2026-11-25-funding-award-rule-design.html)). S may be
   below B: the application is read as formed at award time from the pools that can pay. Otherwise
   it waits, and nothing is taken from any pool.

Why each part:

- All short pools leave in the same round, so a round is a function of the set and the money, with
  no order among pools. The result does not depend on the order of `finance.pools` or
  `finance.programmes`.
- Leaving a grant out raises what remains for the later tiers and, when its own tier was
  oversubscribed, the fraction every other grant of its tier pays. So a pool that could pay in one
  round may be short in the next; that is why the rule repeats. No pool is added back.
- It ends: each round that does not stop removes at least one pool, and none returns. With the
  baseline a set holds at most 8 pools (the six City pools with a programme, one state stream's
  pool and the federal pool).
- A short required pool keeps the row waiting: the City never pays the federal grant's part.
- A market set is awarded on the pools that can pay, at the level they give. A certain market
  application whose set loses a pool starts as a partly covered project unless the remaining set is
  still certain (coverage above 1 through loans and guarantees counts as 1, so leaving out a loan
  that only pushed coverage past 1 keeps it certain).
- An empty set, or a set at level 0 (a loan worth nothing as a grant-equivalent, alone or left
  alone), is never awarded, whole or partial. The lot keeps its ordinary start.
- Everything about the award comes from S's price: the commitments, the ledger, `funding.programmes`,
  the dollars, the certainty and the stage rule. Pools outside S are not touched.

Worked examples (the design's tier 1 baseline per-home figures: federal 443,108, state 118,390
(the Analyst's average, standing in for one stream's award here; nothing prices from it), City
300,027, over an uncovered cost of 861,525; the City's pools folded into one for brevity;
`rules/funding.spec.ts`, "the award rule"):

- **A bond stacked on the City tier.** Federal and state leave 300,027 for the City tier. An added
  `goBond` grant of share 0.5 joins the tier, and the tier's grants share-fill the gap: each pays
  the fraction 300,027 ÷ 730,789.5 ≈ 0.4106 of its share, the City grant 123,176.65 a home and the
  bond 176,850.35. Coverage stays 1; each home takes less City money.
- **City short, bond share 0.5: awarded.** The City programme leaves. The bond, alone in its tier,
  pays the gap, 300,027: coverage 1, awarded, certain, and the bond pool commits 300,027 a home
  (the City's part, not its 430,762.5 share).
- **City short, bond share 0.2: awarded, certain.** The bond, alone in its tier, scales up to the
  gap, 300,027 a home: coverage 1.
- **Bond short.** The bond leaves; the City grant, alone in its tier, pays the gap: awarded,
  certain.
- **State short.** No state award: the City tier pays that part when its ceiling allows, else the
  row waits.
- **Federal short.** The row waits in the first round; nothing is dropped.

### The monotonicity argument

Within one pass the pools only lose money, and a larger project asks more. The award test (no
short pool keeps it waiting, the left set is not empty, and it passes for its kind) is monotone in
both (`rules/funding.spec.ts`, "the award rule is monotone (property)"): if it fails with available money a it fails with any smaller amount, pool by
pool, and if it fails at `units` it fails at any larger size with the same bundle and prototype.
The proof rests on two `fundBundle` properties that [finance-model.md](finance-model.md) states and
tests: leaving an item out never lowers any remaining grant's `granted`, and a loan's `lent`, a
guarantee's `guaranteed` and its reserve do not depend on the set; and a subset's grant-equivalent
is never above the set's. So every pool left in a smaller set is asked as much or more, the set
left under less money is a subset of the set left under more, and its level is not higher, so if
it is empty or at level 0, so is the smaller one. The same two properties give the property the
fallback award is for: adding a programme on its own pool never turns an award into a wait, and
never lowers the awarded level (`funding.spec.ts`, "adding a programme never turns an award into
a wait (property)", 500 random cases).
Termination needs none of it: pools leave and never return. This is exact in real arithmetic; in
floating point a difference of one ulp could move a rounded dollar; the confirming `awardPasses` call decides each award.

## Serving

The line is served once a month, in key order within the month's order: each application is tested by the award rule against the money available at that moment. One that passes is awarded and its asks reduce the pools before the next is tested. One that fails stays in line; a later, smaller application, or one whose bundle leans on other pools, may be awarded in the same scan. Serving is grouped by default: per award group the largest passing size H is found by bisection, which relies on the monotonicity above, and every member is confirmed with `awardPasses` at its own size. Money returned during a scan waits for the next month's scan ([world-funding.md](world-funding.md), rule 10).

**Joining: the roster and the size rule** (`admit`, `world/funding/roster.ts`; ruling
conductor-17, closing-37, closing-38). A month's applications join in key order. A market
application always joins. An affordable one joins only while the affordable homes already waiting,
with the month's earlier joiners, are fewer than `rosterHomes`, and never when it asks the baseline
federal pool more than that pool can hold under the policy in force that month: `holdYears` times
its largest arrival (`overSize`, `federalLimits`, `holdOf`, `largestArrival`; the size rule), the
money for 1,261 homes on the live data. Waiting rows over the size rule this month are left out of
the count (`homesWaiting`). One turned away is not lost: its kind starts a new spell on the first
day of the next month, on the same draws, and the lot applies again when that spell's month comes;
it holds no place meanwhile (`applyLots`, `apply.ts`; ruling money-limited-engine-19). A re-make
keeps its place whatever the cap and the size rule say of it (`remakeRow`); the
size rule acts on a waiting row only when serving, which passes it over. With no roster in the data
there is no cap. `rosterHomes` is 9,421, tier 1: the City's 100% affordable developments in
pre-construction, July 2025, less rehabilitation (12,616 homes in 59 less 3,195 in 21: 38
developments; SF Planning, _Affordable Housing Sites Analysis and Strategies_, December 2025,
Figure 2, p. 23; [finance-data.md](finance-data.md)).

- The cap: the City holds a site from acquisition until the project is funded. "A project enters
  the pipeline when the site is acquired" (sites report p. 18); the City "acquires and holds sites
  until projects secure full financing and permits" (p. 4); it paces "new site acquisitions
  proportional to available funding" (p. 7); MOHCD issues a funding notice "When funding is
  available for acquisition" (the Analyst's report of 2026-06-05, p. 45).
- Applying again: the site is still there, and the City can take it when it next has room. The
  mechanism is the model's own, tier 4, until the City's funding calls replace it (next package).
- The size rule: the federal pool never holds more than `holdYears` arrivals (The federal lapse, below),
  so an application that asks more can never be awarded.

**City money comes last** (`serveLine`, `world/funding/serve.ts`). Sources: the Budget and
Legislative Analyst's report of 2026-06-05, p. 46: "Once the project secures all state and federal
funding, MOHCD provides the final gap financing" (tier 1). The State's
bond committee asks that subsidies in an application be "committed" (CDLAC Regulations of
2025-12-10, §5105(h)). MOHCD approves a preliminary gap before the State application, and a project
that loses a round keeps its City commitment and applies again (loan committee memo for 160 Freelon,
2025-04-04). Each waiting affordable application is read in its place:

- One that could not be awarded whatever the pools held (`payable`: the City ceiling caps it, its
  federal programme is not offered, or it is over the size rule this month) is passed over. It keeps
  its place and ends nothing.
- The City commits in line order, on what its earlier commitments in this serving left: the award
  rule must pass with the federal pool taken as full, the gap priced with the state award a state
  pool can pay then, else without (`Serving.commit`).
- The first application the City cannot cover ends its commitments for that serving. Every later
  affordable application is offered the City tier at 0, so only one whose gap asks nothing of the
  City can still be awarded. One with no City gap is never what ends them.
- An application the City commits to is awarded when the award rule passes on the pools as the
  awards before it left them. Federal and state money moves only at an award. Source: an awarded
  project must start construction within 180, 201 or 222 days or the award is rescinded
  (§5105(h)), and an unused allocation "shall automatically revert to the Committee" (§5010(d)).
- One the federal pool cannot pay is not awarded and commits nothing. Its City money is withheld
  from every later application in that serving (`Serving.withheld`), and it is read again next
  month.
- A market application is served in its place, on the pools less the awards and the City money
  withheld before it (`Serving.market`); the end of the City's commitments does not bind it.

Keeping City money for the earliest uncovered application is the model's reading of MOHCD's
allocation plan, tier 4. MOHCD assigns its money to named projects by fiscal year (the Allocations
Tool, MOHCD quarterly report for Q3 2024), and its pipeline "must balance new opportunities with
large, long-term commitments" (sites report p. 18). So a small project can wait behind a larger
one the City cannot yet cover, though the City's pools could have paid the small one alone: under
current law on `2026-11-28-ecffeb9a` the 1,014-home project on lot 4175028 heads the affordable line
from July 2035 to June 2038, the City's commitments end at it each month until it is covered, and
52 later rows (10,079 homes) are awarded a mean 31.0 months later than without it. The grouped line
gives the same awards as the direct scan. Out of scope: rounds of state and federal awards within a year, a City commitment made
before the federal award with a deadline to start, layering cost, and more than one state award for
a project.

**Leaving the line**: awarded; the lot started by another route (its other kind's award, or its
ordinary start); lapsed; or the horizon. No application expires.

### A short pool

A short pool outside the City tier, or the City tier when its pot is short, a spent pool with no
later inflow included, is left out of the award: a market application is awarded at once on the pools that can
pay, at their level; an affordable one only when what is left still covers its whole uncovered
cost. A short required pool, or a short baseline bank pool holding one of the set's grants, keeps
the application waiting, in its place, for as long as it takes (Waiting, below). A City pool that
has ended stays open while it holds a dollar; if every City pool has ended and together they cannot
cover any waiting gap, that remainder is never spent (under current law two City pools have no
end, so an ending pool's leftover drains into the next award).

### Monotonicity check

`scripts/money-monotone.ts` runs every subset of the offered funding presets on a dataset and
exits 1 when adding a preset costs a set more than 5 homes on net, funded or affordable homes at a
deadline year. It is a report, not a gate: the effect audit lists each drop as a `money-drop` flag
for a verdict ([policy-effects.md](policy-effects.md)), and levers are judged by realism, not by
monotonicity. A change under the funding paths runs it by hand before signoff and records its last
line in the PR (rule and paths in [pipeline.md](pipeline.md), "Changes on the funding paths"; the
check in [testing.md](testing.md), "The money monotonicity check").

### Known limit: a partly covered application keeps its month's first-day bundle (ruling R24)

The bundle of an application is the one active on the first day of its latent month. A switched-off
span, or a programme `to`, that falls later in that month does not reach the application before
the next re-making, so for up to about a month a partly covered application can still draw on
a source switched off, or a programme that ended, during that month. The bound is that month.
Certain applications (fully covered) and the baseline as it stands are unaffected. The partner
accepted this as an approximation; it is not to be "fixed" without a ruling. The Funding tab states
it in its caveats (`MONTH_OFFER_CAVEAT`, `funding-copy.ts`).

## Re-making, lapse, reservations, regimes

A policy change that alters a waiting application's money or view re-makes it in the month of the change, and a lapsed kind's spell starts again on the month's first day (rules 17 to 19, [world-funding.md](world-funding.md)). A market step changes no bundle and no size, so it re-makes nothing. A re-made application has its view of that month and **keeps its building** (ruling closing-38): its option, type, stories, homes and the cost step it was drawn at, while the lot's options in that view hold it (`holdsBuilding`, `apply.ts`); only when they no longer do is its size the attempt's size draw in that view, at the month's cost step. Its bundle B' is the programmes of its kind offered then whose `minHomes` it meets. No record shows a waiting project re-sized because a funding source ran out or a policy took effect on a date. Unless it lapses it **keeps its place in line** (`keyDay` unchanged) and B' becomes its bundle.

**Lapse.** An application lapses when any of these holds:

1. its re-made bundle B' is empty;
2. its lot has no size or no hazard in the view in force;
3. `level(B')` is below `level(B)`, B being its bundle just before. Example: a certain application
   whose `federal` pool is switched off loses the federal share, which the City never pays, and
   lapses.

A level that stays within 1e-9 or rises keeps its place, even if dollars or programmes change (an
added City bond on a certain baseline lowers what every City grant pays, pro rata, but the level
stays 1). The comparison is with the bundle just before the change, not the first one.

**New spells.** A lapsed application leaves the line and that kind's latent is computed again as a new spell from the month's first day, on the same draws `u` and `v` (so no new purpose), with the rates from then on and a fresh `keyDay`. `respell` is in `world/funding/policy.ts`.

**Waiting** (P4). A waiting application keeps its place, by the month and day it applied, for as
long as it waits; a re-make keeps it. None expires, none is cancelled, none is paid from outside the
pools, and none applies a second time. It leaves the line only by an award, a lapse or its lot
ceasing to be free. The records give no rate for cancelling or outside money: one selected project
is recorded cancelled, 266 4th Street (MOHCD quarterly report for Q4 2023), and six never-awarded
applicants of 2021 to 2026 were built with the State's Housing Accelerator, which closed in 2022.
Sources: HCD's 24 months (Disencumbrance Policy, Administrative Notice 2022-02) is the time an
awarded project has to secure the rest of its financing; "A project enters the pipeline when the
site is acquired" (SF Planning, _Affordable Housing Sites Analysis and Strategies_, December 2025,
p. 18). No money is committed while a row waits, so no ledger identity changes.

**Known limit: the waiting stock.** The homes waiting are affordable homes proposed that the money
does not reach. No sourced rate exists at which an unfunded affordable site gives up, so none is
modelled; the roster caps who joins. Current law on `2026-11-28-ecffeb9a`:

| Month   | Homes waiting | Rows |
| ------- | ------------- | ---- |
| 2028-12 | 0             | 0    |
| 2029-12 | 808           | 3    |
| 2030-12 | 632           | 3    |
| 2035-12 | 6,340         | 31   |
| 2040-12 | 9,565         | 48   |
| 2050-12 | 9,679         | 53   |
| 2066-11 | 9,447         | 50   |

The stock peaks at 10,430 in December 2052 (month 313) and no row is over the size rule in any
month. A joiner enters while the count is under 9,421, so the stock can pass the cap by one
application. 162 applications joined (32,645 homes, applications made again included); 223 were
turned away, 220 by the cap (63,461 homes, from July 2037) and 3 by the size rule (7,688 homes, from
October 2047), on 167 lots, of which 52 applied again, 21 joined later and 2 were awarded later (300
homes). The 93 awards (19,068 homes) came 117.3 months after applying on average (median 130.8), at
most 247.7. These are the model's queue times, a measure of the money limit, never a forecast of a
real project's wait.

**Known limit: approvals while waiting, and awards at readiness** (next package). A real project
gets its approvals and permits while it waits, an award is held to readiness, and pipeline projects
join the line; the model has none of these. An awarded project runs every stage from its award. On
`2026-11-28-ecffeb9a`, 86 of 93 awards reached construction, a median 35.7 months after the award
(p10 13.1, p90 78.3); 3, 7, 8 and 30 within 6, 10, 12 and 24 months; 7 had not started at the run's
end, none dropped out. Committed and not yet spent: $1,656.7 million in December 2030 (federal
852.1, state 380.4, City 424.2) and $1,065.7 million in December 2040 (federal 548.1, state 224.4,
City 293.2).

**Known limit: no affordable home without City money** (next package). Every funded affordable
home in the model takes City money. In the record 4 of the 46 credit awards of 2018–2025 had none
(815 of 5,835 homes, all in 2024–2025); two more, with 241 homes, take only the City's operating
subsidy. So when City money is short the model leaves federal money unused that such projects would
take. The project type is the next package's.

**The City is the binding pool.** Under current law on `2026-11-28-ecffeb9a` the City commits
99.7% of the $5,667.5 million it receives over the run (15.8 million left, none lapsed), while
$4,046.3 million of the federal pool's $12,921.0 million (31.3%) and $1,025.7 million of the state
streams' $3,390.5 million (30.3%) lapse. Two limits bear on that share: no affordable home is funded
without City money (above), and current law's City money falls as its pools end
(the bond proceeds by 2030, both Housing Trust Fund pools in 2058).

**Known limit: a single project as large as the federal pool can hold** (ruling closing-40). One
application may ask as much as `holdYears` times the federal pool's largest arrival, the money for
1,261 homes on the live data, where the largest single award of the 2018 to 2025 record is 421
homes. Sites that large are built in phases, which the model does not have. On
`2026-11-28-ecffeb9a` the 1,014-home project on lot 4175028 (federal ask $449.3 million) heads the
line for 18 to 204 months, depending on the money in force: it can be awarded only when an arrival
meets a full year's carried remainder, and while it waits the smaller rows behind it spend each
arrival. With general revenue added to current law it heads the line from January 2035 to June 2036,
and the City's commitments end at it each month until it is covered. 108 of the effect audit's 188 flags are its award moving
([policy-effects.md](policy-effects.md)).

**Known limit: the City pays the state's part without waiting for a state arrival** (ruling
closing-39). With no state award the City tier pays that part at once (The state award, above);
MOHCD asks developers "to seek additional funding sources to reduce city costs" (sites report p. 18) and coordinates "project timelines against the state's funding calendar" (the Analyst's report
of 2026-06-05, p. 46), so waiting for a state round is the sourced behaviour, which the next
package's state rounds replace. On `2026-11-28-ecffeb9a` it decides one award in the money subsets
(lot 1118005, 108 homes, December 2026, before any state stream has had an arrival); through the
line's order it moves goal months by up to nine months, and by a year in round 1 under `today-holds`
([policy-effects.md](policy-effects.md)).

**Next package** (rulings closing-37a, closing-37b). Rounds at both levels: the City keeps its pool,
issues funding calls sized to its money and its roster, and selects among the sites proposed and
the public sites it originates, by a rule fitted from its pipeline list (MOHCD's 2024-25 allocation
table: 565 million carried over, 317 million new; for a site bought on the market the City issues a
call "when funding is available" and proposals are "scored by an independent panel", the Analyst's
report of 2026-06-05, p. 45). The selected projects apply to state and federal rounds and win or
lose each at the rates the round lists give, with no city pool of federal or state money. With
these: approvals while a project waits and awards at readiness, the City's existing pipeline
joining the line, and an affordable project type with no City money.

**Reservations** (`reservedFrom`). No application is made on or after the reservation day while it is kept, no award happens on or after it, and on that day every waiting application of the lot lapses for good (no new spell). An award before it voids the reservation unless the project exits before it, as an ordinary start does.

**Regimes.** The latents use each month's view; a funded project runs on the view of its award day.

## The pool state, availability and the events

The pool counters (`FundPools`, `world/funding/columns.ts`), whole dollars: `received`, `committed`, `spentGrant`, `outLoan`,
`lostLoan`, `lostGuarantee`, `lapsed`. A pool's availability, F9 (f) term for term, for every pool:

`available = leverage × received − committed − spentGrant − outLoan − lostLoan − lostGuarantee − lapsed`

`committed` includes the guarantee reserves held. It is always finite. The check is one product less integer sums, so no
comparison depends on floating-point summation order. For a `bank` pool, a grant removes a whole
dollar of headroom, not `leverage` of one, which is conservative.

**The events**, for one awarded project of `u` homes, with the items of its awarded set priced as in
the award rule, `λ = terms.lossOnExit`, a grant's dollars `G`, a loan's principal `P`, a guarantee's
reserve `H` and guaranteed principal `Q`:

| Moment                        | Grant item                                       | Loan item                                  | Guarantee item                                                     |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------ |
| Award day                     | `commit` G                                       | `commit` P                                 | `commit` H                                                         |
| `entered.construction`        | `spend` G (committed to spentGrant)              | `spend` P (committed to outLoan)           | nothing                                                            |
| Exit before construction      | `release` G                                      | `release` P                                | `release` H                                                        |
| Completion                    | nothing                                          | `repay` P (outLoan −P)                     | `release` H                                                        |
| Exit after construction began | `loss` round(λG), a mark: `spentGrant` unchanged | `loss` round(λP) and `repay` P − round(λP) | `release` H, then `loss` X = min(round(λQ), H) (lostGuarantee + X) |
| Open at the horizon           | stays committed or spent                         | stays committed or out                     | stays held                                                         |

Events of zero dollars are not emitted; nothing after the horizon is emitted. Rounding is
`Math.round`, as `projectDollars`. A guarantee's loss is at most its reserve, so a guarantee pool
never pays more than it set aside. With λ = 1 (tier 4) a guarantee loses its whole reserve.

**One event per programme.** The ledger event is emitted per programme of the awarded set, not merged
per pool, and every event except `in` carries its `programme` id (`null` on `in`). Only the
programmes of the awarded set are in the ledger.

**Inflows.** Each arrival of a pool on a day the pool is not off emits `in` with its dollars
and `programme: null`, and adds to `received`. Zero-dollar arrivals emit nothing.

**The federal lapse.** A baseline pool with `lapse: 'yearly'` (the dataset's `federal-tax-credits`
and each state stream's pool) loses its unspent, uncommitted money above what it may keep on each
arrival day of its yearly inflow, never on the dataset date (ruling closing-37). It keeps at most
`holdYears − 1` times that day's arrival as the policy in force scales it (`keptOnLapse`; absent
`holdYears` is 1, keeping nothing; an arrival of 0, as on a switched-off pool or a closing run,
keeps nothing); system 2 books the rest, when above 0, as `lapsed` with a `lapse` event
(`programme: null`) before any arrival of that day (`moneyIn`, `funding/pools.ts`). So a pool never
holds more than `holdYears` arrivals. `holdYears` is computed in the pipeline: the largest year's
take in the pool's record over the mean year's, to four places, never under 1 (federal 1.7289,
1,261 homes over 729.375; `state-ahsc` 1.3309; `state-prop-1-2026` and
`state-mhp-general-fund-2026` 1.7472; `state-tax-credits` 3.0257; [finance-data.md](finance-data.md)).
The two figures are the record's; the clause on what a pool may hold is the model's own mechanism,
tier 4, its stand-in for statewide rounds (ruling closing-37a): San Francisco has no pool of federal
or state money, its projects apply to statewide rounds. The lapse days are the dataset's own inflow
dates, unscaled and whatever is switched off (`FinanceFrame.lapses`, `policy/money.ts`); a lapse
does not set the pool's money day.
`poolSeries` keeps lapsed dollars apart from the other deltas (`MoneyRow.pools[].lapsed`), and I4
subtracts them.

**Order of events.** Within a model month the world orders events by system, not by day ([world-score.md](world-score.md)). Within one project's events a guarantee's release precedes its loss (the conductor's ruling, 2026-11-11): when a guarantee exits after construction began, `release H` is emitted before `loss X`, so the pool's availability identity (E4) holds after every event, including when the pool was fully held beforehand. Every other case keeps spend, repay, loss, release; each by programme in `finance.programmes` order.

### The ledger identities and `finance-score`'s numbers

For each pool, summing its events from `asOf` to any event inclusive: `C`, `R`, `Sg`, `Sl`, `P`,
`Lg`, `Ll`, `Lh` are the sums of `commit`, `release`, `spend` on grants, `spend` on loans, `repay`,
and `loss` on grants, loans and guarantees (the programme's instrument says which).

| Engine | `finance-score` | Statement                                                                                                                                                                             |
| ------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1     | I1              | Every cumulative sum never decreases; `committed ≥ 0` and `outLoan ≥ 0`.                                                                                                              |
| E2     | I2              | `C = R + Sg + Sl + committed`: guarantee reserves are committed and released, never spent.                                                                                            |
| E3     | I3              | `Sl = outLoan + P + Ll`: every lent dollar is outstanding, repaid or lost.                                                                                                            |
| E4     | I4              | For every pool, `leverage × received − committed − Sg − outLoan − Ll − Lh − lapsed ≥ 0`, equal to the engine's value after every event.                                               |
| E5     | I5              | `Lg ≤ Sg`; and `Lh` over one project's guarantee never exceeds its reserve.                                                                                                           |
| E6     | I6              | Retired (finite funding, 2026-11-22): every pool receives its arrivals. The other identities keep their numbers.                                                                      |
| E7     | none            | Per project and programme: Σ `commit` = Σ `release` + Σ `spend` + still committed; a loan that ended has `spend` = `repay` + `loss`; a guarantee that ended has `release` = `commit`. |

`world/score/test/money-identities.ts` asserts these after every event. E7 there is checked per
programme, as the ledger carries no project id.

## The funded project

On award day D the lot leaves every line and the project is built. It is **certain**
when `level(S) = 1`, so every affordable award is certain; a market bundle awarded without a short
pool is certain at level 1, one awarded after a short pool left only when what is left still
reaches level 1.

- **Stream and id**: the attempt's stream, so later draws are those the attempt's ordinary start
  would have used; `projectId` is `sim:<parcel id>:<k>`.
- **Pathway**: a Local Program lot takes `streamlined`. Otherwise a certain `affordable`
  project draws it from `Calibration.affordableRoutes` (`pathwayFrom`, on `P.PATHWAY`); every other
  funded project uses `pathwayForNew`.
- **First stage and size**: as an ordinary start; `revisions[0]` is the award day's size in the
  application's view.
- **Stages, partly covered**: the ordinary stage rules with the simulated revision rule; its
  commitments stay at the start size.
- **Stages, certain**: certain stages: revisions off, never an exit. See `sampleAdvance`.
- **Next attempt**: a funded project that exits on day x frees the lot, and attempt k + 1 begins at
  r = x on stream `(entity, k + 1)`, as after an ordinary exit. The next attempt is computed when
  the project starts, not when its exit day is reached (its output is the same).

### `sampleAdvance`

`sampleAdvance(t: Transition, u: number): { days: number }` in `src/lib/timelapse/model.ts` is
`sampleTime(t, 'advance', u, 0)`: the advance column of the transition's table, renormalised to the
advances. A transition whose advance has no mass (all-zero table and a tail advance of 0) never
advances, and the function returns `ceil(MAX_EVENT_MONTH × MONTH_DAYS) − 1`, a day beyond every
horizon, so the project stays open. It tests the mass condition and does not call `sampleTime` and
catch. `u` outside [0, 1) throws `RangeError('u must be in [0, 1), got <u>')`, checked first.

A certain project's stage entered on day e is left on day
`e + floor(x × sampleAdvance(t, u).days)` (`world/stage.ts`): `t` is the unscaled transition for the project's pathway and stage, `u` the project's stage-time draw, `x` its timer scale for that stage (1 for a stage it does not name). The outcome is always `advance`, and `P.STAGE`, the
kind draw, is not read. That is the ordinary stage time with the kind fixed to advance. So a certain
project spends the same days in a stage as an uncertain project with the same stream, pathway,
stage and scale that advances, and a timer scales a certain project's stages as it scales any
other's. `model-golden.json` does not carry `sampleAdvance`; a test ties it to `sampleTime`.

## The schedule and the card

Both fields appear only on simulated schedules of a run with `finance`, and only on funded
projects; an ordinary start in such a run has neither.

- `Schedule.kind`: `'affordable'` for an affordable funded start, absent for market.
- `Schedule.funding.programmes`: the **paying programmes** of the awarded set: those whose exact
  per-home `granted`, `lent` or `guaranteed` (from `fundBundle`, before rounding) is above 0, in
  `finance.programmes` order. A programme of the bundle left out at the award, and a grant that
  pays 0 because earlier tiers already met the uncovered cost, are not listed. The exact amount
  decides, not the rounded project dollars: such a programme can be listed with 0 project dollars
  and no ledger event, which needs a typed share below about one dollar over the project's homes,
  never a baseline one.
- `funding.applied`: the application's `applied` day (the current spell's).
- `funding.granted`, `lent`, `guaranteed`: the sums over the awarded set of `projectDollars` of the
  items' `granted`, `lent` and `guaranteed` (the guaranteed private principal, not the reserve),
  at the start size.
- `funding.certain`: `level(S) = 1`, exactly the flag that makes the project's stages certain.
- `funding.displaced`: the homes of the ordinary start this funded start pre-empted: if the
  attempt's ordinary start exists, is on or before the horizon and is before a kept reservation
  day, that start's size level's units less the attempt's existing homes; otherwise 0. A market
  funded start whose ordinary start would have come before the horizon displaces its own
  counterpart: those homes would have been built without the money.

**Re-pricing `funding.programmes` for the income tiers.** `tiersOf` (`score/finance.ts`) prices
`funding.programmes` again with `fundBundle` to weight each programme's income tiers by its
grant-equivalent, on `PROTOTYPES[0]` as `affordable`, with no cost multiple and no
`requiredAbsentShare`: it reads weights, never dollars. The listed programmes keep
`finance.programmes` order. One programme takes weight 1; all weights 0 count the programmes
equally.

`ProjectCard.kind` and `ProjectCard.funding` (`{ programmes, certain }`) are copied from the
schedule by `projectCard` (`score/project-card.ts`) for simulated schedules only; the card does no pricing and a
hand-built schedule's `certain` is copied whatever the input holds.

## Rule (l): pipeline rows, `PIPELINE_FUNDED`, `inflowArrivals`

Pipeline rows and phases never apply and never touch a pool. The pools start at `asOf` with no
commitments, so money the City has already committed to projects in the pipeline is not taken off.
That overstates what the pools can fund in the first years, by up to the pipeline's outstanding City
commitments (inferred; no open dataset gives City funding per project). `world/rules/funding.ts` exports the
statement, a `Provenance`, for the results' sources:

```ts
export const PIPELINE_FUNDED: Provenance = {
  tier: 4,
  label: 'Projects already in the pipeline are taken as funded',
  sources: [],
  method:
    'The simulation’s funding pools pay only for projects that start after the data date. ' +
    'Projects already in the pipeline are assumed to have their funding already, outside the ' +
    'pools, so the pools start with nothing committed: money the City has already committed to ' +
    'them is not subtracted. This overstates what the pools can fund in the first years.'
};
```

`finance-score` lists it among the money results' sources, and `funding-ui` shows it with them.

`inflowArrivals(inflow, asOf, horizon)` in `world/rules/funding.ts` is the one arrival rule, and
`finance-levers` imports it. A `once` inflow arrives on its `day`; a `yearly` one on `from` and the
same UTC month and day of each later year (29 February becomes 28 February in a common year), up to
`to` inclusive. Only arrivals with `asOf ≤ day ≤ horizon` are received, an arrival on `asOf`
included; one before `asOf` never arrives.

## `buildSimInput` and `marketLevel`

`buildSimInput` (`input/build.ts`) sets `market` and `finance` from the calibration:

| `calibration.market` | `calibration.baselineFunding` | `marketLevel` | `market`                           | `finance`                                                                                                                                 | Warnings (via `warn`, in order)                                                                                                                                         |
| -------------------- | ----------------------------- | ------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| present              | present                       | `'private'`   | `residualPath(m, asOf, 'private')` | `{ pools, programmes }` of `baselineFunding` (deep-copied), `off: []`, `slope: m.slope.perCostShare`, `terms: resolveTerms(MARKET_TERMS)` | none                                                                                                                                                                    |
| present              | absent                        | `'all'`       | `residualPath(m, asOf, 'all')`     | absent                                                                                                                                    | none                                                                                                                                                                    |
| absent               | present                       | `'all'`       | absent                             | absent                                                                                                                                    | `calibration.json: no market model; the run uses the 2007-2025 average market`, then `calibration.json: baselineFunding without a market model; the run has no funding` |
| absent               | absent                        | `'all'`       | absent                             | absent                                                                                                                                    | the no-market warning only                                                                                                                                              |

`marketLevel(calibration)` (`input/market.ts`) is `'private'` exactly when the calibration has both
`market` and `baselineFunding`, else `'all'`. That is exactly when `buildSimInput` sets `finance`, so
the engine and the page change level together. `buildSimInput` and the page's statement of the
market (`marketSentence`, About's "In force" line) all call it, and nothing names a
level itself, so the page can never state a level the engine is not running. The reasons for the
table: a dataset with neither field keeps its saved plans loading; without a market model there is
no slope, so no programme can be priced. The mini calibration
has neither, so the mini input gets neither. The site's
default run and the twin both run the baseline funding on the private-starts level.

## Determinism

Every per-lot quantity is a pure function of (seed, entity, k, purpose). Every choice in the funded
step is ordered by day, then the fixed step order, then the line key or the parcel rank, never visit
order or a row index; so permuting the rows of `parcels` (same ids) gives the same schedules and
ledger. The award rule is a function of the bundle, the size, the prototype and the money, with no
order among pools.

## The record check's funding lines

`fundingCheckLines` (`scripts/lib/funding-checks.ts`) adds to the record check
([building-choice.md](building-choice.md)) current law's simulated, funded, affordable rows whose
earliest entered stage (the award) falls in the first three calendar years after `asOf`, held to
`baselineFunding.check.record` ([finance-data.md](finance-data.md)). A dataset without a record
prints `funding: record absent`; on a fixture every line is a report.

| Line                                                            | Status | Against                                                                                  |
| --------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------- |
| `funding: federal-backed homes a year`                          | check  | inside `federalHomesThreeYearRange`: awards with a programme on a `federal` pool, ÷ 3    |
| `funding: longest wait, months`                                 | report | award day less applied day; no target                                                    |
| `funding: mean wait, months`                                    | report | 17 months, the mean wait after a failed first application (tier 3)                       |
| `funding: homes waiting, third December`                        | report | the record's first waiting stock; "(outside half to double)" when outside half to double |
| `funding: homes waiting, third December, against December 2025` | report | the second waiting stock                                                                 |
| `funding: state money per home`                                 | report | state dollars committed in awards over their homes; 118,390 (the Analyst's average)      |
| `funding: awarded homes with <pool>`                            | report | the share of awarded homes per pool; 1.02 beside the first federal pool                  |

Homes waiting are the line's waiting homes at the third December plus awarded homes not yet in
construction or ended. The federal-backed line is the one check. The state line reads the
ledger the record check's current-law run keeps (`ledger: true`); a run with no ledger prints it
with no figure.
On `2026-11-28-ecffeb9a` (the record check's current-law run, model months 1 to 120):

| Line                                                            | Model       | Record               |
| --------------------------------------------------------------- | ----------- | -------------------- |
| `funding: federal-backed homes a year` (pass)                   | 703 (n 10)  | 654.7 ± 181.3 (n 46) |
| `funding: longest wait, months`                                 | 4.5 (n 10)  | none                 |
| `funding: mean wait, months`                                    | 0.48 (n 10) | 17                   |
| `funding: homes waiting, third December`                        | 2,408 (n 7) | 3,883 (n 26)         |
| `funding: homes waiting, third December, against December 2025` | 2,408 (n 7) | 12,600 (n 59)        |
| `funding: state money per home`                                 | 128,762     | 118,390              |
| `funding: awarded homes with federal-tax-credits`               | 1 (n 10)    | 1.020                |

## Tests and fixtures

See [testing.md](testing.md) for the commands. The award rule and its monotonicity are in
`src/lib/sim/world/rules/funding.spec.ts` (`inflowArrivals`, `PIPELINE_FUNDED`, coverage levels, `isOff` and `isOffered`, `cappedShift`); the
funded step is in `world/funding/` (`funded.spec.ts`, the golden `funded.golden.test.ts`, and the
specs for serving, re-pricing and closing); `score/project-card.spec.ts` covers the card.

The mini fixture (`miniFinance()`, `world/fixtures/mini-finance.ts`) has three pools: `m-city`, yearly
20,000,000 from `asOf`; `m-bank`, a `bank` pool with one 5,000,000 inflow on `asOf + 400`; and
`federal`, one yearly inflow of 10,000,000,000,000 from `asOf` (`LEGACY_UNCAPPED_DOLLARS`), which no
test reaches.
