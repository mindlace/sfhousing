# The replay: 2005 to 2025 as a test for an engine

`replay/` starts an engine in the San Francisco of 1 January 2005, gives it the real market month by
month, and scores what it builds by December 2025 against the committed history
([reference-record.md](reference-record.md)). It exists to tell whether a rule is better than the
one before it, for the engine whose rules will be learned from that history. It gates no upload and
no merge. It is outside the dataset version, and nothing in `src/`, `pipeline/` or `reference/`
imports it. The design is `docs/superpowers/specs/2026-12-27-replay-design.html`.

```bash
npx tsx replay/cli.ts run pace-model    # a guess: a few seconds, about 35 the first time
npx tsx replay/cli.ts run today         # today's engine: about 5 minutes and 6 GB
```

`run` prints the report and writes it as text and as data to `scratch/replay/` (not committed).

## What it found

Today's engine, dataset `2026-12-26-aa5f38e3`, run on 28 December 2026 with 100 seeds. It is listed
twice. `today` also starts with 480 projects that had only a Planning case in 2005;
`today-without-cases` does not. Of those 480, 26 became a building with homes in the record, and the
engine builds about 304. **Read the two together:** what holds in only one of them is the
cases' doing.

**It is worse than both guesses** ([below](#the-two-guesses)) on 7 of the 8 pace lines it gives, in
both versions; on the eighth, homes completed, there is no finding. It is worse than both on how
irregular the years are, too. In the table a line is one measure and a cell one figure of it, such as
one year. An honest engine has about 8 cells in 10 inside its range.

| Family       | Inside the runs' range, of cells scored |           | Better, worse, no finding against `record-years` |              |
| ------------ | --------------------------------------- | --------- | ------------------------------------------------ | ------------ |
|              | `today`                                 | without   | `today`                                          | without      |
| Pace         | 68 of 168                               | 59 of 168 | 0, 7, 1                                          | the same     |
| Irregularity | 1 of 9                                  | 1 of 9    | 0, 3, 0                                          | the same     |
| Kinds        | 11 of 43                                | 7 of 43   | 0, 3, 0                                          | the same     |
| Size         | 3 of 17                                 | 4 of 17   | 0, 3, 0                                          | the same     |
| Time         | 0 of 5                                  | 0 of 5    | 0, 1, 0                                          | the same     |
| Endings      | 28 of 90                                | 34 of 90  | 0, 6, 0                                          | the same     |
| Sites        | 2 of 17                                 | 3 of 17   | 1, 3, 0                                          | the same     |
| Affordable   | 87 of 186                               | 79 of 186 | 0, 11, 3                                         | the same [1] |

[1] One line differs each way: affordable homes completed is worse in `today` only, the irregularity
of affordable homes authorised in `today-without-cases` only.

### What a new engine has to do better

The largest misses. All hold in both versions, so they are the engine's own. An engine's figure is
its middle run.

| What                                                        | Record       | `today`      | Without cases |
| ----------------------------------------------------------- | ------------ | ------------ | ------------- |
| **Follow the market.** Homes authorised in 2009; 2010       | 155; 263     | 3,193; 2,879 | 1,932; 2,045  |
| Homes authorised in 2014; 2018                              | 4,933; 5,044 | 2,228; 2,084 | 1,936; 1,936  |
| Swings in homes authorised (1 is chance alone)              | 3.7          | 1.2          | 1.0           |
| How closely a year follows the last (0 is not at all)       | 0.53         | 0.03         | -0.02         |
| **Begin more projects.** Buildings authorised in 2015; 2017 | 173; 170     | 50; 51       | 40; 44        |
| **Build small as well as large.** Buildings with one home   | 42%          | 11%          | 12%           |
| Homes in buildings of 200 or more                           | 37%          | 49%          | 47%           |
| **Be slow.** Permit issued within 6 months of filing        | 7%           | 28%          | 28%           |
| Filed 2020 to 2024, still open after 5 years                | 76%          | 36%          | 36%           |
| **Leave things unfinished.** Stalled                        | 8.0%         | 0.27%        | 0.35%         |
| **Try again.** A new filing within 5 years of an ending     | 15%          | 2.0%         | 0.9%          |
| **Choose other sites.** Built where housing stood           | 47%          | 58%          | 53%           |

Why, where it is known: a project once filed goes on by fixed odds whatever the market does; the
rate of new projects is fitted on 67 starts a year, and the engine's own projects bring about 41
authorised buildings a year where the record has 84; every project finishes or ends; a permit always
follows Planning's approval, and in the record it often comes first.

**What is only the cases' doing.** They bring `today` near the record in homes over all the years,
and raise its years 2006 to 2012. They account for about half of its excess on housing sites, and in
buildings authorised for about two thirds of the excess of 2009 and half of that of 2010 (record 43
and 35, `today` 90 and 82, without them 59 and 56.5). The rest is the engine's.

**It also has to say more.** Today's engine gives nothing for 168 of the 211 cells of `kinds`. The
record has, a year in 2021 to 2025: 224 alterations that add homes, 6 new buildings without homes,
17 demolitions with nothing built after, 5 buildings on combined lots and 5 projects that came to
hold several buildings.

What it does well: how few blocks hold the homes, where it beats `record-years`.

**The total of homes is no sign of skill.** Over the 21 years the record authorised 2,192 buildings
and 55,339 homes; `today` gives 1,419 and 57,213, too few buildings that are too large, and 11,680 of
those homes come from the cases. `today-without-cases` gives 1,123 and 46,018. (Means of the 100
runs, counted from the same runs; the report does not print them.)

### What today's engine is allowed

The report prints all of it under "Concessions". The ones that matter most:

- Its height and use limits, choice of buildings and rates are those of today's law and dataset. The
  value of a home by place is measured on buildings finished since 2015.
- Its public money is today's, moved back 22 years. Unmoved it would have no affordable project.
- It reads the whole market before it starts, one step a year. It has no use for rent, interest, jobs
  or income.
- Its rates of starting, finishing and ending are fitted on the years it is scored on.
- 861 of the 1,095 buildings under way went in. For 199 of the 480 cases (4,347 homes) the start does
  not know the homes on a lot of theirs, and they were taken as none.

## How to read a report

- **Line and cell.** A line is one measure ("Homes authorised, by year"); a cell is one figure of it
  (2009). The first table counts them by family.
- **Record's range.** The history often has rival days for one event. The range is what those days
  could make the figure. Most ranges are a single number.
- **Middle and 80% of runs.** The engine runs 100 times. The range leaves out the lowest and the
  highest tenth.
- **Inside.** The record's range and the 80% range meet. An engine that is honest about what it does
  not know has about 8 cells in 10 inside. Far fewer: it is too sure of itself, or wrong. Nearly all:
  its range is too wide to be of use. Pace and irregularity have too few independent years to judge
  by this.
- **Score.** How far the runs are from the record, in the line's own units (homes a year, or a
  share). 0 is every run on the record. It charges for being off and for being vague, so a wide range
  cannot win by holding everything. (It is the continuous ranked probability score.)
- **Better, worse.** A finding needs two things: a difference of at least half the width of the
  record's range, and more than twice what drawing the 100 runs again would change by chance.
  Otherwise it says **no finding**, which is not "as good as".
- **Missing.** What an engine cannot say is missing and says why. It is never 0. A cell that under
  half the runs have is not scored.
- **No total.** The families measure different things. Do not add them up, here or in a report.

## The measures

Only things with homes count, unless the line says otherwise; endings and demolitions in `kinds` are
of every building. The code is `replay/measures/`.

| Family       | What it holds                                                                                                                                                                                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pace         | Homes and buildings a year: filed for a permit, authorised, work begun, completed, demolished, added by alteration. Completed is the first certificate, or the permit's completion where there is none. Work begun is scored from 2015: before, the record has no day for it                                |
| Irregularity | Variance ratio (how much years differ, over what independent projects of the same sizes would give: 1 is chance alone); how much of that is change from one year to the next (1 when years are unrelated); how closely a year follows the last; the share of homes in the largest 1, 5 and 10% of buildings |
| Kinds        | Counts a year: new buildings with homes, without, and with homes unknown; alterations that add and that remove homes; demolitions with and without a building after; buildings ended; buildings on combined lots; second buildings of a project. And the share stalled                                      |
| Size         | Shares of buildings and of homes by homes in the building (1, 2 to 4, 5 to 9, 10 to 49, 50 to 199, 200 or more), and of buildings by stories                                                                                                                                                                |
| Time         | The share that took the next step within 6, 12, 24, 36 and 60 months: permit filed to issued, authorised to work begun, work begun to certificate. What is still waiting counts as waiting                                                                                                                  |
| Endings      | Of what was filed, and of what was authorised: the share finished, ended and still open after 1, 2, 5 and 10 years, by group of start years                                                                                                                                                                 |
| Sites        | Share of projects on combined lots, by size; what stood there before; lot size; share of homes in the top 1, 5 and 10% of blocks; share of lots with a new filing 1, 2 and 5 years after a building ended                                                                                                   |
| Affordable   | Pace and irregularity again, for buildings at least half affordable and for the rest                                                                                                                                                                                                                        |

**Stalled**: neither finished nor ended five years after it was authorised, or later. **Combined**:
several lots became one site; a change that drops more than 20 lots is a redrawn district and does
not count. **Floor area** has a line in the report and no data: the record has none yet.

## What a good score does not show

- **That the engine can forecast.** It is given the real market. The score says how well its rules
  explain what happened under it.
- **That the rules hold in other years.** Rules learned from 2005 to 2025 are scored on 2005 to 2025.
- **That it decides month by month.** The market refuses a month asked for out of order. It cannot
  stop an engine from reading all 252 months first and then building. **The review of every engine
  must check that it decides each month with what was known that month.**
- **That it reads no answers.** Ids hold real years (`case:2004.0055`, `permit:2004…`), also when the
  start is moved to 1990. They are opaque: no engine may read a date from one.
- **That it builds in the right places.** Limits are today's, so nothing is scored by neighborhood.
- **That it is better, when the difference is small.** 100 runs tell only clear differences apart,
  and the record is one path of a city that could have gone otherwise.

## Rules for learning from the record

1. Learn from every record. No year and no part of the city is set aside.
2. No rule names a date, a place or a project. A law may: it has both. A shock reaches the engine
   through the market, or as an event given to the run and named in its notes.
3. Pace is a result. Learn from what sites and projects did. If a setting was chosen to match yearly
   totals, name it in `setToMatchPace`; the report prints it.
4. Check that a rule is steady: learn it again with a few years left out, in turn. A term that
   changes sign is not a finding.
5. Use the rule learned from everything, not one of those.

## Adding an engine

An engine is one function (`replay/lib/form.ts`):

```ts
run(start: EngineState, market: Market, months: number, seed: number): ReplayedHistory
```

1. Write it in `replay/engines/`. It may import from `replay/`, `reference/lib/`,
   `reference/history/` and a few shared files; only `replay/today/` may import `src/`
   (`replay/boundary.spec.ts`).
2. Return projects made of buildings, alterations, demolitions and Planning cases, each with dated
   events and figures, and each building's `site` (what stood there, lot area, combined or not), from
   `start.day` to the end of the run. Take the years from `start.day`, so that it also runs from 1990.
3. Ask `market.month(at, city)` once a month, in order. `city` is what the run has built so far. The
   recorded market ignores it; a market that answers building can use it later.
4. List in `cannotSay` what it leaves out. Never fill in a 0.
5. Add `notes`: concessions, settings that match pace, events given. Add `reads`: what it takes of the
   start and the market. `sameEveryRun` if it draws nothing at random.
6. Register it in `ENGINES` (`replay/engines/index.ts`), then `run <id> --seeds 5` for a trial.

The same start, market and seed must give the same history.

## The two guesses

Every report compares the engine with both. Each gives a spread, not one number.

- **`record-years`** draws years from the record at random. It knows the record's own sizes, times
  and endings, so there it is enough to come close. Inside: 284 of 344 cells with many records.
- **`pace-model`** gives each year from the year before and the change in home price. It covers pace
  and two irregularity lines. **It is the one to beat on pace.** It beats `record-years` on 7 of the
  12 pace lines, with no finding on the other 5. It is fitted on the years it is scored on, so its
  scores flatter it.

| Mean score, lower is closer      | `today` | Without cases | `record-years` | `pace-model` |
| -------------------------------- | ------- | ------------- | -------------- | ------------ |
| Homes filed                      | 1,650   | 1,720         | 1,267          | 1,220        |
| Buildings filed                  | 60.9    | 76.1          | 38.7           | 31.3         |
| Homes authorised                 | 926     | 988           | 799            | 738          |
| Buildings authorised             | 42.0    | 50.9          | 24.7           | 14.2         |
| Homes completed                  | 810     | 836           | 696            | 652          |
| Buildings completed              | 27.4    | 35.3          | 19.2           | 14.9         |
| Homes demolished                 | 59.7    | 61.1          | 54.1           | 54.1         |
| Buildings demolished             | 10.4    | 9.6           | 7.9            | 8.1          |
| Irregularity of homes authorised | 1.02    | 1.10          | 0.38           | 0.055        |
| Irregularity of homes completed  | 0.92    | 1.00          | 0.42           | 0.090        |

In the pace model a rise in home price goes with more building. That holds whichever years are left
out for homes and buildings authorised, and for buildings filed, begun, completed, demolished and
added. It changes sign for homes filed, begun, completed, demolished and added: for those, do not
build on it. The report prints each term with its range.

## Can the score fail?

`selftest` runs four engines whose faults are known, and `check` runs it before every signoff that
touches the replay or the committed record.

| Engine           | What it is                                          | What must happen                                                      |
| ---------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| `record`         | The history itself                                  | Every cell exact                                                      |
| `shuffled-years` | The history's years in a wrong order                | Fails on pace and on how a year follows the last; right on sizes      |
| `independent`    | Projects of the right sizes, with nothing in common | Right on sizes and the largest buildings; fails on the variance ratio |
| `average-year`   | The same average year each year                     | Never better than a guess on pace                                     |

## 1990 to 2004

`run <engine> --from 1990` runs the city of 2005, its dates moved back 15 years, under the market of
1990 to 2004. It compares the shape of the swings with the Census count of homes permitted, which is
not in the history. The level says nothing: the city is the wrong one. **It is a description of one
stretch of 15 years, with no verdict.** The history itself is only 0.68 in step with the Census (1 is
perfect), so no engine built on it can be expected to do better. The two part most in 2001 and 2002.

| Figure (Census)                                                   | `today`       | Without cases             | `pace-model`  |
| ----------------------------------------------------------------- | ------------- | ------------------------- | ------------- |
| Spread, highest and lowest year (0.49, 1.89, 0.35 of the average) | inside        | inside                    | inside        |
| Follows the year before (0.64)                                    | 0.22, outside | -0.03, outside            | 0.42, outside |
| Year of the low (1994)                                            | 2000, outside | 1999, outside             | 1994, inside  |
| Year of the high (1999)                                           | 1993, outside | 1996, inside a wide range | 2001, inside  |
| Years from low to high (5)                                        | -7, outside   | -3, inside a wide range   | 6, inside     |
| In step with the Census                                           | -0.39         | -0.17                     | 0.20          |

Today's engine puts the high before the low. The cases make that stronger; without them the middle
run still has the high first, but the runs are wide enough to hold the Census.

## The start: the city on 1 January 2005

`replay/data/start/`: 153,686 lots with 359,482 homes, and 23,628 projects under way, 22,644 of them
with only a Planning case. The first tax roll is of 2007, so the start is that roll with the work the
history dates in 2005 and 2006 undone. Each value says whether it is recorded, undone, or carried
back from a later day.

**The start check fails.** `start-check` builds the state of 2007 the same way, adds the history's
work, and compares the homes added by 2015 with the 2015 roll. The bar is a gap of 0.1; the gap is
**0.471** (the roll adds 5,757 homes, the history 3,046). It exits 1.

| Cause, in homes                          | History over the roll | Under the roll |
| ---------------------------------------- | --------------------- | -------------- |
| Finished within a year of a roll         | 932                   | 2,229          |
| Lot changed between the rolls            | 24                    | 188            |
| Roll changed with nothing in the history | 975                   | 2,726          |
| History with nothing in the roll         | 871                   | 188            |
| Sizes differ                             | 57                    | 239            |

Over and under are each about 300 too high: a building on redrawn lots has its homes shared evenly
over them, which cancels in the gap. Most of the largest differences are the roll's faults, not the
history's. The largest 20 lots, read one by one:

| What is wrong                                                     | Lots                                                                 |
| ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| Roll of 2007 has 0 to 9 homes in an old apartment building        | 0330026 (0, then 1,010), 3703004, 0323015, 0306007, 0280009, 0314010 |
| Roll of 2015 shows 0 homes for affordable or other exempt housing | 3508054, 8708109, 0768013                                            |
| Roll counts a building before its certificate                     | 0814020, 8704004, 3543011, 3722257                                   |
| Roll is years late                                                | 0874014                                                              |
| Roll changes a building of homes to commercial, with no work      | 0256017, 0256018                                                     |
| Lots redrawn: homes on another lot, or shared evenly              | 3702053, 8711023                                                     |
| History has no count of homes for the building                    | 0270042                                                              |
| Not settled: roll and history put 260 homes on different lots     | 8705006                                                              |

Smaller ones of the redrawn kind: on 3747019 and 1823051 the history's homes are on the lot that
replaced them (3747331 and 1823055).

What this means for a score: engines are scored against the history, never the roll. But they start
from the roll, so do not trust the homes on a single lot, least of all in an old apartment building
or in affordable housing.

What the start does not know, or has wrong:

- **Homes unknown on 2,992 lots**, and 1,221 lots are not on the roll at all (land exempt from tax).
- **17 old buildings are far too low**: 36 homes on the 2007 roll and 3,226 on that of 2015, in the
  same buildings. (982 of the 3,226 are a false count, on 6577030.)
- **Sizes left out.** A count of homes the floor cannot hold (under 120 sq ft a home) is taken as
  unknown: 10 rows of 2007 with 8,762 homes. So are 8 lots shown with more than 80 stories.
- **Sizes from the future.** 422 buildings under way (4,192 homes) had no size by the day and carry
  the one permitted later. 10 have none.
- **70 buildings under way (1,792 homes) name no lot.** An engine cannot place them.
- **At most 70 lots (780 homes) are finished on the roll and open in the history**, for ever or for
  years. They stand and are under way at once. A lead for the record: completions it lacks.
- **Blocks 8719B, C and D** are not linked to the lot they were split from (8719006).
- **0941029** reads 1 home where 2 stood; **0336014B** reads 2 where the roll has 49, since its
  permit's net change contradicts its own before and after.
- **Limits are today's**, for height and for use.
- **Many projects under way are dead.** 17,411 had no event in five years (`quiet`). Of 17,236 quiet
  projects with only a Planning case, none became a building with homes. Of those not quiet, 38 of
  1,104 with homes did (3,204 homes), and 21 of 4,298 whose case says 0 homes (3,177 homes): **a 0 on
  a case does not mean no homes.**

## The market

Each month an engine sees, of each series, the last period that was over by then, in 2025 dollars.
The count of homes permitted in the city is kept apart and no engine sees it. Every series is a
federal one in the public domain, but for the rents (figures read from City reports) and the
construction cost.

| Series                        | From | Known weakness                                                                                                                                                                                                                          |
| ----------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asking rent                   | 1980 | Read by hand from the City's housing reports (`replay/hand/asking-rent.json`: figures only). The City changed its source in 1994, 1995, 2005 and 2021. **The jump of 39% from 2013 to 2014 is unexplained** and marked "possible break" |
| Construction cost             | 1980 | The weakest. 2005 to 2023 is the City Controller's index, read from a chart (`pipeline/enrichment/market.json`). **Before 2005 and after 2023 it is extended** by the Census price of a new house, a national figure                    |
| Rent paid by tenants          | 1980 | Mostly sitting tenants; the metro area                                                                                                                                                                                                  |
| Home price, county and metro  | 1980 | County by year, metro division by quarter                                                                                                                                                                                               |
| Ten-year interest rate        | 1980 | As published, not adjusted for inflation                                                                                                                                                                                                |
| Jobs                          | 1990 | The metro division, not the city                                                                                                                                                                                                        |
| Household income              | 1989 | None for 1990 to 1992, 1994 and 1996                                                                                                                                                                                                    |
| Other eight Bay Area counties | 1980 | Home prices from 1980; jobs and homes permitted from 1990                                                                                                                                                                               |

- Values are as published today. A figure later revised is seen revised.
- Consumer prices come every other month, and there is none for October 2025.
- The State's construction cost index (DGS) states no terms of use. The market does not use it and
  none of its values is committed.

## The record's weaknesses

- It infers no endings: a project nobody closed stays open.
- Work begun has a day only from late 2014.
- Alterations that add homes are known from 2005. In years before, a 0 is not a 0.
- It has no floor area, and past height and use limits are not held.

## The files

| Folder or file                             | Holds                                                       | Stale when                                                                                                 | Renew with                     |
| ------------------------------------------ | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `replay/sources.json`, `sources.lock.json` | The replay's own sources and the hashes of what was fetched | A source is added or should be newer                                                                       | `fetch`                        |
| `replay/data/lots/`                        | Lots, their changes, the rolls of 2007 and 2015, sites      | The history changes, a source's lock changes, or `replay/lots/`, `lib/form.ts`, `lib/days.ts` and the like | `lots` (needs the raw cache)   |
| `replay/data/start/`                       | The state of 1 January 2005                                 | The history, `replay/data/lots/`, or the code that builds it gives another result                          | `start`                        |
| `replay/data/market/`                      | The series                                                  | A source's lock, the asking rents, the cost index or `replay/market/` changes                              | `market` (needs the raw cache) |

After a change to the history run `lots`, then `start`, and commit both. `check` says which file is
stale and what to run; signoff runs it (`replay:check`). The record as read, and the guesses, are
kept in the shared cache under a key of what they are made from, and renew themselves. The raw files
(5.2 GB) are in the shared raw cache only, not in the R2 archive. The assessor's roll is open data
(PDDL).

## Commands

All are `npx tsx replay/cli.ts <command>`. Exit 0: ran. 1: failed. 2: could not run.

| Command                                           | Does                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `run <name> [--from 1990] [--seeds <n>] [--json]` | Runs an engine or a guess and reports. Names: `today`, `today-without-cases`, `record-years`, `pace-model`, and the four of `selftest`. Exit 0 whatever the score. `--seeds` for a trial, kept in its own file. `--json` prints the data. `record-years` and `record` cannot run from 1990 |
| `run today --dataset <folder>` or `--version <v>` | The same with another dataset, also for `today-without-cases`. The default is the tree's version, read from staging                                                                                                                                                                        |
| `check`                                           | Every committed file is current, and the self-test passes. About 40 seconds. A signoff step                                                                                                                                                                                                |
| `selftest`                                        | The four engines with known faults. About 40 seconds                                                                                                                                                                                                                                       |
| `start-check`                                     | The start check above, with its largest 20 lots. Exit 1 past the bar, as now                                                                                                                                                                                                               |
| `record`                                          | How many projects and things the record holds                                                                                                                                                                                                                                              |
| `measures`                                        | Every measure of the record, with its range and the records behind it                                                                                                                                                                                                                      |
| `fetch [<id>...]`                                 | Fetches the sources, or those named, into the shared raw cache                                                                                                                                                                                                                             |
| `lots`, `market`                                  | Write their folder of `replay/data/`                                                                                                                                                                                                                                                       |
| `start [--year <y>]`                              | Writes `replay/data/start/`; for a later year it only prints the counts                                                                                                                                                                                                                    |

Run the two engines of today through the test queue: `npx chreode run -- npx tsx replay/cli.ts run today`.
