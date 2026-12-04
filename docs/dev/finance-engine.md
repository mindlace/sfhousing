# Finance engine

How public money builds affordable homes in the step engine: a 100% affordable project from its
site to its construction, the State's and the federal rounds, the City's money, sponsors' own
projects, and the limits of each rule. The code is `src/lib/sim/world/money/`
([world-funding.md](world-funding.md)); the world's side (an affordable row, its wait at the permit,
`release`) is [world-core.md](world-core.md); the records and fitted values are
[affordable-records.md](affordable-records.md); the pools' money is
[finance-data.md](finance-data.md); the bundle's arithmetic is [finance-model.md](finance-model.md).
Design: `docs/superpowers/design/2026-11-28-2254-funding-rounds.html`.

Counts in the limits below are from the run of current law on `2026-12-04-fd00b53d`, seed 1, model
months 1 to 481 (`scripts/money-measure.ts`), unless they name the calibration report.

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
about sixty projects and no rate. In the run 212 affordable rows were in the window and 0 ended
unbuilt.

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
calendar year, `own.perYear` arrivals in expectation (0.556 a year, tier 0), each on an even day of
the year (tier 4) with homes drawn from `own.homes`. Its lot is drawn among free lots whose largest
affordable building holds its homes, weighted by the lot's market start odds, by keys: each open
lot's key is a draw on the lot's own stream raised to one over its weight, and the arrival takes the
greatest. A lot taken or freed elsewhere leaves the arrival on its lot. It builds the largest option
of at most its homes and starts with `BACKING_OWN`. No policy or setting changes them.

**Limit** (tier 2): sponsors' own projects arise at the recorded rate whatever the policy, and their
lots are drawn by market odds, an inference from two of the four on record beginning as market
designs. An arrival with no such lot is dropped. In the run: 21 arrivals, 21 started, 0 dropped.

## The City's site call

Held on 1 July each year (`holdSiteCall`). The target is `fundedPerYear` times `yearsToConstruction`
(6 years, tier 1): the inflows to the City tier's balance pools dated in the whole years from 1 July,
times each pool's leverage, per year, over C1's `gapPerHome` ($306,377, the record's, at every call).
`callHomes` is the target less the City's pipeline (the homes of City-backed rows not yet in
construction), never below 0. The rule is tier 1 (the sites report, pp. 41-42); the day and the
window of whole years are tier 4. The City looks ahead through the month's frame: law in force is
seen, a policy that begins later is not.

A call admits, once per call, a lot that holds no home in the month's view and whose affordable
building has from `call.minHomes` to `call.maxHomes` homes (35 to 258, tier 0). The admitted lots
are ordered by the site draw. The call buys sites until their homes reach `callHomes`, no admitted
lot is left, a site's draws find no lot, or the next site is over the call's budget or over what the
pot holds less the loans due this month. The budget is the sites' share of the pot on the call's
day: acquisition and predevelopment per home over the gap per home, at most 1 (`siteShare`), tier 4.
The month's commitments find the rest of the pot.

**The sites.** Sites are one sequence over the run, numbered in the order bought. Each admitted lot
is of the size in `call.homes` nearest its building's homes, the smaller of two equally near. Site n
draws a size from `call.homes`, evenly, on its own stream of the City's (up to 255 draws), and takes
the first lot of that size in the City's order that is not yet taken and not shut out by the State
caps. A site whose draws find no lot ends the call, and the next call begins at the same site with
the same draws. The site's building is its lot's own affordable building, its homes and stories as
they are (above the lot's limit where the lot's bonus takes it). With no `call.homes` a site takes
the next lot in the order. The sizes are the record's (C1); the draw, the join of a size to a lot,
the numbering and the 255 draws are tier 4.

Each site bought starts an affordable row on 1 July (`BACKING_CITY`) and pays its acquisition
(`acquisitionPerHome`, $75,178); its predevelopment loan (`predevelopmentPerHome`, $32,254) is paid
the same month (`lendPredevelopment`), as is a City-backed phase's on its filing. A row the pot
cannot pay gets no loan and is not delayed.

**No lot with homes** (tier 1, the calls' terms). A call buys no lot that holds homes, where the
calls' own words allow it "in some cases". The dataset's count of a lot's homes takes in some rooms
that are not homes, a motel's among them, so a few such lots are left out too. The dataset's
recorded call sites: 14 sites, 1,906 homes, 10 with stories on record; 4 of them stand on 4 lots the
lot data gives existing homes, 73 homes (`money-measure`, `2026-12-04-fd00b53d`).

**The site draw** (tier 4, the model's own where it is even for want of records). Each lot has one
key, fixed by the seed and the lot: a draw on the lot's own stream raised to the power of one over
its `siteDraw` weight, the draw itself when `siteDraw` is null. The City's order is greatest key
first. A lot keeps its place whatever the City's money, the sites bought before it or a policy that
does not touch it: added money buys further down the same order, and less stops sooner. In the run
the calls bought 153 sites with 17,251 homes. The calibration report gives the bought lots on record
the draw could not be fitted from: 5 in the fit, under the 30 a fit needs; of the 22 call records on
19 lots, 8 left out as complete, 3 as not hostable and 3 as outside the call's sizes. A follow-up
package takes up the City's site heights and draw (closing-27, closing-28).

**The yearly call, a stated limit** (tier 4, the owner's rulings closing-30 and closing-33). A set
with more money can open a July call with a smaller pot, where more of the City's money has by then
been committed to gaps; the call stops one site sooner and that site is bought a July later. A site
is the same site in two runs when it has the same number in the queue, whichever lot of its size it
stands on and whichever July buys it. A flag is of this class when the two runs' queues hold the same
size at every number bought by the horizon in either, and its drop is carried by sites bought in
another July, standing on another lot of their size, or not yet bought. On `2026-12-04-fd00b53d`: 301
flags <!-- pending: closing-36 -->, worst -777 homes
(`money:public-bank+regional-bond>federal-support:money-drop:funded-2060`); the public bank alone
moves site n61 (lot 0659066, 173 homes) from July 2041 to July 2042, -173 homes at December 2045;
with the second State bond it buys site n50 in July 2039 on lot 3513207, complete in 2048, against
lot 8954006 in July 2040, complete in 2044, -151 homes at December 2045. A follow-up package takes
up this class (closing-30).

**A call buys no building every State housing cap shuts out.** A State housing programme is one of
the round model that does not close and rides on no other; it is on offer in a month when a pool that
pays it has a programme on offer. A building is shut out when at least one such programme is on offer
in the call's month and its ask of each is over that programme's cap on the call's day (`capOn`); a
programme with no cap shuts nothing out. The ask is the one a round holds against a cap for a row of
that building that holds nothing (`priceBuilding`). A lot whose building is shut out cannot hold the
site's size, and the site draws again. The check is made once per call, for the lots a draw reaches.

**The State caps, a stated limit** (tier 4, the owner's ruling closing-30). A State housing
programme added to a run shuts out fewer buildings, so a site can take a larger size with it. The
larger site can be over a call's budget and wait a July, and the two runs' queues then hold other
lots. On `2026-12-04-fd00b53d`: 257 flags <!-- pending: closing-36 -->, worst -1,033 homes;
without the second State bond site n1 cannot take lot 3780007A (195 homes; Sustainable Communities
ask $38.5 million, cap $35 million), with it n1 takes that lot, is over July 2027's budget and is
bought July 2028: -93 homes at December 2045. A follow-up package takes up this class (closing-30).

## Rounds

`holdRounds(ctx, closes)` holds the frame's rounds of the month: the State housing rounds, then the
bond and credit rounds. A row applies to a round when it is affordable, its `fin` is below
`FIN_AWARDED`, it is not yet awarded by that programme (a booking of any of its pools, or a recorded
award), and it was ready at least `leadDays` before the round's day.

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
decides whether its programmes are booked too, and a losing rider's programmes leave the price. A
win books the award on the round's day (`bookRound`); a lost bond and credit round adds one to
`lost` (255 at most), and the row applies to the next round. A row's first bond application sets
`applied`. Every application sends `'round'` after the row's columns hold its outcome, and a bond
win then sends `'award'`.

**No budget for a round** (tier 4, the model's own). One row's outcome never depends on another's:
San Francisco's applications are a few of a statewide round's hundred or more, and the odds carry the
competition. In the run:

| Programme             | Applications | Awards |
| --------------------- | ------------ | ------ |
| `federal-tax-credits` | 258          | 180    |
| `state-ahsc`          | 122          | 85     |
| `state-prop-1-2026`   | 23           | 7      |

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
passed over 35 rows in 80 months.

**The order's effect, a stated limit** (tier 4, the owner's ruling closing-30). A row is committed
when the pot holds its whole gap, in order of the day it was ready, and a row the pot cannot cover
does not stop those behind it. So added money that lets other rows be committed sooner can leave a
large row, or one that became ready later, waiting for a later July. On `2026-12-04-fd00b53d`: 99
flags <!-- pending: closing-36 -->, worst -421 homes, three of them Potrero's phase 4 at
December 2030 (general revenue -66, the SB 423 clock -42, round 1 -27); federal support alone
commits site n12 (lot 4991707, 37 homes) in July 2032 against October 2031, -37 homes at December 2035. A follow-up package takes up this class (closing-30).

**A commitment is priced once** (tier 4), on its day. `settleGaps` prices the row once more on the
day of its bond award, over everything it then holds; where the City's part less what it paid is
below what is held, the difference returns to the pools (`releaseCity`). The commitment is never
raised. This is the record's preliminary gap followed by its final gap loan; a State award won after
the commitment lowers the City's part here. In the run: 160 commitments made, 66 settled lower,
$1,484,901,752 released.

**A project left short waits** (tier 4). A row the City's ceiling leaves short waits for a State
award, where a real one might be carried over by a source the model does not have. In the run the
longest wait from ready to award was row 6's, 365.7 months, ready in 2027 and awarded in 2057; 3
City-backed rows with 399 homes were ready at the end with no commitment, none of them over every
State cap. Homes awarded a year, held to the record (The record check's money lines), show whether
this lowers the result.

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
commits nothing more until its arrivals bring it above. On the dataset date:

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
step as an option. In the run 20 rows were priced by the binning at the end.

## What the model does not hold

- **No effect of affordable projects on market building elsewhere**, in either direction, and **no
  count of people who must move** when a project demolishes homes (tier 4, the model's own). No count:
  each names something the model does not hold. The engine takes a lot's existing homes off net homes
  when construction starts, and a phase the homes its site's plan has it demolish.
- The 9% credit has no programme; the State's scoring and tiebreakers are not computed; the areas a
  City call names are not modelled.

## Determinism

A run is a function of its dataset, document, round setting and seed. Every draw is on a seeded
stream: a row's rounds and closing on the row's stream, a site's sizes on the City's stream by site
number, a lot's key on the lot's stream, an own arrival's days and homes on its own stream by year. A restored world steps identically.

## The record check's money lines

`scripts/record-check.ts` runs current law's first ten years and holds the run to the funding record
([affordable-records.md](affordable-records.md), The funding record). The one gated money line is
homes with a bond and credit award a year, the mean of the run's first three whole calendar years,
against the range of three-year means. The rest are reports. On `2026-12-04-fd00b53d`, records
2016-12-04 to 2026-12-04:

| Line                                                                 | Sim                                     | Records              |
| -------------------------------------------------------------------- | --------------------------------------- | -------------------- |
| homes awarded, three years (pass)                                    | 584.3 (n 13)                            | 671.2 ± 226.5 (n 46) |
| first-try share                                                      | 0.846 (n 13)                            | 0.915                |
| own share of homes awarded                                           | 0 (n 13)                                | 0.143                |
| State money share of City-backed awards                              | 0.538 (n 13)                            | 0.333                |
| City pipeline, third December, against 2025-07-01                    | 2,456                                   | 9,421                |
| months from site to construction, 10th percentile                    | 15.2 (n 12)                             | 21.6                 |
| months from site to construction, 90th percentile                    | 58.6 (n 12)                             | 60.7                 |
| days from award to construction, longest                             | 824 (n 12)                              | 222                  |
| days from award to construction, median                              | 170 (n 12)                              | 222                  |
| committed dollars, `federal-tax-credits`, 2027 / 2028 / 2029         | 101,471,767 / 289,792,732 / 385,504,094 | 323,025,732 a year   |
| committed dollars, `state-tax-credits`, 2027 / 2028 / 2029           | 14,211,195 / 11,078,018 / 39,724,207    | 8,392,421 a year     |
| committed dollars, `state-ahsc`, 2027 / 2028 / 2029                  | 91,521,617 / 60,684,960 / 57,719,898    | 65,964,133 a year    |
| committed dollars, `state-prop-1-2026`, 2027 / 2028 / 2029           | 0 / 94,813,518 / 41,369,573             | 80,773,858 a year    |
| committed dollars, `state-mhp-general-fund-2026`, 2027 / 2028 / 2029 | 0 / 0 / 0                               | 12,401,263 a year    |

The check's lines of months from permit issued, to construction and to completion by height band count
the run's market rows only: an affordable row waits for its money at the permit, so its months there
are that wait and the closing lag. The record's side is not split. The affordable rows' months from
permit issued to construction are reported on lines of their own, with no record beside them: 10.1
months (n 6) at 4 stories or fewer, 5.651 (n 11) to 7, 14.4 (n 4) to 12, 0 (n 2) to 20, none
above.

The check prints the median homes of the sites the City's calls started in the window beside the
median of `call.homes`: 140 (n 11) against 127.5 (n 22).

An award's day is its `'award'` event.

**The affordable reading** (the effect audit's and the money-monotone report's `affordable`) is the
very low, low and moderate homes completed. A recorded affordable project's homes are in it, filed
by its programmes ([finance-score.md](finance-score.md)). Homes of unrecorded tier are not: those of
an affordable row with no programme, and the affordable homes a market project's Planning record
proposes.

## Tests

The units' specs are listed in [world-funding.md](world-funding.md). The record check's own tests are
`scripts/record-check.spec.ts`; the measurement is `scripts/money-measure.ts`.
