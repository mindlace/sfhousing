# Affordable project records

The records the public-money model is built from: one record per 100% affordable project, joined
from the City's and the State's lists (`AffordableRecord`); the projects and phases they load as in
the dataset; the rounds file and the City's calls; the fitted affordable model
(`calibration.affordable`); the programmes with rounds (`calibration.rounds`); and the funding
record the record check holds a run to (`FundingRecord`). The engine that runs on them is
[finance-engine.md](finance-engine.md); the pools and their money are
[finance-data.md](finance-data.md).

Figures are from the draft build `2026-11-30-178b51f5` (dataset date 2026-11-30) and its calibration
report, sections 21 to 23, unless a line names another dataset. The fixture's are exact.

## The records and their joins

`buildAffordableRecords(raw, ctx)` (`pipeline/lib/affordable-records/build.ts`) returns the records
and an `AffordableRecordsReport`, printed as report section 21. A record:

| Field                                                 | What                                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                  | `AFF:<the City's project id>`, else `AFF:<State application number>`                                                                  |
| `lots`, `homes`, `newConstruction`, `site`, `sponsor` | as the City's list prints them; a record the City does not list takes its lots from the workbook's parcel number                      |
| `procurement`, `origin`                               | how the site was secured, as MOHCD's reports print it; `origin` `call`, `site`, `own` or null                                         |
| `cityCapital`                                         | whether a State staff report's sources list City capital; null when none was read                                                     |
| `status`, `days`                                      | `preConstruction`, `construction` or `complete`; actual days only (acquired, entitled, permit issued, construction start, in service) |
| `loans`                                               | the City's loans: acquisition, predevelopment, preliminary gap, final gap, additional gap                                             |
| `applications`                                        | State and federal applications, awarded, not awarded or unknown                                                                       |
| `inFlightId`, `sources`, `quality`                    | the project of the planning and permit records on its lot; where each part came from; what was inferred                               |

**Sources.** The City's pipeline list (`aaxw-2cb8`) and portfolio list (`pyxv-n29e`), both locked;
the State's credit workbook, through its locked extract `pipeline/enrichment/ctcac-sf-awards.csv`
(nine columns, then the placed-in-service date, the parcel number and the site address); three
transcriptions, each row naming its document and page: `mohcd-reports.json` (MOHCD's quarterly
reports: procurement, loan approvals, State applications, bond status), `staff-reports.json` (the
State's staff reports: each application's sources) and `affordable-links.json` (each join no rule
makes, with both ids and the reason); and, from `rounds.json`, the San Francisco rows of the bond
and credit rounds and nothing else.

**The list's date.** A locked list's date is `listDay` of its lock entry: the day DataSF's server
gives for the list's last change, else the day it was retrieved. The build takes the earlier of the
two lists'. A day in either list after it is an estimate and is left out, and the report counts
those days (`afterListDay`). A day after the dataset date in any source is left out too.

**Days.** The City's list prints one construction start, estimated or actual: it is an actual day
only on a row the list gives as in construction. A MOHCD report's start is actual only where the
report gives the project as in construction or complete. A record in construction may have no start
day (`noStartDay`).

**Origin**, in this order: `call` for a named funding call and `site` for a development agreement,
public land or a dedicated site, where a report prints a procurement source; else `own` when
`cityCapital` is false and no document shows the City paying the project's debt (a City loan in
MOHCD's reports is such a document); else null. A procurement value that names City money ("HSH SF
Health & Recovery GO Bond Loan") gives neither.

**Joins**, in order: block and lot, then address, then, for a MOHCD report's entry, its name, whole
and letter for letter, where the City's two lists give that name to one project. Anything else is a
link. Where an entry's address joins one project and its name another, the build stops. Where several
records share a lot, the one at the joining source's address is taken. A report's entry that is no
new affordable project (a rehabilitation, a site's infrastructure, a project on neither list with no
award in the workbook) is left out by its report's heading or by name in the transcription's list.

**Loans.** A loan's dollars are the new City money of that approval. Each City dollar is in one loan:
a loan that contains an earlier one (shown by a statement on the page, an exact sum, a loan
evaluation, or one of two rules) has the earlier one's amount taken off. `gapCommitment(record)`
(`gap-commitment.ts`) is the final gap loan where there is one, else the preliminary gap, plus any
additional gap; the record's gap commitment and the fitted `gapPerHome` both call it.

<!-- verify after merge: closing-13 -->

**Applications.** An application to a programme the rounds file lists takes that programme's id and
a round id `<programme>-<year>-r<n>`; one to a programme it does not list is kept as `other:<name>`,
counts as State money held and is in no odds. Each San Francisco row of a bond and credit round is an
application to that round, joined by application number, or by a `state:<number>` link for a lost
application, whose number no record holds. A line no round's list bears out (a planned application)
is left out and named in the report.

**What the build refuses.** A pre-construction new 100% affordable row of the City's list with no
record; two records that are one building (same lot, status and address); a join neither a rule nor
a link decides; an awarded bond application with no day on a new record not yet in construction.

### Report fields

`AffordableRecordsReport`, as section 21 prints it on `2026-11-30-178b51f5`
<!-- refresh: 178b51f5 -->:

| Field                               | Value                                                                                                       |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `cityList`: rows, projects, homes   | 190 rows; 57 new 100% affordable projects, 7,079 homes                                                      |
| `cityList`: with a lot, multi-phase | 46 with a block and lot; 40 multi-phase rows on 14 sites                                                    |
| rows set aside as one building      | Transbay Block 4W, `AFF:2025-001` as `AFF:2016-133` (314 homes)                                             |
| buildings                           | 56, 6,765 homes                                                                                             |
| `byOrigin`                          | call 22, site 14, own 6, not stated 75                                                                      |
| `byProcurement`                     | 14 sources; development agreement 11, 2020 multi-site call 5, 2023 site-acquisition call 4, the rest 1 to 3 |
| `noCityCapital`                     | 8 records, 1,263 homes (6 of them `own`)                                                                    |
| `loansKept`                         | 18                                                                                                          |
| `noLot`                             | 39 records, 3,821 homes                                                                                     |
| `notFound`                          | none                                                                                                        |
| `lostBeforeAward`                   | 0 lost: 46; 1 lost: 2; 2 lost: 1; 3 lost: 1                                                                 |
| `listDay`, `afterListDay`           | 2026-05-21 (dataset date 2026-11-30); 5 days left out                                                       |
| `noStartDay`                        | 3 records, 350 homes                                                                                        |
| bond rows joining no record         | 23, each named with its round and outcome                                                                   |
| staff reports joining no record     | `CA-22-570` (98 Franklin)                                                                                   |

The report also prints the records joined by name with each report's homes beside the list's, the
records with an `inFlightId` with their homes beside the project's, the planned applications no list
bears out, the MOHCD entries left out by kind (69 rehabilitations, 5 infrastructure, 77 on neither
list), the records on a master's phase (1) and the workbook applications before 2018 left out (43).
<!-- refresh: 178b51f5 -->

## Loading the records

Recorded projects and phases in the dataset (`projects.json`, `src/lib/timelapse/projects.ts`). A
new 100% affordable project carries `affordable` (`AffordableInFlight`): `origin`, `cityBacked`,
`cityCommitted` (its gap commitment less what is spent; 0 in construction and when not City-backed),
`cityPaid` (its acquisition and predevelopment loans), `awarded` (round pool ids), `bondAward`,
`lost` (bond rounds lost) and `site`.

- A record with an `inFlightId` adds `affordable` to that project. A record the links file calls one
  building of a larger filing loads as its own project with its homes, and the filing keeps the
  homes left (Potrero Yard's 99 in a filing of 513).
- Any other record not complete becomes a project `AFF:…`: its lots, its homes, pathway
  streamlined. It loads at its recorded status: in construction at construction, with a start day or
  without; before construction at the latest stage its permit and entitlement days give,
  `preApplication` with neither.
- A null origin loads as `site` on a multi-phase site, else `call`, City-backed either way.
- **Records with no lot are not loaded**, and are not in the forecast. Tier 0 count: 39 records,
  3,821 homes, from the build report <!-- refresh: 178b51f5 -->.
- **The City's list's age** (tier 4). The list is as old as its last change: 2026-05-21, beside the
  dataset date 2026-11-30, with 5 days left out as after it <!-- refresh: 178b51f5 -->. A project
  that began construction between the list's date and the dataset date loads as not yet begun, and
  one the list gives as in construction with no start day begins its construction on the dataset
  date: 3 records, 350 homes <!-- refresh: 178b51f5 -->.
- `cityCommitted` and `cityPaid` are whole dollars, at least 0; the world's loader refuses a project
  that breaks that or holds City money it cannot hold, naming it.
- A rehabilitation or preservation row is not loaded.

**Multi-phase sites.** A master's phase is `affordable` when every parcel of it is one the City's list
or the site's plan names 100% affordable. A phase that mixes affordable and market blocks is written
as two rows where they stand on different lots. A master carries no `affordable` of its own. A record
that stands on a master's phase loads as its own project, and the phase is marked `separate` in
`multiphase.json` (split where the phase is larger). A record on a master with no schedule lowers the
master's homes by its own, to 0 and no further; a master at 0 leaves the forecast. The HOPE SF sites
take schedules from their agreements; Treasure Island's phases are marked from its housing plan.

**Mixed phases on one lot** (tier 4, the model's own). Where a phase's affordable and market blocks
share a lot, the phase stays one row and is not affordable: a lot is the assessor's and holds one
phase. Its affordable blocks' homes load as market homes and need no public money: the later phases
of Potrero, 575 homes, and of Sunnydale, 427, on the fixture-era schedules
<!-- refresh: 178b51f5 -->. The build report counts them by site.

<!-- verify after merge: closing-18 -->

**Demolitions by phase.** A phase demolishes the homes its site's plan stages for it, where the plan
gives a count (`demolishes`): Potrero's agreement has Phase 3 demolish 133 homes, Phase 4 (Block J1)
45 and Phase 5 329 before its sub-phases; Sunnydale's 148, 92, 101, 44 and 44 for Phases 2A to 3B,
none for 3C. The counts are tier 1; that a phase's homes still stand before it begins is tier 2. A
count given a phase with sub-phases falls on the first; merged phases add theirs; a phase the records
hold as built carries none, and a later record showing a demolition done sets it to 0. A phase with no
`demolishes` demolishes the existing homes on its lots.

**The parcels the record does not name** are not in the forecast: a parcel of a recorded multi-phase
site with no phase on record, and public land with no listed project. No count: they are what no
record lists.

**The fixture** (`fixture-0`) carries the four cases the engine needs:

| Project               | Homes | Case                                                                                      |
| --------------------- | ----- | ----------------------------------------------------------------------------------------- |
| `PRJ:2026-000012PRJ`  | 24    | City-backed, waiting: $20,000,000 committed, $1,500,000 paid, one bond round lost         |
| `PRJ:2026-000002PRJ`  | 40    | City-backed, awarded: federal and State credits, bond award 2025-04-15                    |
| `AFF:FIXTURE-AFF-OWN` | 50    | a sponsor's own project, entitled                                                         |
| `CASE:2007.0001PRX`   | 130   | a site with an affordable phase; `AFF:FIXTURE-AFF-PHASE` (120 homes) is its site's record |

## The rounds file and the City calls

`pipeline/enrichment/rounds.json` (`RoundsFile`, schema 1, `rounds-schema.ts`), transcribed from the
State's applicant and award lists and the City's call documents. One programme per baseline State
stream and one for the federal credits; a programme's id is the id of the baseline pool it awards. A
round's id is its programme's, the award year and the round's number as the State prints it.

**Counting rules.**

- An application of a round is one the State had before it and decided: awarded, or turned down at
  any step (threshold, eligibility, score, below the funding line). A submission with nothing to
  review and one withdrawn before a decision are not counted.
- A row is awarded when the round's final list awards it, a declined award or a returned allocation
  among them. A round's award list is its final list, waiting-list section included.
- A supplemental allocation (more bond authority for a project awarded earlier) is no application:
  it is in no count and no San Francisco row.
- A round whose award list is not held has `statewide` null, and its San Francisco rows are
  undecided, in no odds.
- An application and its award are tied by the State's number, never by name.
- A round's `awarded` is the day of the meeting that decided it, else the first document that
  announces the awards.
- A limit a notice sets for its own round bounds that round only; the next cap entry restores the
  latest regular round's limit (tier 2).
- Where the held lists and `ctcac-sf-awards.csv` disagree on a 4% award, the build fails, unless a
  ruling enters the case as accepted (98 Franklin, `CA-22-570`).

Section 22 prints, on `2026-11-30-178b51f5` <!-- refresh: 178b51f5 -->: bonds with 4% credits, 16
rounds, 77 San Francisco applications, 73 decided, 38 awarded, 4 undecided; Sustainable Communities,
4 rounds, 14 applications, 10 awarded; the Multifamily Housing Program and Super NOFA, 8 rounds, 24
applications, 10 awarded. Each round's statewide awards and applications are printed beside it.

**City calls** (`cityCalls`): each call's day, dollars on offer, per-home cap, the homes it allows and
its selected sites, each with its record id and the City's money for the site. The calls left out
are listed with the reason (a rehabilitation call, interim-use leases, the 9% queue, bond spending
programmes, rent subsidy).

## The fitted affordable model

`calibration.affordable` (`AffordableModel`, C1), from `fitAffordable` and `fitSiteDraw`
(`pipeline/lib/fzp-cal/affordable-fit.ts`), report section 23. `affordable` and `rounds` are present
together or absent together; without them no public money runs. Values on `2026-11-30-178b51f5`
<!-- refresh: 178b51f5 -->:

| Value                   | Value and provenance                                                                               | Checked against                      |
| ----------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `transitions`           | `filed` (35 spells) and `permitFiled` (30), tier 0; the others read the market's streamlined table | the market's tables                  |
| `closingDays`           | 31 award-to-start lags, median 176 days, tier 0                                                    | the State's start deadline, 222 days |
| `predevelopmentPerHome` | $32,254, tier 0, 45 records, 2016-12 to 2026-05                                                    |                                      |
| `acquisitionPerHome`    | $75,178, tier 0, 10 records, 2016-04 to 2024-01                                                    |                                      |
| `gapPerHome`            | $306,377, tier 0, 44 records, 2021-05 to 2026-05                                                   |                                      |
| `yearsToConstruction`   | 6, tier 1, 2 records                                                                               | the City's "five to seven"           |
| `call`                  | 35 to 258 homes, tier 0                                                                            | 1064 Mission, 258 homes              |
| `siteDraw`              | null: an even draw, tier 4, 5 bought lots in the fit                                               |                                      |
| `own`                   | 0.556 a year, tier 0, 5 buildings of 101, 425, 96, 102 and 202 homes                               |                                      |
| `phaseGap`              | 6 gaps by construction start, median 406 days, tier 0                                              |                                      |

- The stage tables are fitted from the affordable cohort's streamlined spells, a stage only with 30
  spells or more, unweighted. No table is fitted for `permitIssued`: an affordable row draws no time
  there.

<!-- verify after merge: closing-12 -->

- `call.maxHomes` is the largest City-backed new building on record that holds a bond and credit
  award; `call.minHomes` the smallest site a call selected.

<!-- verify after merge: closing-16 -->

- `call.homes` lists the homes of each record a City call selected, ascending: the sizes a call's
  sites take. The sizes are tier 0; that later calls select such sizes is tier 2.
- `siteDraw` is fitted from the lots of call records against the lots a call admits, with at least 30
  bought lots; under 30 it is null. On this build 22 call records stand on 19 lots; 8 bought lots are
  left out as complete, 3 as not hostable and 3 as outside the call's sizes
  <!-- refresh: 178b51f5 -->.

## The State programmes

`calibration.rounds` (`RoundsModel`, C2). A baseline pool a programme names is a round pool: it has no
balance, and its inflows are the record of what the programme pays San Francisco a year. Each
programme's odds are San Francisco's awards over decided applications under the rules in force today;
a programme with fewer than 10 decided takes the statewide share.

| Programme                     | Rounds                                | Odds  | Cap (latest)         | Rides                               |
| ----------------------------- | ------------------------------------- | ----- | -------------------- | ----------------------------------- |
| `federal-tax-credits`         | 2026-12-09, then 8 Apr, 5 Aug, 10 Dec | 36/52 | none from 2025-12-10 | closes; starts within 222 + 90 days |
| `state-tax-credits`           | the bond rounds                       | 3/36  | the bond round's     | with the federal credits            |
| `state-ahsc`                  | 10 Dec each year                      | 10/14 | $35,000,000          |                                     |
| `state-prop-1-2026`           | 18 Sep each year                      | 10/24 | $50,000,000          |                                     |
| `state-mhp-general-fund-2026` | the Proposition 1 rounds              | 0/0   | its programme's      | behind `state-prop-1-2026`          |

Values on `2026-11-30-178b51f5` <!-- refresh: 178b51f5 -->. Leads: 92 days for bonds, 176 for
Sustainable Communities, 132 for the Multifamily Housing Program. The bond odds start from the second
round of 2022 (`rulesFrom`), the first under today's rules. Every programme is tier 2.

- A pool riding **with** another is asked for in the same application and won only with it; its odds
  are the share of the other's San Francisco awards that also carry its money.
- A pool riding **behind** another is a further source of the same programme: it pays when the other
  has nothing on offer and takes its odds. One application wins at most one award from the two.
- `addedState` is the programme a State pool a policy adds is a further source of:
  `state-prop-1-2026`.
- **The settings.** `today-holds` (every multiple 1, the default) and `crunch-2021`, whose bond
  multiple is the record of 2021 to the first round of 2022 over today's odds: 0.137566
  <!-- refresh: 178b51f5 -->, 2 of 21 against 36 of 52. A document picks one ([sim-funding.md](sim-funding.md)).
- The 9% credit has no programme: it funded 175 of 5,835 homes from 2018 to 2025.

## The funding record

`baselineFunding.check.record` (`FundingRecord`, K1), computed in
`pipeline/lib/fzp-cal/funding-record.ts` from the records and the rounds file. The record check holds
a run to it ([finance-engine.md](finance-engine.md), The record check's money lines). On
`2026-11-30-178b51f5` <!-- refresh: 178b51f5 -->:

| Field                        | Value                                                                |
| ---------------------------- | -------------------------------------------------------------------- |
| `awardedHomesPerYear`        | 720.778 homes a year with a bond and credit award, 2018 to 2026      |
| `awardedHomesThreeYearRange` | 444.667 to 897.667                                                   |
| `firstTryShare`              | 43 of 47 awarded projects won on the first application               |
| `ownShare`                   | 926 of 6,487 awarded homes are sponsors' own                         |
| `stateMoneyShare`            | 14 of 42 City-backed awards hold State housing money                 |
| `pipelineHomes`              | 9,421 on 2025-07-01, the City's count, new construction only, tier 1 |
| `monthsSiteToConstruction`   | 21.6 to 60.7 months (10th to 90th percentile)                        |
| `federalHomesPerYear`, range | 729; 473.3 to 836 ([finance-data.md](finance-data.md))               |
| `waitingHomes`               | 3,883 homes in 26 on 2026-05-21; 12,600 in 59 on 2025-12-01          |

<!-- verify after merge: closing-12, closing-13 -->

The design gives both populations of the first try: a hand census of 33 of 55 decided, and the
build's 43 of 47 awarded new-construction projects with a bond award from 2018. The median award is
130 homes over those 47; over every award from 1990 to 2026 it is 94.

## Tests

`pipeline/test/affordable-records/` (joins, loans, applications, the City lists, the fixture's
four cases, the golden), `pipeline/test/fzp-cal/affordable-fit.test.ts`, `funding-record.test.ts`
and the `rounds-*` tests, and `pipeline/test/enrichment/rounds-schema.test.ts`.
