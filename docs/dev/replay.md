# The replay: 2005 to 2025 as a test for an engine

`replay/` starts an engine in the San Francisco of 1 January 2005, gives it the real market month by
month, and scores what it builds by December 2025 against the committed history
([reference-record.md](reference-record.md)). It exists to tell whether a rule is better than the
one before it, for the engine whose rules will be learned from that history. The score gates no
upload and no merge. The replay is outside the dataset version, and nothing in `src/`, `pipeline/`
or `reference/` imports it. The design is `docs/superpowers/specs/2026-12-27-replay-design.html`;
floor by use, the market's offices, jobs, vacant homes and sales, and the office limit are designed
in `docs/superpowers/specs/2026-12-28-all-construction-record-design.html`.

```bash
npx tsx replay/cli.ts run pace-model    # a guess: about 13 seconds, 100 the first time
npx tsx replay/cli.ts run today         # today's engine: about 5 minutes and 6 GB
```

`run` prints the report and writes it as text and as data to `scratch/replay/` (not committed).

## What it found

Today's engine, dataset `2026-12-30-6c2c4397`, run on 31 December 2026 with 100 seeds. It is listed
twice. `today` also starts with 480 projects that had only a Planning case in 2005;
`today-without-cases` does not. The engine puts up about 305 buildings from those 480. In the record
all 22,644 projects of that kind gave 106. **Read the two together:** what holds in only one of them
is the cases' doing.

**It is worse than both guesses** ([below](#the-two-guesses)) on all 8 pace lines it gives, in both
versions. It is worse than both on how irregular the years are, too. And it says nothing of work
space: every line of the family `work` is missing. In the table a line is one measure and a cell one
figure of it, such as one year. An honest engine has about 8 cells in 10 inside its range.

| Family       | Inside the runs' range, of cells scored |           | Better, worse, no finding against `record-years` |
| ------------ | --------------------------------------- | --------- | ------------------------------------------------ |
|              | `today`                                 | without   | both versions                                    |
| Pace         | 68 of 168                               | 59 of 168 | 0, 8, 0                                          |
| Irregularity | 1 of 9                                  | 1 of 9    | 0, 3, 0                                          |
| Kinds        | 12 of 43                                | 10 of 43  | 0, 2, 1                                          |
| Size         | 3 of 17                                 | 4 of 17   | 0, 3, 0                                          |
| Time         | 0 of 5                                  | 0 of 5    | 0, 1, 0                                          |
| Endings      | 28 of 90                                | 34 of 90  | 0, 6, 0                                          |
| Sites        | 2 of 17                                 | 3 of 17   | 1, 3, 0                                          |
| Affordable   | 87 of 186                               | 79 of 186 | 0, 12, 2                                         |
| Work         | missing                                 | missing   | none compared                                    |

### What a new engine has to do better

The largest misses. All hold in both versions, so they are not the cases' doing. An engine's figure
is its middle run.

| What                                                        | Record       | `today`      | Without cases |
| ----------------------------------------------------------- | ------------ | ------------ | ------------- |
| **Follow the market.** Homes authorised in 2009; 2010       | 155; 263     | 3,193; 2,879 | 1,932; 2,045  |
| Homes authorised in 2014; 2018                              | 4,933; 5,044 | 2,229; 2,084 | 1,936; 1,936  |
| Swings in homes authorised (1 is chance alone)              | 3.7          | 1.2          | 1.0           |
| How closely a year follows the last (0 is not at all)       | 0.53         | 0.03         | -0.02         |
| **Begin more projects.** Buildings authorised in 2015; 2017 | 173; 170     | 50; 51       | 40; 44        |
| **Build small as well as large.** Buildings with one home   | 42%          | 11%          | 12%           |
| Homes in buildings of 200 or more                           | 37%          | 49%          | 47%           |
| **Be slow.** Permit issued within 6 months of filing        | 7%           | 28%          | 28%           |
| Filed 2020 to 2024, still open after 5 years [1]            | 76%          | 36%          | 36%           |
| **Leave things unfinished.** Stalled [1]                    | 8.0%         | 0.27%        | 0.35%         |
| **Try again.** A new filing within 5 years of an ending     | 15%          | 2.0%         | 0.9%          |
| **Choose other sites.** Built where housing stood           | 47%          | 58%          | 53%           |

[1] Part of this is the record's: it infers no endings, so a project that nobody closed stays open
in it. **Do not build an engine to copy that.**

Why, where it is known:

- **Follow the market.** A project once filed goes on by fixed odds, whatever the market does.
- **Begin more projects.** The record authorised 104 buildings a year, 84 of them from projects
  begun after the start. The engine's own projects bring 41. Its rate of new projects is fitted on
  the filings of 2007 to 2025 and is too low.
- **Build small.** Its choice among buildings is of today.
- **Be slow.** Most of the miss is a shorter wait. The rest is the order of steps: in the engine a
  permit always follows Planning's approval, in the record it often comes first.
- **Leave things unfinished.** In time every project of the engine finishes or ends.
- **Try again.** A lot where a building ended is no likelier than another to be built on.

Both versions share the start, the way it is put into the engine's form, and the record. A miss in
both can come from one of those too.

**What is only the cases' doing.** With them the engine has more than a fifth more homes filed in
2005 to 2011, authorised in 2005 to 2013 and completed in 2007 to 2016, and over all the years. They
account for about half of its excess on housing sites, and in buildings authorised for about two
thirds of the excess of 2009 and half of that of 2010 (record 43 and 35, `today` 90 and 82, without
them 59 and 56.5).

**It also has to say more.** Today's engine gives nothing for 168 of the 211 cells of `kinds`. The
record has, a year in 2021 to 2025: 224 alterations that add homes and 5 that remove them, 6 new
buildings without homes and 6 whose homes are not known, 32 demolitions with a building after and 17
without, 5 buildings on combined lots, and 5 projects that came to hold several buildings. And it
gives nothing for the 936 cells of `work`: the record has 22.3 million square feet of work space
authorised over the 21 years, beside 53.7 million of housing.

What it does well: how much of the housing goes to few blocks. There it beats `record-years`.

### The totals are no sign of skill

A run can have the right total with every year, size and place wrong. Over the 21 years, each figure
its own middle run (a report has them under "Totals"):

| 2005 to 2025                                       | Record | `today` | Without cases |
| -------------------------------------------------- | ------ | ------- | ------------- |
| Buildings authorised                               | 2,192  | 1,418   | 1,123         |
| of projects with a building under way at the start | 330    | 264     | 264           |
| of projects with only a Planning case then         | 106    | 305     | 0             |
| of projects begun later                            | 1,756  | 853     | 860           |
| Homes authorised                                   | 55,339 | 56,159  | 44,877        |
| Buildings completed                                | 1,980  | 1,521   | 1,261         |
| Homes completed                                    | 51,877 | 51,856  | 41,568        |

`today` has the homes of the record in too few buildings that are too large, and 11,754 of the homes
it authorises come from the cases.

### What today's engine is allowed

The report prints all of it under "Concessions". The ones that matter most:

- Its height and use limits, choice of buildings and rates are those of today's law and dataset. The
  value of a home by place is measured on buildings finished since 2015.
- Its public money is today's, moved back to the start. Unmoved it would have no affordable project.
- It reads the whole market before it starts, one step a year. It has no use for rent, interest,
  jobs or income.
- Its rates of starting, finishing and ending are fitted on the years it is scored on.
- 861 of the 1,095 buildings under way went in. For 199 of the 480 cases (4,347 homes) the start
  does not know the homes on a lot of theirs, and they were taken as none.

## How to read a report

- **Line and cell.** A line is one measure ("Homes authorised, by year"); a cell is one figure of it
  (2009). The first table counts them by family.
- **Record's range.** The history often has rival days for one event. The range is what those days
  could make the figure, and for floor also what its sizes may be off by. Most ranges of homes are a
  single number; those of floor are wide ([below](#floor-by-use)).
- **Middle and 80% of runs.** The engine runs 100 times. The range leaves out the lowest and the
  highest tenth.
- **Inside.** The record's range and the 80% range meet. An engine that is honest about what it does
  not know has about 8 cells in 10 inside. Far fewer: it is too sure of itself, or wrong. Nearly
  all: its range is too wide to be of use. Pace and irregularity have too few independent years to
  judge by this, and work space has too few large buildings, whose sizes are not surely known.
- **Score.** How far the runs are from the record, in the line's own units (homes a year, or a
  share). 0 is every run on the record. It charges for being off and for being vague, so a wide
  range cannot win by holding everything. (It is the continuous ranked probability score.)
- **Better, worse.** A finding needs the same answer with the record at its figure, with every cell
  at the low end of its range and with every cell at the high end, each time by more than twice what
  drawing the 100 runs again would change by chance there. Otherwise it says **no finding**, which
  is not "as good as". An engine held to itself on other seeds gets a finding on at most 4 of 55
  lines of homes and 2 of 81 of work. That shows only that chance between runs is not taken for a
  finding.
- **On work space "no finding" says little.** The rule can seldom show a better engine there, not
  even a perfect one. An engine that gives the record's own values is better than `record-years` on
  55 of 55 lines of homes, but on 37 of 81 of work space (on the sizes of key `31b4422d2eba4c1a`),
  and `work/added-all` and `work/demolished-all` are among the rest. Read an engine there by its own
  score beside the guess's as well ([why](#what-a-good-score-does-not-show)).
- **Missing.** What an engine cannot say is missing and says why. It is never 0. A cell that under
  half the runs have is not scored.
- **`n`, `with no size`, `estimated`.** How many buildings, jobs or approvals are behind the
  record's figure; how many of those lack a size for some of what the line counts, a part that is
  not in the figure but in its high; and how many have a size that is an estimate. `k` is thousands
  of square feet.
- **Totals.** Near the end a report sets the engine's totals over the years beside the record's.
  They are printed to be looked up, and say nothing of skill.
- **No total.** The families measure different things. Do not add them up, here or in a report.

## The measures

Only things with homes count, unless the line says otherwise; demolitions in `kinds` are of every
building, and `work` is of all buildings. The code is `replay/measures/`.

| Family       | What it holds                                                                                                                                                                                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pace         | Homes and buildings a year: filed for a permit, authorised, work begun, completed, demolished, added by alteration. Completed is the first certificate, or the permit's completion where there is none. Work begun is scored from 2015: before, the record has no day for it                                |
| Irregularity | Variance ratio (how much years differ, over what independent projects of the same sizes would give: 1 is chance alone); how much of that is change from one year to the next (1 when years are unrelated); how closely a year follows the last; the share of homes in the largest 1, 5 and 10% of buildings |
| Kinds        | Counts a year: new buildings with homes, without, and with homes unknown; alterations that add and that remove homes; demolitions with and without a building after; buildings with homes that ended; buildings on combined lots; second buildings of a project. And the share stalled                      |
| Size         | Shares of buildings and of homes by homes in the building (1, 2 to 4, 5 to 9, 10 to 49, 50 to 199, 200 or more), and of buildings by stories                                                                                                                                                                |
| Time         | The share that took the next step within 6, 12, 24, 36 and 60 months: permit filed to issued, authorised to work begun, work begun to certificate. What is still waiting counts as waiting                                                                                                                  |
| Endings      | Of what was filed, and of what was authorised: the share finished, ended and still open after 1, 2, 5 and 10 years, by group of start years                                                                                                                                                                 |
| Sites        | Share of projects on combined lots, by size; what stood there before; lot size; share of homes in the top 1, 5 and 10% of blocks; of the buildings that ended, the share on whose lots a permit was filed within 1, 2 and 5 years for another building with homes                                           |
| Affordable   | Homes and buildings authorised and completed by year, and the irregularity lines, for buildings at least half affordable and for the rest                                                                                                                                                                   |
| Work         | Floor by use, jobs on standing buildings, buildings that mix uses, the lives of buildings without homes, and office approvals: set out [below](#work-space)                                                                                                                                                 |

**Stalled**: of the buildings authorised five years or more before the last day watched, those
neither finished nor ended by that last day. A building finished in its eighth year is not stalled.
**Combined**: several lots became one site; a change that drops more than 20 lots is a redrawn
district and does not count.

### Work space

The family `work` has 83 lines, in square feet unless they are counts or shares. **Work space** is
offices, shops, hotels, industrial, medical and institutional space together. Housing has lines of
its own here, and so has `unknown`, floor whose use nobody could tell: it is never shared out among
the others, and "all" leaves it out. Hotels, medical and institutional space have too few buildings
to read by the year, so they go by group of years (2005 to 2009, 2010 to 2014, 2015 to 2019, 2020 to
2025), as square feet a year.

| Lines                                                                                                                                             | By                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Floor of each use, and all work space: authorised, completed, demolished, and added to standing buildings                                         | Year, or group of years     |
| Buildings that hold a use other than housing, authorised, completed and demolished; jobs that add floor                                           | Year                        |
| Floor moved into and out of each use; offices made into homes                                                                                     | Group of years              |
| Garages and storage made into homes, in square feet; jobs that change a use otherwise, as a count                                                 | Year                        |
| Of buildings with homes: the share that hold another use, and the share of their floor in other uses                                              | Homes in the building       |
| Buildings without homes by size; the share of work space in the largest 1, 5 and 10% of the buildings that hold any                               | Size                        |
| Irregularity of offices and of all work space, authorised and completed                                                                           | The three figures of homes  |
| What stood on the site of a building without homes, by buildings and by floor; the share of the work space demolished whose place homes took      | Earlier use; group of years |
| Buildings without homes: the three waits and the six lines of endings, as for homes. The last wait goes on to the finish, not the certificate [2] | Months or years since       |
| Offices approved under the yearly limit; the share of that space built, given back, and given back for homes                                      | Year; years since, by group |

[2] Of 293 such buildings finished in 2005 to 2025, 5 have a certificate. Like the wait of homes, it
reads from 2015 on, on 115 buildings.

What the record has, 2005 to 2025, in million square feet:

| Use           | Authorised | Completed | Added | Demolished |
| ------------- | ---------- | --------- | ----- | ---------- |
| Housing       | 53.7       | 49.4      | 5.0   | 0.7        |
| All work      | 22.3       | 19.3      | 1.4   | 5.0        |
| Offices       | 11.9       | 10.4      | 0.5   | 1.1        |
| Institutional | 3.4        | 3.1       | 0.6   | 1.1        |
| Shops         | 3.1        | 2.8       | 0.2   | 1.1        |
| Hotels        | 1.6        | 1.2       | 0.03  | 0.05       |
| Industrial    | 1.5        | 1.1       | 0.1   | 1.7        |
| Medical       | 0.8        | 0.7       | 0.01  | 0.001      |
| Unknown       | 5.0        | 6.7       | 2.2   | 0.9        |

These leave out what has no size, so they are low. What counts and how a range is made is under
[Floor by use](#floor-by-use).

## What a good score does not show

- **That the engine can forecast.** It is given the real market. The score says how well its rules
  explain what happened under it.
- **That the rules hold in other years.** Rules learned from 2005 to 2025 are scored on 2005
  to 2025.
- **That it decides month by month.** The market refuses a month asked for out of order. It cannot
  stop an engine from reading all 252 months first and then building. **The review of every engine
  must check that it decides each month with what was known that month.**
- **That it reads no answers.** An id holds the real year of its filing, and what the start does not
  know of a lot is an answer too. No engine may read either
  ([rules](#rules-for-learning-from-the-record) 3 to 6).
- **That it builds in the right places.** Limits are today's, so nothing is scored by neighborhood.
- **That it has the floor of a year right.** The record's range for one year is, in the middle year,
  0.35 of the figure for housing authorised, 0.72 for all work space and 0.92 for offices. Most of
  it lies above, for buildings with no size. An engine may be far off and still be inside. Offices
  authorised in 2016 are 632,000 square feet, with a range from 503,000 to 1,960,000, since floor of
  unknown use may be offices in each building that names them. Such a year tells little of an
  engine.
- **That it knows how irregular work space is.** Independent buildings of the record's sizes give a
  variance ratio of 0.63 to 1.37 for all work space authorised, where the record has 1.41 but may
  have 1.10 to 2.98, and of 0.64 to 1.39 completed, where it has 1.63 but may have 1.20 to 3.02. So
  neither ratio can tell a good rule from chance. (Measured, like the two counts of lines below, on
  the sizes of key `31b4422d2eba4c1a`.)
- **That an engine with no finding on work space is no better.** The record is tried with all its
  cells high at once and all low at once, the furthest off it can be. On 44 of the 81 lines that
  hides even an engine that is right. The other way round, a finding can fail at a mix of high and
  low cells: none on homes does. On work space 20 of 105 can, and 5 of them do in more than 5% of
  random draws: `into-retail`, `out-of-retail`, `out-of-industrial` and `into-institutional` of
  `shuffled-years`, and `completed-institutional` of `average-year`, each a line of four cells.
- **That garages became as much housing as it says.** 2,242 of the 3,303 jobs have an estimated
  size.
- **That it has changes of use right.** Three in four moves into a use have no size (1,146 of
  1,536), and 30 of the 69 offices made into homes have none. The count of such jobs, 1,758, may
  truly be a fifth lower or three fifths higher.
- **That it is better, when the difference is small.** 100 runs tell only clear differences apart,
  and the record is one path of a city that could have gone otherwise.

## Rules for learning from the record

Before you learn from it, read what the start
[does not know or has wrong](#what-the-start-does-not-know-or-has-wrong) and
[the record's weaknesses](#the-records-weaknesses).

1. Learn from every record. No year and no part of the city is set aside.
2. No rule names a date, a place or a project. A law may: it has both. A shock reaches the engine
   through the market, or as an event given to the run and named in its notes.
3. **No rule uses "unknown" as a fact about a lot.** It is often unknown because the lot was redrawn
   or built on in 2005 or 2006. Values marked `carried-back` are of a later day. Today's height and
   use limits may be used, as no others are held: name them as a concession. The later counts of
   homes of buildings under way may set how large those buildings are, and nothing else.
4. **No rule looks for which floors are estimates, or for how a floor came to be known.** The start
   marks all floor carried back alike, because which kind it is tells what became of the lot
   ([below](#floor-on-the-lots)). Nor does a rule read anything from a building, plan or job under
   way that has no floor.
5. **No rule finds empty land by `use` or `floorAreaSqft` alone.** City Hall has `use`
   `vacant-or-parking` and `floorAreaSqft` 0. Go by `floor` and `floorUse`. Where both are null on a
   lot called vacant, a large building may still stand there
   ([below](#what-the-start-does-not-know-or-has-wrong)).
6. **No engine reads a date from an id.** Ids hold real years (`case:2004.0055`, `permit:2004…`),
   also when the start is moved to 1990. Nothing in the code or the tests prevents it; the review of
   every engine must check it.
7. Pace is a result. Learn from what sites and projects did. If a setting was chosen to match yearly
   totals, name it in `setToMatchPace`; the report prints it.
8. Check that a rule is steady: learn it again with a few years left out, in turn. A term that
   changes sign is not a finding.
9. Use the rule learned from everything, not one of those.

## Adding an engine

An engine is an object with an `id` and one function (`replay/lib/form.ts`):

```ts
run(start: EngineState, market: Market, months: number, seed: number, laws: Laws): ReplayedHistory
```

1. Write it in `replay/engines/`. It may import from `replay/`, `reference/lib/` and a few shared
   files, but no reader of the answers (step 7). Only types may come from `reference/history/`, and
   only `replay/today/` may import `src/` (`replay/boundary.spec.ts`).
2. Return a history: `from` (`start.day`), `until` (the last day of the run, `2025-12-31` here),
   `projects` and `cannotSay`, with `jobs` and `officeApprovals` if it says anything of them. A run
   that covers less than the window is refused.
3. A project is made of buildings, alterations, demolitions and Planning cases, each with dated
   events and figures, and each building's `site` (what stood there, lot area, combined or not).
   Take the years from `start.day`, so that it also runs from 1990. A project under way that goes on
   keeps the ids of its things: the totals tell by them what the start had.
   - **Floor** goes on a building (after the work) or a demolition (before it) as `floor`, written
     by `floorOf({ office: 40_000, retail: 2_000 })` (`replay/lib/floor.ts`). Plain numbers are
     measured as written, with no range. A building without homes has no homes counted and no
     housing among its uses.
   - **A job** adds floor to a standing building or changes its use, and stands in `jobs`, not among
     the things: `added` by use, and `moved` from one use to another. Set `adds` and `changes` too,
     and `uses`, what the building holds after the work: the count of changes goes by `changes`, so
     a job with `moved` and `changes: false` is missing from it with no error, and a job that adds
     floor of no known size is counted by `adds`. A garage made into homes is no change of use. A
     job of the start that the engine finishes gets the start's square feet as sizes, by `exactly`.
   - **An office approval** has its day, its square feet, what was built or given back, and when.
4. Ask `market.month(at, city)` once a month, in order. `city` is what the run has built so far. The
   recorded market ignores it; a market that answers building can use it later. **Asking for later
   months ahead of time is looking ahead**: the law follows the last month asked for. Today's engine
   asks for the whole market first.
5. `laws.officeLaw(at)` gives [the office limit](#the-office-limit) in force in a month. Ask for a
   month after the market has given it: a later month is refused, and so is any month before October
   1985, when there was no limit.
6. Do not look for which floors of the start are estimates (rule 4 above). Nothing in the code
   prevents it; **the review of every engine must check it.** A start lot's `lastSale` is the latest
   sale before the start that is [known](#the-start-the-city-on-1-january-2005). Do not learn from
   the day being known.
7. **An engine does not open the answers**, as it runs or before, as its module loads or it is made:
   the record and its floor, the approvals and the City's office balance, the sales after the start,
   the market's series and the office rules. It gets what it may know of them from its `start`, its
   `market` and `laws`.
   - As it runs, the replay's readers of the committed files, the hand files, the cost index, the
     raw cache and the record throw (`replay/lib/during-run.ts`). A refusal that an engine catches,
     of a file or of a later law, still fails its run. A run may not be async.
   - Before that, `boundary.spec.ts` holds `replay/engines/` and `replay/today/` to it: they import
     no value from the readers of those, nor a data file. Nor do they from the start's own readers
     (`start/state`, `start/standing`, `start/office`), which give what a run's start leaves out, or
     from `replay/commands/` and `replay/guesses/`, which read the whole record. Two files may each
     do one thing: `engines/index.ts` hands the record to the engines that test the score, and
     `today/engine.ts` reads how lots were redrawn. A new folder of engines goes into the test's
     list.
   - The code of those folders and of `replay/law/` may not name `node:fs` or a way to the history,
     the sales by lot or the City's list of office approvals, and nothing an engine imports may lead
     to `replay/sales/` or `replay/market/gather.ts`.
8. List in `cannotSay` what it leaves out, by the names of the type `CannotSay`. Never fill in a 0.
   **What it leaves out and does not name is read as none.** For work space: `floor-area`,
   `floor-jobs`, `office-approvals`, `buildings-without-homes`, `demolitions-without-homes`.
9. Add `notes`: concessions, settings that match pace (`setToMatchPace`), events given. Add `reads`:
   what it takes of the start and the market. `sameEveryRun` if it draws nothing at random.
10. Register it in `ENGINES` (`replay/engines/index.ts`) as a function that gives a promise of it:
    `'my-engine': async () => myEngine()`. Then `run my-engine --seeds 5` for a trial.

The same start, market and seed must give the same history.

## The two guesses

Every report compares the engine with both. Each gives a spread, not one number.

- **`record-years`** draws years from the record at random, with all that began in them: homes,
  floor, jobs and office approvals. It knows the record's own sizes, times and endings, so there it
  is enough to come close. Inside: 285 of the 344 cells of kinds, size, time, endings and sites, and
  844 of 926 of work space. A project or an approval that is moved to another year is watched no
  longer than it was. Of the waits that need the day work began it says nothing.
- **`pace-model`** gives each year from the year before and one thing the market shows. It covers
  pace, two irregularity lines, and the same of all work space authorised. **It is the one to beat
  on those.** It beats `record-years` on 6 of the 12 pace lines, with no finding on the other 6, and
  on work space authorised. It is fitted on the years it is scored on, so its scores flatter it.

| Mean score, lower is closer      | `today` | Without cases | `record-years` | `pace-model` |
| -------------------------------- | ------- | ------------- | -------------- | ------------ |
| Homes filed                      | 1,650   | 1,721         | 1,267          | 1,220        |
| Buildings filed                  | 60.9    | 76.1          | 38.7           | 31.3         |
| Homes authorised                 | 926     | 988           | 799            | 738          |
| Buildings authorised             | 42.0    | 50.9          | 24.7           | 14.2         |
| Homes completed                  | 810     | 836           | 696            | 652          |
| Buildings completed              | 27.4    | 35.3          | 19.2           | 14.9         |
| Homes demolished                 | 59.7    | 61.1          | 54.1           | 54.1         |
| Buildings demolished             | 10.4    | 9.6           | 7.9            | 8.1          |
| Irregularity of homes authorised | 1.02    | 1.10          | 0.38           | 0.055 [3]    |
| Irregularity of homes completed  | 0.91    | 1.00          | 0.42           | 0.090 [3]    |
| Work space authorised, sq ft     | missing | missing       | 472,000        | 349,000      |

[3] Over 2 of the 3 figures, since the pace model gives no variance ratio. On those 2, `today` has
0.35 for homes authorised and 0.44 for homes completed: still worse, by less than the table shows.

For homes, what the market shows is the change in home price. A rise goes with more building. That
holds whichever years are left out for homes and buildings authorised, and for buildings filed,
begun, completed, demolished and added. It changes sign for homes filed, begun, completed,
demolished and added: for those, do not build on it. The report prints each term with its range.

For work space it is the share of offices that stand empty as the year begins. The square root of a
year's square feet is 1,550, less 36.4 for each point of vacancy, less 0.089 of last year's root
(R² 0.39). With about five years left out in turn the vacancy term stays between -34.6 and -51.0.
Last year's term changes sign (-0.371 to 0.003) and says nothing: once vacancy is in, a busy year
does not foretell another. The guess covers all work space authorised and its irregularity, and no
other line of work space.

## Can the score fail?

`selftest` runs seven engines whose faults are known and prints eleven lines, four on homes and
seven on work space. `check` runs it before every signoff that touches the replay or the committed
record.

| Engine           | What it is                                                                    | What must happen on homes                                             | What must happen on work space                                                                                 |
| ---------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `record`         | The history itself                                                            | Every cell exact (781)                                                | Every cell exact (936)                                                                                         |
| `shuffled-years` | The history's years in a wrong order                                          | Fails on pace and on how a year follows the last; right on sizes      | The same                                                                                                       |
| `independent`    | Projects of the right sizes, with nothing in common                           | Right on sizes and the largest buildings; fails on the variance ratio | Right on the largest buildings. Its variance ratio is printed and not judged: chance gives what the record has |
| `average-year`   | The same average year each year                                               | Worse than both guesses on every pace line it gives                   | Worse than `record-years` on all work space completed and on offices; better than a guess on no flow           |
| `uses-exchanged` | The history, with offices, shops and industrial space exchanged               |                                                                       | Worse than `record-years` on each of the three, authorised and completed; exact on the sum and on mixed uses   |
| `even-floors`    | The history, with a year's buildings all of the same work space               |                                                                       | Outside on the share of the largest 1, 5 and 10%; exact on the count of buildings                              |
| `all-finished`   | The history, but no building without homes ends and no approval is given back |                                                                       | 0 in every cell of what ended and was given back, and outside wherever the record is surely above 0            |

**Open.** Before a new engine is judged on work space, the ends of the range at which a finding is
tried have to be looked at again: on work space all cells high at once hides engines that are
better.

## 1990 to 2004

`run <engine> --from 1990` runs the city of 2005, its dates moved back 15 years, under the market of
1990 to 2004. Every day of the start moves by whole years: a lot's `lastSale`, the jobs under way
and the office balance too. It compares the shape of the swings with the Census count of homes
permitted, which is not in the history. The level says nothing: the city is the wrong one. **It is a
description of one stretch of 15 years, with no verdict.** The history itself is only 0.68 in step
with the Census (1 is perfect), so no engine built on it can be expected to do better. The low and
the high are the three years with the lowest and the highest average, named by the middle one.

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
with only a Planning case. The first tax roll is of 2007, so the start is that roll with the work
the history dates in 2005 and 2006 undone. Each value of a lot but its place and `lastSale` says
whether it is recorded, undone, or carried back from a later day.

**A lot's last sale.** `lastSale` is the latest sale before the start among a lot's parcels as the
first roll (2007) shows them. A parcel sold again since shows only its later sale, so on a lot of
several parcels the last sale may be later than this. Null: none known. On a lot of one parcel a
known day tells that it had not sold between the start and that roll: a small look ahead, which no
engine should learn from. 61,039 of the 153,686 lots have a day.

### Floor on the lots

Each lot has `floor`, in square feet with a low and a high, and `floorUse`: the use by the roll's
code, finer than `use`, and given also on a lot with homes. A lot that the roll calls mixed or
miscellaneous is `unknown`. Every lot in use has a `floorUse`. It is null only where the roll says
nothing of a building: on a lot with no use, and on a vacant one with no floor. A lot in use only
for the homes that a later demolition took down has `housing`: a null would tell that a house was
taken down.

The roll gives the floor of 142,687 lots. Where it gives none, the floor is **carried back**, on
4,260 lots with 111.8 million square feet (here and below, on the sizes of key `31b4422d2eba4c1a`):

| From                                                                                                                                         | Lots  | Million sq ft |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------- |
| The shape of what stood there in spring 2023, when nothing says that it was built later                                                      | 3,112 | 82.1          |
| What a later demolition took down                                                                                                            | 82    | 0.7           |
| A source that states it, where the shape misleads or is not that of the day                                                                  | 4     | 1.7           |
| **An estimate**: the usual floor of lots of the same use and stories and about as much ground. 594 lots are in use (16.2), 468 vacant (11.1) | 1,062 | 27.3          |

- **The estimates are weak.** All floor carried back has one range: a figure is taken to be 0.62 to
  1.80 times the truth. That holds for 80% of them together, but for 89% of the shapes, 78% of the
  demolitions and 53% of the estimates. The demolitions were held to the roll of 2007, and 236 of
  the 512 have their size from a tax roll themselves, so theirs flatters.
- **A shape can leak what came later.** A lot takes none where a building or a demolition was
  finished since the day, where a building was authorised and is not finished, where the roll of
  2015 has a building of 2005 or later, where a job has added floor since, or where the roll of 2007
  says nothing of a building (no use, or vacant with no year built).
  `replay/hand/standing-2005.json` says, with a source each, which of 25 large lots had their
  building on the day: 16 did, 3 did not, and of 6 nothing says.
- **So a lot with no shape would be known for one that was built on.** That is why the others have
  an estimate, with the same mark and range: every lot in use has a floor, and every vacant one with
  a year built. None is given on 6,739 lots of which the roll says nothing. That is not to say that
  nothing stood there.

**An engine may not look for which floors are estimates.** They are not marked, but they can be
found. A classifier given all fields of a lot tells an estimate from a shape with a score of 0.891
(0.5 is chance, 1 certain), and with 0.809 when the floors are hidden from it. An engine that
repeated the estimate's own rule could pick out 544 of the 594 on lots in use. 52% of those lots
were built on or added to since, against 3.4% of the other lots in use with floor carried back. The
floors also tell something of later work on the lots with floor carried back: a score of 0.794 with
them and 0.725 without. Over all lots they tell nothing (0.733 and 0.731).

### Floor under way

A building, a job or a plan under way has a floor **only when Planning or the permit's own words had
stated it by the day**. All others have none, alike.

| Under way                                   | All    | With a floor | Held back: known only from later |
| ------------------------------------------- | ------ | ------------ | -------------------------------- |
| Buildings                                   | 1,095  | 99           | 574                              |
| Jobs on standing buildings (`jobsUnderWay`) | 2,507  | 98           | 411                              |
| Projects with only a Planning case (`plan`) | 22,644 | 1,757        | not counted                      |

**Why later sizes are not carried back:** most work that has one was finished, so to have or to lack
a size would tell an engine how the work ended. The start's counts say how many are held back, and
an engine is not given them. So an engine has to guess how large these are from their use, homes and
stories. 1,057 of the jobs were given up later; nothing in the start tells which.

### The office balance on the day

`office` is the balance of the [office limit](#the-office-limit) as it stood on 1 January 2005:

| What                                                                 | Square feet |
| -------------------------------------------------------------------- | ----------- |
| Left for small projects                                              | 314,714     |
| Left for large projects                                              | 385,861     |
| Offices lost since 1986 that have not come back to the balance yet   | 337,010     |
| Approved and not built, 36 approvals. Already taken off what is left | 6,735,421   |

**It is not the balance the City prints today.** The City's list is corrected afterwards: approvals
taken back later are out of its yearly tables, and one of 2002 is counted in a row of 2008. On the
day they held their space. The printed balance would tell an engine which approvals fail. They are
among the 36 here, and nothing says which. Two agents read the 31 approvals in question, each apart
(`replay/hand/office-approvals-2005.json`). Where no document says when an approval was taken back,
it is taken as held. A start made for another year has no balance.

### The start check fails

`start-check` builds the state of 2007 the same way, adds the history's
work, and compares the homes added by 2015 with the 2015 roll. The bar is a gap of 0.1; the gap is
**0.471** (the roll adds 5,757 homes, the history 3,046). It exits 1.

| Cause, in homes                          | History over the roll | Under the roll |
| ---------------------------------------- | --------------------- | -------------- |
| Finished within a year of a roll         | 932                   | 2,229          |
| Lot changed between the rolls            | 24                    | 188            |
| Roll changed with nothing in the history | 975                   | 2,726          |
| History with nothing in the roll         | 871                   | 188            |
| Sizes differ                             | 57                    | 239            |

Over and under are each somewhat too high: a building on redrawn lots has its homes shared evenly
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

### What the start does not know, or has wrong

- **Homes unknown on 2,992 lots.** 1,221 lots are not on the roll at all. Most of them were redrawn
  into other lots in 2005 or 2006, before that first roll; land exempt from tax is another reason.
- **Public buildings read as vacant land.** The roll calls untaxed buildings vacant, with no homes
  and a floor of 0. City Hall (0787001) is one. 921 lots have `use` `vacant-or-parking` and
  `floorAreaSqft` 0, while `floor` holds 51.3 million square feet (11.1 of them on the 468 lots with
  an estimate) and `floorUse` says what for: 473 are institutional. On 5,375 more lots called vacant
  `floor` and `floorUse` are null, and a large building may stand there all the same, as at Moscone
  (3734091): 1,210 of them have a shape of 2023, 30.9 million square feet, some of it built since.
  On the other 3,339 lots with floor carried back `floorAreaSqft` is null. **So go by `floor` and
  `floorUse`, never by `use` or `floorAreaSqft` alone.**
- **"Unknown" is no fact about a lot.** Values are missing most often where a lot was soon to be
  redrawn or built on, so a rule that uses the gap reads the answer. The file marks the lots off the
  roll (`onRoll`) and those retired since (`outline`). An engine is given neither mark, but it can
  still see that nothing is known of a lot. The review of an engine must check that it does not use
  this.
- **A garage of 2005 can have floor.** The roll does not tell parking from other floor, so a garage
  that stood has the roll's. 75 Howard Street (3741031) has 166,483 square feet of unknown use,
  while the record counts none for its demolition in 2018.
- **Some old apartment buildings are far too low** on the roll of 2007. The table above names six.
- **Sizes left out.** A count of homes the floor cannot hold (under 120 sq ft a home) is taken as
  unknown: 10 rows of 2007 with 8,762 homes. So is a height of more than 80 stories.
- **Homes from the future.** 422 buildings under way (4,192 homes) had no count of homes by the day
  and carry the one permitted later. 10 have none. 218 of the 422 were finished, so the mark tells
  something of what came after.
- **A building under way on a lot with no use, stories or year built was finished more often**, 80
  to 87% against 48 to 66%: those values were forgotten because the lot was built on. No engine may
  read that.
- **70 buildings under way (1,792 homes) name no lot.** An engine cannot place them.
- **Some lots are finished on the roll and open in the history**, for ever or for years. They stand
  and are under way at once. A lead for the record: completions it lacks.
- **Blocks 8719B, C and D** are not linked to the lot they were split from (8719006).
- **0941029** reads 1 home where 2 stood; **0336014B** reads 2 where the roll has 49, since its
  permit's net change contradicts its own before and after.
- **Limits are today's**, for height and for use.
- **Many projects under way are dead.** 17,411 had no event in five years (`quiet`). Of 17,236 quiet
  projects with only a Planning case, none became a building with homes. Of those not quiet, 38 of
  1,104 with homes did (3,204 homes), and 21 of 4,298 whose case says 0 homes (3,177 homes): **a 0
  on a case does not mean no homes.**

## The market

Each month an engine sees, of each series, the last period that was over by then. Rents, household
income, a home's sale value and a hotel's rate are in 2025 dollars; price, rent and cost indexes are
real, with 2025 as 100. The count of homes permitted in the city is kept apart and no engine sees
it. Most series are federal and in the public domain. The others are the construction cost, the
sales (the assessor's rolls), and figures read by hand from City and broker reports: the apartment
rents, offices, hotels and shops.

| Series                                 | From | Known weakness                                                                                                                                                                                                                          |
| -------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asking rent                            | 1980 | Read by hand from the City's housing reports (`replay/hand/asking-rent.json`: figures only). The City changed its source in 1994, 1995, 2005 and 2021. **The jump of 39% from 2013 to 2014 is unexplained** and marked "possible break" |
| Construction cost                      | 1980 | The weakest. 2005 to 2023 is the City Controller's index, read from a chart (`pipeline/enrichment/market.json`). **Before 2005 and after 2023 it is extended** by the Census price of a new house, a national figure                    |
| Rent paid by tenants                   | 1980 | Mostly sitting tenants; the metro area                                                                                                                                                                                                  |
| Home price, county and metro           | 1980 | County by year, metro division by quarter                                                                                                                                                                                               |
| Ten-year interest rate                 | 1980 | As published, not adjusted for inflation                                                                                                                                                                                                |
| Jobs                                   | 1990 | The metro division, not the city                                                                                                                                                                                                        |
| Household income                       | 1989 | None for 1990 to 1992, 1994 and 1996                                                                                                                                                                                                    |
| Other eight Bay Area counties          | 1980 | Home prices from 1980; jobs and homes permitted from 1990                                                                                                                                                                               |
| Office vacancy, the city               | 1990 | [Four reports' series joined](#offices). Much is read off charts. They do not count the same buildings                                                                                                                                  |
| Office asking rent                     | 1990 | The same, and a fifth series. 1999 to 2001 and 2003 to 2006 are the rent of class A alone                                                                                                                                               |
| City jobs, by the space they use       | 1990 | [Eight groups](#jobs-by-space). Industrial of 1991 holds airline jobs filed in the city, a fault of the file, kept with a note                                                                                                          |
| Homes vacant; homes for rent (percent) | 2005 | The one-year American Community Survey, a sample. None for 2020: 2019's figure shows through 2021. The survey's count of homes jumps by 15,000 from 2009 to 2010                                                                        |
| Rental vacancy, metro                  | 1986 | The metro area, not the city, and its bounds change over the years (the Housing Vacancy Survey)                                                                                                                                         |
| Homes sold; their middle value         | 2007 | Counted from the tax rolls ([sales by lot](#sales-by-lot)). A year's count rests on every later roll, so late years grow: 2024 has one roll after it and may be short by up to a fifth                                                  |
| Hotel occupancy and rate               | 2007 | The Downtown Plan reports, which name several publishers and for 2007 and 2008 none. 2012 is moved from a figure of a wider area                                                                                                        |
| Shop vacancy                           | 2007 | The same reports. 2007 and 2008 are moved to the next publisher's level; the publisher changes again in 2013, not moved                                                                                                                 |

**The short series.** Each of their figures shows for 12 months and then no more, so that none
stands for a year nothing is known of. Sales and their value are null before 2008 and from 2026;
hotels and shops are null before 2008 and from 2020.

**How a value was read.** The hand files of offices, hotels and shops give each figure's document
and page, and a second reading, made without sight of the first. An office row says `printed` or
`chart`, and the point made from a chart says "read off a chart" in its note. A point moved to
another series' level is marked `extended`, with the move in its note. An engine sees the mark, not
the note.

- **What comes from a later period.** Values are as published today, so a figure later revised is
  seen revised. Four things more: the 2025 base of dollars and indexes (the level of an index holds
  2025, its changes do not); the factor that joins the construction cost before 2005 to the index;
  the moves that join older office and shop figures to a newer series, which set a level, and where
  two series meet touch the change too; and a year's count of sales, which comes from every later
  roll.
- Consumer prices come every other month, and there is none for October 2025.
- The State's construction cost index (DGS) states no terms of use. The market does not use it and
  none of its values is committed.

### Offices

One series does not cover 1990 to 2025. A year comes from the newest series that has it, and an older
one is moved to the level of the next on the years they share: **vacancy is shifted** by the mean
gap, since a scale means nothing near 3%, and **rent is scaled** by the geometric mean of the ratios.

| Join                                                    | Vacancy, points     | Rent, factor        |
| ------------------------------------------------------- | ------------------- | ------------------- |
| City planning, to Grubb & Ellis                         | +0.80 on 1999, 2000 | 1.047 on 1999, 2000 |
| Grubb & Ellis, to the Downtown Plan reports             | -2.30 on 2006       | 0.919 on 2002       |
| Downtown Plan reports, to Cushman & Wakefield           | +1.05 on 2012-2015  |                     |
| Downtown Plan reports, to the City's Downtown rents [4] |                     | 1.113 on 2011       |
| Downtown rents, to Cushman & Wakefield                  |                     | 0.977 on 2012, 2013 |

[4] The broker's rents as the City's reports print them for 2011 to 2013, under the name Downtown.

What each year's value is moved by in all, after every later join:

| Years                    | Vacancy from, moved by    | Rent from, times          |
| ------------------------ | ------------------------- | ------------------------- |
| 1990 to 1998             | City planning, -0.45      | City planning, 1.046      |
| 1999 to 2001, 2003 to 05 | Grubb & Ellis, -1.25      | Grubb & Ellis, 0.999      |
| 2002                     | Grubb & Ellis, -1.25      | Downtown Plan, 1.087      |
| 2006                     | Downtown Plan, +1.05      | Grubb & Ellis, 0.999      |
| 2007 to 2010             | Downtown Plan, +1.05      | Downtown Plan, 1.087      |
| 2011                     | Downtown Plan, +1.05      | Downtown rents, 0.977     |
| 2012 to 2025             | Cushman & Wakefield, none | Cushman & Wakefield, none |

`market` holds the year ends against the City's own scorecard from 2017 and fails over 5 points
apart; the most is 3.7, in 2021.

### Jobs by space

The federal quarterly census of employment, its yearly county files, in today's industry codes for
every year. Six groups are of private jobs, by industry: office, retail, hotel, industrial, medical
and institutional (`replay/market/space.ts`). **Government jobs are one group**: the files cannot
split them by use. `unplaced` is the total less the other seven.

**2013 has a break in home care.** Its workers moved from private households (20,394 jobs in 2012,
2,273 in 2013) to social assistance (11,650, then 33,851). Both industries are in `unplaced`, so no
other group jumps.

An industry hidden for privacy is unknown, never 0: its group is null, and then so is `unplaced`. No
group is null in any year of the files held.

## Sales by lot

`replay/data/sales/by-lot.ndjson.br` holds 224,871 sales, one a parcel and day, as the assessor's
rolls of 2007 to 2025 show them (`replay/sales/from-roll.ts`). Each has its land lot, parcel, day
and:

- `value`: land and building on the roll of the next year, when that roll shows the sale; none
  before 2007.
- `use`: the roll's code for what was sold. Three are homes though that code is another: a new
  condominium the roll has not yet classed, a co-operative apartment, and a parcel of at most one
  home classed as apartments on a lot of 5 parcels or more, which no roll need call a condominium.
- `moved`: whether the sale moved the value. `false`: the value stayed, or grew only as most unsold
  parcels' did that year, so it was probably not a sale at market. `null`: cannot be said.
- `undercounted`: before 2007, when only a parcel's latest sale is left (95,212 sales).
- `soldTogether`: the parcels of its land lot sold that day. **A building sold whole is still in
  the file**: whoever learns from it uses this.

**It is for learning rules only.** No engine can reach it: nothing an engine imports may lead to
`replay/sales/`, and its reader throws while an engine runs.

`by-year.ndjson.br`, beside it, is what the market reads: homes only, sold one by one (fewer than 20
of the lot that day), 2007 to 2024, without sales that did not move the value. Two limits: **shares
in a tenancy in common** are homes sold one by one that the roll cannot show. And a year's count
rests on every later roll, since many sales show first two rolls on: late years grow as rolls are
added, and 2024, with one roll after it, may be short by up to a fifth.

## The office limit

The City's yearly limit on new office space (Planning Code sections 320 to 325) as rules with dates,
each read at its page in the voter pamphlets or, for the goal of 5,825, the region's housing needs
report (`replay/law/office-rules.ts`). The last reduction's figure is from Planning's list of office
approvals. Space is in square feet of new office space, less what the work takes away.

| From       | Rule                                                                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1985-10-17 | 950,000 a period (17 October to 16 October), at least 75,000 of it for small projects (25,000 to 49,999); large from 50,000; under 25,000 exempt. What is not approved carries over. 475,000 less each period |
| 1987-07-01 | Executive Park needs no approval                                                                                                                                                                              |
| 1997-10-17 | The last reduction, 37,582                                                                                                                                                                                    |
| 1998-10-17 | No reduction any more                                                                                                                                                                                         |
| 2016-12-01 | Hunters Point Shipyard phase 2 and Candlestick Point are exempt                                                                                                                                               |
| 2020-04-01 | Central SoMa's cap on large projects and its reserve. **Held as text, not counted**                                                                                                                           |
| 2020-10-17 | The large part falls by the share by which affordable homes of 2015 to 2019 fall short of 10,210                                                                                                              |
| 2021-10-17 | The same by the last calendar year, against 2,042                                                                                                                                                             |
| 2024-04-01 | Office space demolished for a project comes off its new space, as converted space did already                                                                                                                 |
| 2024-10-17 | The goal is 5,825                                                                                                                                                                                             |
| 2024-10-17 | Office space of 10,000 or more converted or demolished since 1986 comes back to the large part                                                                                                                |

The days the measures of 1987 to 2024 took legal effect are not established: each `from` is the day
the rule is applied.

**The count.** A run keeps its own, `officeLimit(opening)` of `replay/law/office-limit.ts`. It is
stepped once a month with the law of that month, and a period opens in October. It says which part a
project falls in (small, large or exempt) and whether there is room, approves it, gives the space
back when an approval is revoked, at any time, and takes in office space lost, which returns when
the law allows. The affordable homes it is given are those with a **first construction document**
that year, so homes permitted, not homes finished. Its spec holds the opening of a period
(`openPeriod`) to the City's own balances, in six years from 1985 to 2026.

**Do not credit space twice.** Offices that a project converts come off its new space under every
law, and those it demolishes from April 2024. From the period of October 2024 on, space passed to
the count as lost comes back to the large part, of whatever year it is. So space that was taken off
its project and also passed as lost is credited a second time, for a conversion as for a demolition.
Nothing in the code sees it: the caller chooses one.

**It does not count** office space that needs no approval though the code takes it from the yearly
figure (section 321(a)(2): on Port and redevelopment land, governments' own buildings, some exempt
structures), Executive Park, or Central SoMa's cap and reserve.

The balance a run starts with is [the start's](#the-office-balance-on-the-day).

## The record's weaknesses

The counts of sizes here that no command prints are of the sizes of key `31b4422d2eba4c1a`.

- It infers no endings: a project nobody closed stays open. Part of `stalled` and of "still open" is
  this, not the city.
- Work begun has a day only from late 2014.
- Alterations that add homes are known from 2005. In years before, a 0 is not a 0.
- Past height and use limits are not held.
- **21 buildings stand with no completed day**, on lots with 3,828,937 square feet on the roll (the
  whole floor of those lots, which is more than theirs). They are open here for ever, 300 Toni Stone
  (319,119) among them, and in no line of floor completed. None is filled in. They are listed by
  `npx tsx reference/cli.ts history area missing`.
- **Much has no size.** Of 812 buildings authorised that hold work space, 364 lack the size of some
  use, and so do 392 of the 670 demolitions. 28 buildings with homes and a known total, 2.91 million
  square feet, have no part of it told as housing: they stay out of its line.
- **Sizes are of what was approved more than of what was built.** Of the buildings finished in 2005
  to 2025, 631 have Planning's figure whole, 33.0 of 72.2 million square feet. For 236 of the
  buildings that Planning's figure sizes, whole or as a share, about 3 million, no roll or shape
  bears it out and nobody has read them: it may be of a campus or an older plan.
- **Shapes are weak.** 392 of the buildings finished in 2005 to 2025 are sized by a shape, whole or
  in part: 12.7 of 72.2 million square feet. A part of a shape reads low
  ([reference-record.md](reference-record.md#how-far-off)). The most doubtful is 2455 Golden Gate
  Avenue (`permit:201008068321`), a school building of 2014: 692,374, somewhere between 442,000 and
  1,689,000. On the lots of the start every shape is read at 4.26 m a floor, that of uses other than
  homes, where homes have 3.52: a house there gets about 17% less floor than by the height of homes.
- **Whole buildings that may not have moved.** Of the 81 that jobs of 2005 to 2025 may have turned
  to another use, 1.06 million square feet, about 64 in 100 did. They are in the figure, and out of
  the low.
- **Two buildings told as one.** `permit:201606149952` repeats `permit:201606149954`, whose size
  holds both Mission Bay towers. They count as two buildings and one floor, so the lines of size see
  one very large one.
- **Some sizes hold floor that they should not**: a case's figure for a whole site where an older
  building stays. Reading cases found 18, and five more whose size was wrong in another way; all 23
  are given by hand ([reference-record.md](reference-record.md#sizes-read-by-hand)). That is no full
  count: no field tells such a case, so others may be left. 1727 Wallace Avenue
  (`permit:202408289673`) may be one: nobody can tell what 3,850 of its 9,100 square feet are.
- **A size by the roll goes by the year built.** A roll counts for a building the parcels built no
  earlier than the year before its permit was filed, and those with no year. For a finished building it
  counts the older ones too where the new ones hold fewer homes than the permit states, all of them
  together hold just as many, and one building stands there. So a building is too small where the
  roll has an old year for some of its own units and the shapes show a second building on the lot,
  as at `permit:200009271729`: four homes, of which the roll has three as of 1900, and a corner of
  the house next door.
- **Some approvals have a day that misleads.** 654 Minnesota Street may be of 2007 or 2008. 1455
  Third Street and two more (373,487 square feet) and 5M (633,500) are of several buildings, and
  count as built with the first; the low of the share built goes by the last.
- **What the City gives no permit for is not here**: federal land above all.

## Floor by use

The replay reads the record's sizes, in square feet by use
([reference-record.md](reference-record.md#sizes)), and puts them on its buildings, demolitions and
jobs (`replay/record/floor.ts`). Office approvals come from the City's list
(`replay/record/office.ts`). What counts is said in one place, `replay/measures/work/counted.ts`,
for the record and for every engine.

**What counts:**

- A building counts with its floor after the work, in the year it was authorised and in the year it
  was completed. A demolition counts with the floor before it.
- Two permits for one building are two buildings, and their floor counts once.
- A job counts in the year its last permit was finished. The floor it makes is added; the floor it
  gives another use is moved, and that is neither built nor demolished. A job whose floor is a
  building's own is left out.
- Refits do not count. Floor taken out by an alteration has no line: too few have a size.
- Parking is in no total. A garage, by its permit's form, has a total of 0 and holds no use: it is
  in no line of floor, nor in that of buildings by size. A garage made into homes has a line of its
  own, apart from other changes of use.
- An office approval counts on its day, with its square feet. One that grew from small to large is
  two, each on the day it was given. The Alexandria District's 1,122,980 square feet of 2008 are
  five approvals of 2002 to 2007, and stand as those.

**What is estimated,** and marked so:

- The housing of a building with homes and no known size: its homes times the middle square feet a
  home of sized buildings with about as many. 288 of the 2,217 authorised.
- A garage or storage made into homes with no known size: the middle of the sized ones that made
  about as many homes. 2,242 of 3,303.

Everything else with no size is left out of the figure and allowed for in its high.

**How a range is made:**

- Sizes are added with `rangeOfSum` (`reference/sizes/range.ts`), which takes their errors as
  separate and each source's lean as shared. Adding the lows and the highs of many gives a range far
  too wide.
- What has no size raises the high by the middle size of each use it lacks, and by no more than a
  known total leaves.
- Floor of unknown use raises the high of each use its building names, by all of it.
- Whether a permit adds floor or changes a use was judged, with a chance. The chance never moves the
  figure. The low leaves out what is likely wrong, and the high takes in what is likely right among
  the finished permits that could not be judged: about 620 that add floor, 1,040 garages and 1,100
  changes of use.

## The files

| Folder or file                             | Holds                                                                                                                                                                                             | Stale when                                                                                                                                                                                   | Renew with                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `replay/sources.json`, `sources.lock.json` | The replay's own sources and the hashes of what was fetched                                                                                                                                       | A source is added or should be newer                                                                                                                                                         | `fetch`                        |
| `replay/hand/`                             | Figures read by hand: asking rent, offices, hotels and shops; the approvals of 2005 and what stood then; the finished day of an approval that the City's list leaves out (`office-finished.json`) | A new report                                                                                                                                                                                 | by hand                        |
| `replay/data/lots/`                        | Lots, their changes, the rolls of 2007 and 2015, sites, last sales                                                                                                                                | The history changes, a source's lock changes, or `replay/lots/`, `lib/form.ts`, `lib/days.ts` and the like                                                                                   | `lots` (needs the raw cache)   |
| `replay/data/sales/`                       | Sales by lot and homes sold by year                                                                                                                                                               | A source's lock, or `sales/from-roll.ts`, `commands/sales.ts`, `lots/roll.ts` or `lots/parcels.ts` changes                                                                                   | `sales` (needs the raw cache)  |
| `replay/data/market/`                      | The series                                                                                                                                                                                        | A source's lock, the three hand files, the sales by year, the cost index, `replay/market/` (but `recorded.ts`) or `commands/market.ts` changes                                               | `market` (needs the raw cache) |
| `replay/data/start/`                       | The state of 1 January 2005: `lots`, `under-way`, `jobs-under-way` and `state`, which holds the office balance                                                                                    | The history, the sizes, `replay/data/lots/`, the City's office lists, `standing-2005.json`, `office-approvals-2005.json` `office-finished.json`, or the replay's code that builds it changes | `start`                        |

Renew what is stale in this order: `lots`, `sales`, `market`, `start`, and commit them together.
`check` says which file is stale and what to run; signoff runs it (`replay:check`). It holds every
file to its key and its hash. The start's key covers what the start is read from and the replay's own
code that builds it, so a change to that code asks for `start` even where the result is the same. The
start is built again and compared where Node or a package its code imports is not as on the local
`origin/main` (`reference/runtime.ts`), which no key covers, and with `check --full`. **A start that
comes to read another file names it in `startInputs`** (`replay/commands/start.ts`).
The other files and the self-test are checked every time.

The record as read, and the guesses, are kept in the shared cache under a key of what they are made
from, and renew themselves. The raw files are in the shared raw cache only, not in the R2 archive.
The assessor's roll is open data (PDDL).

## Commands

All are `npx tsx replay/cli.ts <command>`. Exit 0: ran. 1: failed. 2: could not run.

| Command                                           | Does                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run <name> [--from 1990] [--seeds <n>] [--json]` | Runs an engine or a guess and reports, with the totals over the years. Names: `today`, `today-without-cases`, `record-years`, `pace-model`, and the seven of `selftest`. Exit 0 whatever the score. `--seeds` for a trial, kept in its own file. `--json` prints the data. `record-years`, `record`, `uses-exchanged`, `even-floors` and `all-finished` cannot run from 1990 |
| `run today --dataset <folder>` or `--version <v>` | The same with another dataset, also for `today-without-cases`. The default is the tree's version, read from staging                                                                                                                                                                                                                                                          |
| `check`                                           | Every committed file is current, and the self-test passes. About 45 seconds on an idle machine. A signoff step                                                                                                                                                                                                                                                               |
| `selftest [--part homes\|work]`                   | The seven engines with known faults, eleven lines; or one part of them. About 40 seconds                                                                                                                                                                                                                                                                                     |
| `start-check`                                     | The start check above, with its largest 20 lots. Exit 1 past the bar, as now                                                                                                                                                                                                                                                                                                 |
| `record`                                          | How many projects, things, jobs and office approvals the record holds                                                                                                                                                                                                                                                                                                        |
| `measures [--family <name>]`                      | Every measure of the record, or those of one family, with its range and the records behind it                                                                                                                                                                                                                                                                                |
| `homes-lines --out <file>` or `--against <file>`  | Saves what the history, the measures and the two guesses say of homes, or compares today's with a saved file, to show that a change to the record moves no homes line. New floor areas, office approvals and projects with no homes are no difference. Exit 1 with a line for each difference                                                                                |
| `fetch [<id>...]`                                 | Fetches the sources, or those named, into the shared raw cache                                                                                                                                                                                                                                                                                                               |
| `lots`, `sales`, `market`                         | Write their folder of `replay/data/`, in this order, and `start` after them                                                                                                                                                                                                                                                                                                  |
| `start [--year <y>]`                              | Writes `replay/data/start/`, and prints its counts, floor and office balance included, and what became of the projects under way; for a later year only prints them                                                                                                                                                                                                          |

Run the two engines of today through the test queue:
`npx chreode run -- npx tsx replay/cli.ts run today`.
