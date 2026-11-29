# Funding dates

When each public-money source's money arrives, what is on hand on the dataset date, and why its
bound ends when it does. Spec: `docs/superpowers/specs/2026-11-27-funding-dates-design.html`. The
pools and shares this feeds are [finance-data.md](finance-data.md#calibrationbaselinefunding).

## The file

`pipeline/enrichment/funding-dates.json`: hand-kept, committed, read by the calibration step
(`readEnrichment`, `pipeline/steps/calibration.ts`), part of the dataset-version hash. The fixture
build reads the live file too. Schema `pipeline/enrichment/funding-dates-schema.ts`; reader
`fundingDatesOf` in `pipeline/lib/fzp-cal/funding-dates.ts`.

```ts
{ sources: Record<string, SourceDates> } // by funding.json source id
SourceDates = {
  arrives: { month, day, cite };
  opening: { dollars, method, tier: 0 | 1 | 2, cite } | null;
  ends: { basis: 'date' | 'total' | 'none', cite };
}
cite = { label, url (https), page, retrieved (YYYY-MM-DD) }
```

The schema refuses a month outside 1 to 12, a day that does not exist in every year (31 April, 29
February), an opening of 0 or less, and an opening without a cite.

## Arrives, opening, ends

- **arrives**: the day each year the source's money becomes available. A budget source arrives on
  its government's fiscal-year start, citing the law that sets it: 1 July for the City and the
  state (Gov. Code 13290), 1 January for the federal credit ceiling (26 U.S.C. 42(h)(3)(C)). City
  debt arrives on 1 July, citing the City's budget calendar. The first arrival is the first such
  day on or after the dataset date; a finite total is paid on the same days.
- **opening**: money on hand on the dataset date, one inflow on that day. Only City debt has one:
  the housing bonds' issued and unspent money (Unencumbered) in the General Obligation Bonds Project
  Summary of **30 September 2026**, rows [10], [13] and [16], $95,623,147, tier 1. It is money
  already issued, so it leaves the remaining total whole. No opening is estimated.
- **ends**: the basis of the source's bound in `funding.json` with the law or record that says so:
  `date` (an `ends` bound), `total` (a `remaining` bound, from a balance record, even where the law
  sets no sunset) or `none` (no end in the measure's text or the programme's statute).

A source with no entry arrives on the dataset date's month and day with no opening, so an old
dataset's build without the file gives today's inflows.

## The schedule field

A City source in `funding.json` may carry `schedule: { from, to, dollarsPerYear }[]`: runs in
ascending order, not overlapping, each paid yearly on its `from`'s month and day through its `to`.
The schema requires the bound to be `ends` on the last run's `to` and `dollarsPerYear` to equal the
largest run (its weight in the City split, nothing else). `city.total` is checked over the sources
without a schedule. A scheduled source's inflows come from `scheduleInflows`; its entry's arrives
and opening are not read. Live, `city-housing-trust-fund-2026` (Proposition C, 2026) is the one
scheduled source; its first money arrives 1 July 2028, so the implied check leaves its pool out.

A state stream may carry a `schedule` too, in place of `dollarsPerYear`. Its paying runs are equal
(the stream's total over the number of runs, rounded half up), its bound is `ends` on its last
paying run, and it must close with one run of 0 a year after that, so what is unawarded
lapses. Live,
`state-prop-1-2026` (five runs, 2028 to 2032) and `state-mhp-general-fund-2026` (one run, 2028)
carry one ([finance-data.md](finance-data.md), The state streams). Each stream's entry arrives on
1 July and its `ends` agrees with its bound.

## The report (section 20)

`fundingDatesReport` writes `## 20. Funding dates` of the calibration report, only when the file has
entries:

- one line per source: arrives, opening and tier, ends basis, each with its cite;
- `city-debt opening: … record not found` when City debt has no opening;
- the Proposition C line: `in current law (certified; …)` or `(latest count, not yet certified; …)`;
- the State Proposition 1 line: `in force, modelled as state-prop-1-2026` with
  `(latest count, not yet certified; …)` or `(certified; …)`; `not in force; …`; or
  `statewide result not read; not modelled`;
- `corrected <id>: <before> → <after> (<cite>)` per `CORRECTED_BOUNDS`;
- `warning: …` per disagreement between an entry's basis and its bound's kind;
- each pool's inflows by month over the first two years.

## Warn, then fail

`fundingDatesProblems` (run by `invariants.ts`) fails the build on:

- a source of the funding data with no entry: `funding-dates.json has no entry for source <id>`.
  On a live build (`profile === 'live'`) a missing or empty file names every source;
- with `DISAGREEMENT_FAILS` true (it is), an entry whose `ends.basis` disagrees with its bound's
  kind. The report still prints the warning line beside it.

## Corrected bounds and the byte pin

`CORRECTED_BOUNDS` lists each bound this unit rewrote to its law, with the old summary: today only
`city-housing-trust-fund`, `ends 2043-06-30` → `ends 2058-06-30` (Charter 16.110(h) as Proposition
C amends it). In `funding.json` only those bounds, the HTF note's end clause and the
`city-housing-trust-fund-2026` source may differ from the Task 4 base. A test pins this:
`FUNDING_JSON_UNBOUND_SHA256` is the SHA-256 of the live file with those spans cut. Check it with

```bash
npx vitest --run --project pipeline pipeline/test/fzp-cal/funding-dates.test.ts -t "changes no other byte"
```

To recompute after a ruled change outside those spans: take `git show ffe8a455:pipeline/enrichment/funding.json`,
cut each corrected bound (`boundSpan`) and the clause `running to 2043` (`clauseSpan`), last to
first, and `shasum -a 256` the rest; put the hash in the test.

## Records to revisit

- **City debt's opening** reads the 30 September 2026 bond summary. When the dataset date moves,
  take the latest summary and recompute the three rows' Unencumbered amounts (method in the entry).
- **Proposition C (2026)**: `PROP_C_RECORD` is the latest count (Summary Report 13, 23 November 2026,
  tier 2). Certification is due **3 December 2026**: then set `certified: true`, cite the certified
  result and raise the HTF bounds' tier and method to it.
- **State Proposition 1 (2026)**: `STATE_PROP_1_RECORD` has `passed: true` and
  `certified: false` (the Secretary of State's unofficial results of 27 November 2026, all
  precincts reporting, the ballots left far fewer than the margin), so the stream
  `state-prop-1-2026` and its bound are tier 2. Certification is due **11 December 2026**: then set
  `certified: true`, cite the certified result and raise the stream and its bound to tier 1; if the
  certified result shows the measure failed, set `passed` to false. Issue 170 tracks this and
  Proposition C's revisit; nothing in the build forces it.
