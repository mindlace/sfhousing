# The model: what it claims and how far it is from the record

This page is the standing statement of the simulation's state. It does not describe mechanisms;
the pages under `docs/dev/` do. It says what the model is for, how we know whether it is right,
where it departs from the record, and what to work on next. Figures are from dataset
`2026-12-04-fd00b53d` at main `e8a10057` unless a line says otherwise.

## What the simulation is for

A simulation of housing in San Francisco: what gets built, where, when and at what rents, under
the City's zoning, permitting and public money, from real records. A user changes a policy and
reads the homes it adds. The claim behind every number shown is "this is what the records say
would happen".

## How it works, in one screen

One world, one seed, 480 months from the dataset's date. Each month, in order
(`src/lib/sim/world/world.ts:711-830`):

1. A policy change replans free lots and re-anchors projects in flight.
2. Public money arrives.
3. Projects whose stage is due advance, exit or change size. Entering construction demolishes
   what stood on the lot. Completion ends the project.
4. Car ownership steps.
5. The money month: the City buys sites and commits, rounds are drawn. This is the only place an
   affordable project starts.
6. Market starts: a lot whose time has come picks a building among those the rules allow, by
   value over cost, takes a permitting route and enters its first stage.

A market start is not a monthly coin: one draw per lot is turned into a start month through the
fitted odds. An affordable project is loaded from the record, bought at the City's yearly site
call, or arrives as a sponsor's own; it applies to State rounds, takes a City commitment in ready
order, wins or loses one bond draw, then builds. It never drops out
([finance-engine.md](dev/finance-engine.md)).

## How we know it is right

Mostly we do not. Three reports compare dated simulated outcomes with a dated record: the
start-model hold-out, the car back-cast and, for the whole city, the replay
([replay.md](dev/replay.md)). No gate does.

| Check                  | Compares                                                          | Kind                       | Result today                                                       |
| ---------------------- | ----------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| Record check (gate)    | The simulated next decade with the recorded last decade, one seed | In-sample shape matching   | 15 pass, 11 accepted misses, 91 lines printed and judged by nobody |
| Effect audit (gate)    | A policy run with the current-law run                             | Self-consistency           | 658 flags: 1 answered with evidence, 657 closed as stated limits   |
| Reach check (gate)     | Each policy with the game's goal                                  | Game rule, not evidence    | not run for this page; passed at the last upload                   |
| Start-model hold-out   | Fit to 2022, predict 2023 to 2025                                 | Out of sample, report only | 206 predicted, 125 recorded ([market.md](dev/market.md):172)       |
| Car back-cast          | Car model from 2000 on recorded inputs with each ACS release      | Out of sample, report only | 31.9% predicted, 30.2% recorded ([cars.md](dev/cars.md))           |
| Replay, 2005 to 2025   | Today's engine started in 2005 with the history, 100 seeds        | In-sample, report only     | worse than both simple guesses on 7 of 8 pace lines (2026-12-28)   |
| Goldens, rules 1 to 22 | The engine with its own stored runs                               | Regression                 | pass                                                               |

The two gates stay green by lengthening lists: the accepted misses went 10, 9, 11 and the audit
verdicts 188 to 658 across three commits. On other seeds the record check passes on 2 of 12
(verifiable-sim run records, `surveys/record-seeds.md`).

The start-model hold-out is the one test of housing production on years it was not fitted on, and it
fails by 65%. `market.today` is then fitted on the same three years, which closes the gap by
construction.

The replay of 28 December 2026 (dataset `2026-12-26-aa5f38e3`), without and with the Planning cases
open in 2005: 59 and 68 of 168 pace cells hold the record inside 80% of the runs. On pace it is worse
than drawing the record's years at random, and worse than last year's pace with the change in home
price, on 7 of the 8 lines it gives; no finding on homes completed. Its homes do not fall with the
market: about 1,900 or 3,200 authorised in 2009, where the record has 155.

## Where the model departs from the record

Ranked by how much of the forecast rests on each. "Gated" means a check can fail on it today.

### Market-rate development (most homes)

| Gap                                                                                                                                                    | Model       | Record or outside estimate | Gated    | Source                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | -------------------------- | -------- | ------------------------------------------------------------- |
| The zoning plan's effect by December 2045                                                                                                              | 1,217 homes | 8,504 to 14,646            | no       | [policy-effects.md](dev/policy-effects.md):126                |
| Starts in a held-out period (2023 to 2025)                                                                                                             | 206         | 125                        | no       | [market.md](dev/market.md):172                                |
| The forecast's level: homes by 2066 under the default outlook against today's prices holding                                                           | 112,289     | 80,390 (other outlook)     | no       | [outlook.md](dev/outlook.md):170                              |
| Built height over the limit, above 12 stories (mean)                                                                                                   | 0.52        | 0.91                       | accepted | record check, 2026-12-08                                      |
| Starts above 20 stories in ten years                                                                                                                   | 0           | 15                         | no       | record check report lines                                     |
| Type I share at 5 to 7 stories                                                                                                                         | 0.06        | 0.51                       | no       | record check report lines                                     |
| An 80-story cap against a 40-story cap                                                                                                                 | fewer homes | no record                  | no       | `scripts/cap-measure.ts`                                      |
| Homes completed 2020 to 2025 in the records the stage tables are fitted on, against the City's Housing Production rows (2023 alone: 546 against 2,033) | 14,179      | 17,166                     | no       | measured 2026-12-08; `pipeline/project-records/stages.ts`:170 |

Not modelled at all: homes built never move prices or costs; construction time does not rise with
height; a project loaded from the record never sees a later zoning change.

### Public money (affordable homes)

| Gap                                                     | Model                 | Record    | Gated | Source                                         |
| ------------------------------------------------------- | --------------------- | --------- | ----- | ---------------------------------------------- |
| The City's pipeline of affordable homes                 | 2,456                 | 9,421     | no    | [finance-engine.md](dev/finance-engine.md):302 |
| Sponsors' own share of homes awarded                    | 0                     | 0.143     | no    | [finance-engine.md](dev/finance-engine.md):300 |
| Award to construction                                   | 824 days              | 222 days  | no    | record check report lines                      |
| More money building fewer homes                         | 651 drops on 92 edges | no record | no    | [policy-effects.md](dev/policy-effects.md):86  |
| Homes awarded a year, 2027 to 2029 (the one gated line) | 584                   | 671 ± 227 | yes   | record check, 2026-12-08                       |

Three properties of the rules sit behind these:

- State and federal rounds have no budget. Each application is one draw at the recorded odds, so
  awarded dollars are an output, and added money becomes odds by a rule with no record behind it.
- The City's part of a home has three values: $306,377 sizes the site call, $418,417 is
  committed, $300,027 is in the presets. 66 of 160 commitments are later settled down.
- The yearly site call, the ready-order commitment and the State-cap exclusion are thresholds on
  the calendar. The three classes of accepted audit flags are these rules meeting each other on
  one seed, not three defects.

The verifiable-sim design found nine of fourteen money rules contradicted by the record. Its
record research (`docs/superpowers/design/2026-12-05-1342-verifiable-sim.html` on branch
`superconductor/verifiable-sim`, "What the record shows") is the starting point for any rewrite.

## What is assumed

Counted from the code on 2026-12-08. The classes map to the evidence tiers in a rough way: fitted
is tier 0 to 2, cited is tier 1 or 3, assumed is tier 4.

| Area                                     | Parameters | Fitted to records | Cited | Assumed | Other |
| ---------------------------------------- | ---------- | ----------------- | ----- | ------- | ----- |
| Market-rate development and construction | 161        | 33                | 35    | 87      | 6     |
| Public money                             | 161        | 27                | 46    | 85      | 3     |

The numbers are well sourced. The rules are not: most assumed entries are rules (who is served
first, what happens when money is short, how value grows), not quantities.

## Questions answered more than once

Each row was decided differently by successive designs between 2026-11-09 and 2026-12-05; the
count includes the unmerged 12-05 design. A new design does not reopen one without a back-cast
number that says why.

| Question                                      | Answer on main                                 | Times decided | Rests on a record |
| --------------------------------------------- | ---------------------------------------------- | ------------- | ----------------- |
| How is uncertainty shown?                     | One world, seed 1, no band                     | 5             | no                |
| What starts an affordable project?            | Record, site call or sponsor's own             | 5             | partly            |
| How does State and federal money bind?        | A draw per application, no budget              | 5             | odds only         |
| In what order does City money reach projects? | Earliest ready first, all or nothing           | 4             | no                |
| Must more money build more homes?             | No                                             | 4             | no                |
| What is done with a perverse effect?          | Accepted as a stated limit                     | 4             | no                |
| How does a start pick its size?               | Choice among allowed buildings on value ÷ cost | 3             | fitted            |

## What makes a change expensive

- Start odds are computed twice; one copy has no reader but is the documented contract
  (`src/lib/sim/world/input/build.ts:470-581`, `rates.ts:39-70`).
- Each kind of policy reaches the engine by its own path: zoning, permitting, money, market and
  parking each differ. There is no single seam for a new lever.
- Small rules are copied: the option-to-prototype map in five files, pricing in three, inflow
  arithmetic in five.
- A change to the choice rule forces a refit chain: start features, start fit, today's residual,
  the slope, parking. Price anchors are hashed into the dataset version.
- Performance shortcuts (memos, skip bounds, the frame hash) live inside the functions that state
  the model.

## Next: the record, then the back-cast

The histories the stage tables are fitted on are not yet a record to score against (measured
2026-12-11): the yearly gaps against the City's completions sum to 5,890 homes over 2015 to 2025,
79 histories (6,009 homes) have permit days moved onto a late entitlement day, and nothing dates a
construction start independently. So the record came before the score. The design of the first
slice is `docs/superpowers/specs/2026-12-11-reference-record-design.html`.

The record leads and the engine follows: nothing in the record is shaped by today's engine.

1. The reference record, a product of its own: evidence (every dated claim from every source,
   nothing chosen or repaired); a synthesized history derived from it in its own vocabulary, each
   value traceable to source rows; a `/history` page that replays it on the map; and a catalogue
   of the observables it supports, with the record's own range. The dataset does not change.
   All are built: see [dev/reference-record.md](dev/reference-record.md),
   [dev/history-page.md](dev/history-page.md) and, for the observables as measures,
   [dev/replay.md](dev/replay.md). Images date starts apart from the record:
   of 18 finished buildings, the first inspection falls inside the image range for 3, outside for
   2; the authorised day for 10 and 4 (the rest have no day or too wide a range).
2. Past states: the 41 archived quarterly pipeline snapshots, 2012 to mid-2022, as evidence.
3. Today's engine measured: done, by the replay. What a new engine has to do better, from the
   largest misses, is in [dev/replay.md](dev/replay.md).
4. The engine reworked or rebuilt toward the observables, with the history as the baseline. The
   dataset build then takes the record as a locked input and its record-making is backed out.
5. Other places' records where San Francisco stays thin: time to build larger buildings, the
   effect of height, and when projects drop out.

What stands in the way of more: the build writes one input dated today and one calibration fitted
through today. The past exists in the build cache (lot panel, histories, price indices) and is not
shipped. Past heights and use districts do not exist, so the whole-city replay runs with today's
height and use limits and scores nothing by place.

## Where the detail is

- Mechanisms as built: the 54 pages under `docs/dev/`, indexed in `CLAUDE.md`.
- Evidence tiers: 0 a dated record per project, 1 an agency's own total or stated rule, 2 an
  inference with its method, 3 literature, 4 the model's own.
- Every line the record check defines, every accepted miss and every stated limit: the
  verifiable-sim run records, `surveys/undone-repo.md` and `surveys/mech-*.md`, under
  `~/.supersonic/superconductor/-Users-mindlace-Projects-sfhousing/verifiable-sim/`.

## Keeping this page

A slice that moves a number in the tables above changes this page in the same commit. The page
stays under 200 lines. It never gains a section per mechanism.
