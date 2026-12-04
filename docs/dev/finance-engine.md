# Finance engine

How public money builds affordable homes in the step engine: a 100% affordable project from its
site to its construction, the State's and the federal rounds, the City's money, sponsors' own
projects, and the limits of each rule. The code is `src/lib/sim/world/money/`
([world-funding.md](world-funding.md)); the world's side (an affordable row, its wait at the permit,
`release`) is [world-core.md](world-core.md); the records and fitted values are
[affordable-records.md](affordable-records.md); the pools' money is
[finance-data.md](finance-data.md); the bundle's arithmetic is [finance-model.md](finance-model.md).
Design: `docs/superpowers/design/2026-11-28-2254-funding-rounds.html`.

Counts in the limits below are from the run of current law on `2026-11-30-178b51f5`, seed 1, model
months 1 to 482 (`scripts/money-measure.ts`), unless they name the calibration report.

## An affordable project's life

An affordable row is a row whose `fin` is not `FIN_NONE`. It exists only in a money world: a run whose
frames have finance with rounds. It never exits and is never revised.

| `fin`           | The row                                                   |
| --------------- | --------------------------------------------------------- |
| `FIN_SEEKING`   | started, its site held; not yet committed or awarded      |
| `FIN_COMMITTED` | the City's gap is committed (`committedOn`)               |
| `FIN_AWARDED`   | it holds its bond and credit award (`awarded`, `closing`) |
| `FIN_BUILDING`  | it has entered construction                               |

1. **Start.** A City-backed row starts when a site call buys its site or a phase of a site files; a
   sponsor's own row when it arises. A recorded project loads at its recorded status
   ([affordable-records.md](affordable-records.md), Loading the records).
2. **Ready.** The day it first enters its pathway's ready stage: entitled, or permitFiled where the
   pathway has no entitled stage. A phase is ready on its filing day; a row loaded at or past that
   stage on the dataset date.
3. **State housing rounds**, from ready until its bond and credit award.
4. **The City's commitment** of its gap, a City-backed row only.
5. **A bond and credit round.** A win sets `awarded`, `funded`, `FIN_AWARDED` and `closing`, the
   award day plus a draw from `closingDays` on the row's stream.
6. **Release.** The row waits at `permitIssued`, drawing no stage time; it enters construction on the
   later of its closing day and its permit day, in the month that day falls in.
7. **Construction** and completion on the stage tables; the money moves at each (`moneyOnEvent`).

A simulated affordable row runs on the streamlined pathway and reads `calibration.affordable`'s
stage tables where they exist, the market's elsewhere; a recorded one keeps its pathway and reads the
market's tables.

**No affordable project drops out** (tier 4, the model's own). The reports give one cancellation in
about sixty projects and no rate. In the run 327 affordable rows were in the window and 0 ended
unbuilt <!-- refresh: 178b51f5 -->.

## The month

The money system's `month` (system 5) runs, in this order:

1. sponsors' own projects arising (`startOwn`);
2. the City's site call, in the month holding 1 July (`holdSiteCall`);
3. predevelopment loans to City-backed rows started this month (`lendPredevelopment`);
4. the month's State housing rounds (`holdRounds(ctx, false)`);
5. the month's bond and credit rounds (`holdRounds(ctx, true)`);
6. the City's gaps settled for rows awarded this month (`settleGaps`);
7. the City's commitments (`commitGaps`), on the month's last day;
8. releases to construction.

The City commits after the month's rounds, so a State award won this month lowers this month's gap.

## Sponsors' own projects

A sponsor's own project needs no City money. Its days and homes are fixed by the seed alone: for each
calendar year, `own.perYear` arrivals in expectation (0.556 a year, tier 0 <!-- refresh: 178b51f5 -->), each on an even day of
the year (tier 4) with homes drawn from `own.homes`. Its lot is drawn among free lots whose largest
affordable building holds its homes, weighted by the lot's market start odds; it builds the largest
option of at most its homes and starts with `BACKING_OWN`. No policy or setting changes them.

**Limit** (tier 2): sponsors' own projects arise at the recorded rate whatever the policy, and their
lots are drawn by market odds, an inference from two of the four on record beginning as market
designs. An arrival with no such lot is dropped. In the run: 21 arrivals, 21 started, 0 dropped
<!-- refresh: 178b51f5 -->.

## The City's site call

Held on 1 July each year. The target is `fundedPerYear` times `yearsToConstruction` (6 years, tier
1 <!-- refresh: 178b51f5 -->): the inflows to the City tier's pools dated in a window of whole years from 1 July, per year, over
the City's gap per home so far (`gapDollars / gapHomes`, C1's `gapPerHome` before any commitment).
`callHomes` is the target less the City's pipeline (the homes of City-backed rows not yet in
construction), never below 0. The rule is tier 1 (the sites report, pp. 41-42); the day is tier 4.
The City looks ahead through the month's frame: law in force is seen, a policy that begins later is
not.

The call buys sites until their homes reach `callHomes`, no admitted lot is left, the pot cannot pay
the site's acquisition and predevelopment money over the loans due this month, or it has made 255
draws. A call admits a free lot whose affordable building in the month's view has from
`call.minHomes` to `call.maxHomes` homes (35 to 258, tier 0 <!-- refresh: 178b51f5 -->). Each site
bought starts an affordable row that day (`BACKING_CITY`) and pays its acquisition
(`acquisitionPerHome`, $75,178 <!-- refresh: 178b51f5 -->); its predevelopment loan
(`predevelopmentPerHome`, $32,254 <!-- refresh: 178b51f5 -->) is paid the same month, as is a
City-backed phase's on its filing. A row the pot cannot pay gets none and is not delayed.

<!-- verify after merge: closing-16 -->

Each site takes its homes from the record: a call draws them from `call.homes`, evenly, on the City's
own seeded stream, the k-th draw's homes fixed by the seed, the year and k alone. A lot can hold
those homes when its affordable building has at least as many and its largest option of at most as
many (`affordableUpTo`) has at least `call.minHomes`; that option is the site's building. Homes no
admitted lot can hold buy nothing, and the call draws again. With no `call.homes` a site takes its
lot's own building.

<!-- verify after merge: closing-17 -->

**The site draw** (tier 4, the model's own where it is even for want of records). Each lot gets one
site draw, keyed by the seed and the lot: a call takes the admitted lot with the greatest key, a draw
raised to the power of one over the lot's `siteDraw` weight, the draw itself when `siteDraw` is null.
A lot keeps its place in the City's order whatever the City's money, the sites bought before it or a
policy that does not touch it: added money buys further down the same order, without redrawing
anything, and less stops sooner. In the run the calls bought 268 sites with 20,979 homes
<!-- refresh: 178b51f5 -->. The calibration report gives the bought lots on record the draw could

not be fitted from: 5 in the fit, under the 30 a fit needs; of the 22 call records on 19 lots, 8 left
out as complete, 3 as not hostable and 3 as outside the call's sizes <!-- refresh: 178b51f5 -->.
A follow-up package takes up the City's site heights and draw (closing-27, closing-28).

**The yearly call, a stated limit** (tier 4, the owner's rulings closing-30 and closing-33). A call
stops at the first site over its budget, a share of the July pot. Money that moves the pot moves the
July a site (its number in the queue) is bought in, and so the lot of its size it stands on; a site
bought later, or on a lot whose project takes longer, can complete after a December the effect audit
reads. On `2026-12-04-fd00b53d`: 306 flags, worst -777 homes
(`money:public-bank+regional-bond>federal-support:money-drop:funded-2060`); the public bank alone
moves site n61 (lot 0659066, 173 homes) from July 2041 to July 2042, -173 homes at December 2045;
with the second State bond it buys site n50 in July 2039 on lot 3513207, complete in 2048, against
lot 8954006 in July 2040, complete in 2044, -151 homes at December 2045. A follow-up package takes
up this class (closing-30).

<!-- verify after merge: closing-19 -->

**A call buys no building every State housing cap shuts out.** A State housing programme is one of
the round model that does not close and rides on no other; it is on offer in a month when a pool that
pays it has a programme on offer. A building is shut out when at least one such programme is on offer
in the call's month and its ask of each is over that programme's cap on the call's day (`capOn`); a
programme with no cap shuts nothing out. The ask is the one a round holds against a cap for a row of
that building that holds nothing (`priceBuilding`). A lot whose building is shut out cannot hold the
site's homes, so homes only shut-out buildings could hold buy nothing and the call draws again.

**The State caps, a stated limit** (tier 4, the owner's ruling closing-30). Money that brings a
building's State ask under the cap (the second State bond, federal support, the public bank) lets a
site take a larger lot, which can be over that July's budget and wait a July; the two runs' queues
then hold other lots. On `2026-12-04-fd00b53d`: 261 flags, worst -1,033 homes; without the second
State bond site n1 cannot take lot 3780007A (195 homes; Sustainable Communities ask $38.5 million,
cap $35 million), with it n1 takes that lot, is over July 2027's budget and is bought July 2028:
-93 homes at December 2045. A follow-up package takes up this class (closing-30).

## Rounds

`holdRounds(ctx, closes)` holds the frame's rounds of the month: the State housing rounds, then the
bond and credit rounds. A row applies to a round when it is affordable, its `fin` is below
`FIN_AWARDED`, it is not yet awarded by that programme (a booking of any of its pools, or a recorded
award), and it was ready at least `leadDays` before the round's day.

<!-- verify after merge: closing-17 -->

- A City-backed row applies to State housing rounds from the day it is ready until its bond and
  credit award, committed or not. It applies to a bond and credit round only once the City committed
  at least `leadDays` before the round's day (tier 1: the State requires a project's subsidies
  committed at application, bond regulations §5105(h)).
- A sponsor's own row applies to bond and credit rounds only.
- A row applies to a programme's round once, whichever of the programme's pools pays.

**The ask and the cap.** A row is priced (`priceRow`) over the closing programmes, those it holds and
the round's own; its ask is the paying pool's part, grant, loan or reserve by instrument. A row whose
ask is 0 does not apply. The cap is held against the part priced with no rider, what the row is booked
when every rider loses, so no booking is above its cap. A row whose ask is over the cap in force does
not apply to that round, and still applies to every other programme's and to a later round whose cap
it is under. Tier 4, the model's own; the caps' dollars are the rounds file's.

**The draw.** `wins(stream, pool, day, odds)` on the row's own stream, at the round's odds
([world-funding.md](world-funding.md), The money frame). Rows are taken by ready, then row. A rider
with the round is asked for in the same application: on a win a second draw at the rider's odds
decides whether its programmes are booked too, and a losing rider's programmes leave the price. A win
books the award on the round's day (`bookRound`); a lost bond and credit round adds one to `lost`
(255 at most), and the row applies to the next round. A row's first bond application sets `applied`. Every application sends `'round'` after
the row's columns hold its outcome, and a bond win then sends `'award'`.

**No budget for a round** (tier 4, the model's own). One row's outcome never depends on another's:
San Francisco's applications are a few of a statewide round's hundred or more, and the odds carry the
competition. In the run <!-- refresh: 178b51f5 -->:

| Programme             | Applications | Awards |
| --------------------- | ------------ | ------ |
| `federal-tax-credits` | 445          | 286    |
| `state-ahsc`          | 330          | 232    |
| `state-prop-1-2026`   | 64           | 27     |

**Odds scale with a policy's money** (tier 2), in proportion: a scale on a programme's pool, and added
State or federal money measured against the pool's recorded yearly inflow
([world-funding.md](world-funding.md), the odds rule). Added money moves nothing for a pool with no
recorded inflow. No count: neither is in play under current law; each is a rule of a policy a reader
adds.

**The round setting** (`today-holds`, `crunch-2021`) multiplies each programme's odds; the document
picks it and the worker puts it in the input ([finance-levers.md](finance-levers.md)).

## The City's commitment

`commitGaps` takes ready, uncommitted City-backed rows in order of ready, then row. A row is priced
over the closing programmes, those it holds and every affordable programme on offer from a balance
pool (a bank pool's only while it holds its part; a pool riding with a closing round is left out, its
money not known until the award). Its gap is the City tier's part, to the City's ceiling per home,
less what the City already paid it, never below 0. The City commits when the bundle covers the whole
cost and the pot holds the gap: `commitCity`, `bookPart` for the other balance pools, `FIN_COMMITTED`,
`committedOn`, and `'committed'` with the dollars. A committed gap is spent at construction.

**The City's order** (tier 2): earliest ready first, passing over a row it cannot cover. In the run it
passed over 106 rows in 57 months <!-- refresh: 178b51f5 -->.

**The order's effect, a stated limit** (tier 4, the owner's ruling closing-30). A change that lets
other rows commit first, added money or an earlier ready day, leaves a row waiting for a later July.
On `2026-12-04-fd00b53d`: 95 flags, worst -421 homes, three of them Potrero's phase 4 at December
2030 (general revenue -66, the SB 423 clock -42, round 1 -27); federal support alone commits site n12
(lot 4991707, 37 homes) in July 2032 against October 2031, -37 homes at December 2035. A follow-up
package takes up this class (closing-30).

**A commitment is priced once** (tier 4), on its day. `settleGaps` prices the row once more on the day
of its bond award, over everything it then holds; where the City's part less what it paid is below
what is held, the difference returns to the pools (`releaseCity`). The commitment is never raised.
This is the record's preliminary gap followed by its final gap loan; a State award won after the
commitment lowers the City's part here. In the run: 264 commitments made, 18 settled lower, $137,859,781
released <!-- refresh: 178b51f5 -->.

**A project left short waits** (tier 4). A row the City's ceiling leaves short waits for a State award,
where a real one might be carried over by a source the model does not have. In the run the longest wait
from ready to award was row 3042's, 122.1 months, not awarded by the window's end; 14 City-backed rows
with 1,279 homes were ready at the end with no commitment, 2 of them over every State cap (258 and 236
homes, each asking Sustainable Communities about $51 million and $47 million against its $35 million
cap) <!-- refresh: 178b51f5 -->. Homes awarded a year, held to the record (The record check's money
lines), show whether this lowers the result.

**No late top-up** (tier 4). The model has no supplemental bond authority, added gap loan or other
source found after an award. Every awarded project builds, after the recorded days from award to
construction, which include whatever time such top-ups took, and a project's sources are the average
stack of recent projects, in which those sources already are. Of the State's supplemental allocations
of 2022 to 2024, one went to a San Francisco project: Hunters View Phase 3, 2023; none in the 2022 or
2024 summaries.

**The City's sources are not split** between new homes and rehabilitation (tier 2, the sources'
own). No count: the model holds no rehabilitation.

**Sources below zero at the start.** Recorded commitments are held on the dataset date
([world-funding.md](world-funding.md), Loading), and can leave a City source below zero free; it
commits nothing more until its arrivals bring it above. On the dataset date <!-- refresh: 178b51f5 -->:

| Pool                           | Below zero  |
| ------------------------------ | ----------- |
| `city-debt`                    | $83,986,655 |
| `city-ocoh`                    | $50,705,200 |
| `city-general-fund`            | $22,744,588 |
| `city-impact-fees`             | $36,307,840 |
| `city-housing-trust-fund`      | $28,586,855 |
| `city-housing-trust-fund-2026` | $62,599,361 |

## Pricing

A row's money is priced by `fundBundle` (finance-model), kind affordable, at the month's cost step: a
row with a building option as that option, a recorded project or a phase as a prototype.

**The binning** (tier 4). A recorded project with no building option is priced as the prototype
`prototypeFor` picks from its homes and stories (B when its stories are unknown), at the same cost
step as an option. In the run 20 rows were priced by the binning at the end <!-- refresh: 178b51f5 -->.

## What the model does not hold

- **No effect of affordable projects on market building elsewhere**, in either direction, and **no
  count of people who must move** when a project demolishes homes (tier 4, the model's own). No count:
  each names something the model does not hold. The engine takes a lot's existing homes off net homes
  when construction starts, and a phase the homes its site's plan has it demolish.
- The 9% credit has no programme; the State's scoring and tiebreakers are not computed; the areas a
  City call names are not modelled.

## Determinism

A run is a function of its dataset, document, round setting and seed. Every draw is on a seeded
stream: a row's rounds and closing on the row's stream, the site call's on the City's stream by year,
an own arrival's on its own stream by year. A restored world steps identically.

## The record check's money lines

`scripts/record-check.ts` runs current law's first ten years and holds the run to the funding record
([affordable-records.md](affordable-records.md), The funding record). The one gated money line is
homes with a bond and credit award a year, the mean of the run's first three whole calendar years,
against the range of three-year means. The rest are reports. On `2026-11-30-178b51f5`, records
2016-11-30 to 2026-11-30 <!-- refresh: 178b51f5 -->:

| Line                                                                 | Sim                                    | Records              |
| -------------------------------------------------------------------- | -------------------------------------- | -------------------- |
| homes awarded, three years (pass)                                    | 490.7 (n 10)                           | 671.2 ± 226.5 (n 46) |
| first-try share                                                      | 0.800 (n 10)                           | 0.915                |
| own share of homes awarded                                           | 0 (n 10)                               | 0.143                |
| State money share of City-backed awards                              | 0.600 (n 10)                           | 0.333                |
| City pipeline, third December, against 2025-07-01                    | 3,331                                  | 9,421                |
| months from site to construction, 10th percentile                    | 33.4 (n 23)                            | 21.6                 |
| months from site to construction, 90th percentile                    | 81.1 (n 23)                            | 60.7                 |
| days from award to construction, longest                             | 562 (n 9)                              | 222                  |
| days from award to construction, median                              | 168 (n 9)                              | 222                  |
| committed dollars, `federal-tax-credits`, 2027 / 2028 / 2029         | 56,274,735 / 315,049,897 / 280,930,569 | 323,025,732 a year   |
| committed dollars, `state-tax-credits`, 2027 / 2028 / 2029           | 14,211,195 / 0 / 26,142,655            | 8,392,421 a year     |
| committed dollars, `state-ahsc`, 2027 / 2028 / 2029                  | 91,521,617 / 74,719,593 / 61,673,315   | 65,964,133 a year    |
| committed dollars, `state-prop-1-2026`, 2027 / 2028 / 2029           | 0 / 86,104,134 / 80,165,918            | 80,773,858 a year    |
| committed dollars, `state-mhp-general-fund-2026`, 2027 / 2028 / 2029 | 0 / 0 / 0                              | 12,401,263 a year    |

<!-- verify after merge: closing-15 -->

The check's lines of months from permit issued, to construction and to completion by height band count
the run's market rows only: an affordable row waits for its money at the permit, so its months there
are that wait and the closing lag. The record's side is not split. The affordable rows' months from
permit issued to construction are reported on lines of their own, with no record beside them: 47.1
months (n 8) at 4 stories or fewer, 45.5 (n 15) to 7, 28.1 (n 9) to 12, no median (n 1) to 20, none
above <!-- refresh: 178b51f5 -->.

<!-- verify after merge: closing-16 -->

The check prints the median homes of the sites the City's calls started in the window beside the
median of `call.homes`.

An award's day is its `'award'` event.

## Tests

The units' specs are listed in [world-funding.md](world-funding.md). The record check's own tests are
`scripts/record-check.spec.ts`; the measurement is `scripts/money-measure.ts`.
