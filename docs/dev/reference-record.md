# The reference record's evidence

`reference/` turns the public records of San Francisco housing (permits, planning cases, inspections, the State's and the Census's yearly reports, and two files keyed by hand) into one list of claims: each says that some thing, at some day or in some year, was said by some row of some source to have happened. It is the first part of a record of the city's building history to score the simulation against; it chooses nothing, repairs nothing and is read by nothing yet. Design: `docs/superpowers/specs/2026-12-11-reference-record-design.html`.

It is outside the dataset version. Nothing under `reference/` is hashed into `npx tsx scripts/dataset-version.ts` (which prints `2026-12-04-fd00b53d` with or without the folder), `pipeline/cli.ts` does not register its commands, and the build imports nothing from it. It imports from `pipeline/` only the files in `reference/lib/plumbing.ts` (`PLUMBING`), and nothing from `src/lib/sim/`; `reference/boundary.spec.ts` checks both.

## Commands

All run as `npx tsx reference/cli.ts <cmd>`. Exit 0 ran, 1 a fetch failed, 2 could not run (a missing input, an unreadable file, a bad catalogue, evidence not built).

| Command                       | Does                                                                                                                                                                                                                                                                                                                  | Network |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `fetch [--refresh] [<id>...]` | Fetches the record's own sources (those held `reference`) into the shared raw cache (`sharedCache().raw`) and `reference/sources.lock.json`. A source that is locked and already in the cache is printed `cached` and not requested again unless `--refresh`. The ones the build's lock holds are never fetched here. | yes     |
| `build [--force]`             | Checks every source against its lock, reads each with its reader and writes the evidence under `<cacheRoot>/reference/evidence/<key>/`. An evidence folder for the current key is reused (`evidence <key> is up to date`) unless `--force`. Prints one line per source and then the key.                              | none    |
| `key`                         | Prints the key the tree computes.                                                                                                                                                                                                                                                                                     | none    |
| `coverage [--markdown]`       | Reads the current key's evidence back and prints what it covers (below). Exit 2 with `evidence <key> is not built: run npx tsx reference/cli.ts build` when it is absent.                                                                                                                                             | none    |

Requests send `user-agent: open-data-reader/1.0` and nothing that names a person or this project. A request times out after 120 seconds and a download after 30 minutes; a page size below 1, a full page repeated and more than 1,000 pages are refused. The inspections' columns that name a person (the inspector, who took the request, who changed or cancelled it) are never selected.

## The sources

Fourteen are in the catalogue (`reference/sources.json`, read with `readCatalogue`). `held` says whose lock pins the bytes: `build` is the dataset build's `pipeline/sources.lock.json` (the record reads the same files the build does), `reference` is `reference/sources.lock.json`, `hand` is a file committed under `reference/hand/`. Rows are the source's rows on 12 December 2026 (the day of the build below), claims what the reader made of them.

| Id                                   | Dataset or address                                                                     | Held      | Measured as                                    | Licence       | Rows    | Claims  | Skipped, and why                                                                                                                               |
| ------------------------------------ | -------------------------------------------------------------------------------------- | --------- | ---------------------------------------------- | ------------- | ------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `datasf-permits-newcon`              | DataSF `i98e-djp9`, new construction                                                   | build     | `permit-desk`                                  | PDDL-1.0      | 15,679  | 103,298 | none                                                                                                                                           |
| `datasf-permits-named`               | DataSF `i98e-djp9`, unit-adding alterations that a Planning record names               | build     | `permit-desk`                                  | PDDL-1.0      | 17,285  | 109,953 | none                                                                                                                                           |
| `datasf-planning-projects`           | DataSF `qvu5-m3a2`                                                                     | build     | `planning-cases`                               | public domain | 54,779  | 219,518 | none                                                                                                                                           |
| `datasf-planning-records`            | DataSF `y673-d69b`                                                                     | build     | `planning-cases`                               | public domain | 49,819  | 228,088 | none                                                                                                                                           |
| `datasf-planning-review`             | DataSF `d4jk-jw33`, review time metrics                                                | build     | `planning-cases`                               | PDDL-1.0      | 16,226  | 31,239  | none                                                                                                                                           |
| `datasf-dev-pipeline`                | DataSF `6jgi-cpb4`                                                                     | build     | `permit-desk`; `planning-cases` for `entitled` | CC0-1.0       | 1,920   | 6,041   | none                                                                                                                                           |
| `datasf-unit-completions`            | DataSF `j67f-aayr`                                                                     | build     | `permit-desk`                                  | PDDL-1.0      | 2,574   | 2,574   | none                                                                                                                                           |
| `datasf-housing-production`          | DataSF `xdht-4php`                                                                     | build     | `permit-desk`                                  | public domain | 6,172   | 12,344  | none                                                                                                                                           |
| `datasf-inspections`                 | DataSF `vckc-dh2h`, permit inspections                                                 | reference | `inspection-schedule`                          | PDDL-1.0      | 633,777 | 64,716  | `permit-not-in-extracts` 569,061: the inspection's permit is not one of the permit sources' permits, so the record has nothing to attach it to |
| `hcd-apr-table-a2`                   | State housing department annual progress report, Table A2 (`tablea2.csv`, data.ca.gov) | reference | `permit-desk`; `planning-cases` for `entitled` | CC0-1.0       | 928,878 | 17,945  | `other-jurisdiction` 922,979: the row is another city's                                                                                        |
| `hcd-apr-table-a`                    | The same report, Table A (`tablea.csv`)                                                | reference | `planning-cases`                               | CC0-1.0       | 358,715 | 9,390   | `other-jurisdiction` 355,585                                                                                                                   |
| `census-bps-place-annual`            | Census Building Permits Survey, West Region place files, annual, 2007 to 2025          | reference | `frozen-report`                                | public domain | 39,257  | 76      | `other-place` 39,238: the place is not San Francisco                                                                                           |
| `sfplanning-housing-inventory-2025`  | San Francisco Housing Inventory 2025 (PDF), held for its Table 2                       | reference | `frozen-report`                                | public record | n/a     | n/a     | `claims: false`: a locked document with no reader; the hand file below is keyed from it                                                        |
| `hand-housing-inventory-2025-table2` | `reference/hand/housing-inventory-2025-table2.json`                                    | hand      | `frozen-report`                                |               | 20      | 100     | none                                                                                                                                           |
| `hand-outside-permits`               | `reference/hand/outside-permits.json`                                                  | hand      | `own-document`                                 |               | 7       | 3       | `not-confirmed` 4: the entry has no document and quote yet                                                                                     |

The State readers also count `blank` (an empty line) and `no-subject` (a row whose id names no permit or case) when they meet them, and refuse a file that lacks a column they read; the Census reader counts `blank`. Both counts were zero on the day. A reader that cannot make a row's claim counts the row under a named reason: no row vanishes. The sources the build's lock holds count `no-id` for a row with no permit or case id (zero on the day).

"Measured as" is the way of measuring the source's day: a permit desk's day, a planning case's day, an inspection's scheduled day, a frozen report's published total, or a document's own date (`MEASURES` in `reference/lib/claim.ts`; the assessor, `year-built`, and `reviewer` are named and unused so far). The same event from two sources keeps both claims and both measures.

## The claim

One form for every source (`reference/lib/claim.ts`, checked by `evidenceSchema` before it is written):

| Field         | Holds                                                                                                                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | `<source>#<first 8 of the file's sha256>:<row>:<tag>`, so one row's claims are told apart by their tag                                                                                                                                             |
| `origin`      | `source`, or `derived` (below)                                                                                                                                                                                                                     |
| `about`       | The subject, `{ type, id }`; type is `permit` (12 digits), `case` (`2019-021884PRJ`), `building`, `lot` (block and lot) or `city`                                                                                                                  |
| `event`       | One of `EVENT_KINDS`: `filed`, `created`, `decided`, `entitled`, `issued`, `first-construction-document`, `inspection`, `certificate`, `completed`, `closed`, `activity`, `milestone`, `status`, `authority`, `year-built`, `yearly-total`, `link` |
| `when`        | `{ day }`, `{ year }` or `null` when the row has no day                                                                                                                                                                                            |
| `rawWhen`     | The day as the source wrote it                                                                                                                                                                                                                     |
| `implausible` | `{ rule, reason }` when the day cannot be right, else `null`                                                                                                                                                                                       |
| `figures`     | Numbers the row carries (homes, buildings, value, income tiers)                                                                                                                                                                                    |
| `values`      | Text the row carries (status, type, `definition` and `sizeClass` of a yearly total)                                                                                                                                                                |
| `link`        | The second subject of a `link` event (a permit's lot, a case's parent), else `null`                                                                                                                                                                |
| `row`         | `{ source, file, row, key }`: the locked file's sha256, the 0-based row and the row's key; `field` and `measure` come with it                                                                                                                      |

The row key is the source's own id for the row: the permit number or case id for the DataSF sources, the building's name for the outside permits, the year for the Housing Inventory, `YEAR:<JURS_TRACKING_ID>` for the State's tables and `YEAR:<place id>` for the Census. A row yields its claims and no others: duplicates are kept, ids and statuses stay as written (trimmed only), and a Planning record whose parent id is not in a case form is still linked, as a case, as written. A State tier set with homes and no day still makes its claim, with a null day.

A `derived` item has the same fields plus `rule: { id, version }` and `from`, the ids of the claims it was derived from. No reader makes one yet; the form is here so that the synthesized history can be traced to its rows.

## Days

`readDay` (`reference/lib/days.ts`) reads a source's day text and never moves it. An empty or absent date column makes no claim. Text that is not a day (a day that does not exist, a timestamp that is not one) is kept as `rawWhen` with `when: null` and marked `days/v1/unparseable`. A day that is real is marked `implausible` by the first of these that fits (the file is `reference/rules/days.json`):

- `days/v1/placeholder`: a day a source is known to use for "no date", named in the file with the row it matches and the evidence for it. The three entries now are the State's `BP_ISSUE_DT1` of 1 February 2023 for `Academe 198`, `201910073782` and `201910073784`, each a building the City did not permit or whose permit has no issued day in the City's own file.
- `days/v1/before-earliest`: before the file's `earliest` (1900-01-01).
- `days/v1/after-retrieved`: after the day the source was fetched (its lock's `retrievedAt`).

A marked day stays in the evidence and in `coverage`; nothing moves it. A new placeholder is an entry in the file, with its evidence.

## The key and where evidence lives

The key is the first 16 hex of the sha256 of the canonical JSON of the build's inputs (`reference/lib/key.ts`): each source's locked sha256s (the hand sources have none), and the sha256 of every `*.ts` and `*.json` file under `reference/` but specs, `reference/test/` and the lock, and of the `PLUMBING` files. So the key changes when a source is refetched and when any reader, rule, catalogue or hand file changes, and not when a test or this page does.

Evidence for a key is `<cacheRoot>/reference/evidence/<key>/`: one `<source>.ndjson.gz` per source (one JSON claim a line, each checked against the schema before it is written) and `manifest.json` (the key, its inputs, each source's rows, claims and skipped counts, and the build time). The folder is built into a temporary sibling and moved into place, so a half-built key is never read. It is safe to delete; `build` makes it again from the raw cache. Nothing built is committed. Committed: `reference/sources.json`, `reference/sources.lock.json`, `reference/rules/*.json`, `reference/hand/*.json`, the code, the tests and their fixtures.

## The hand-keyed files

Two files hold what no machine-readable source gives. Both have a `keyed` day and a schema (`reference/readers/hand.ts`) that refuses a file with an extra or missing field.

- `housing-inventory-2025-table2.json`: the rows of Table 2 of the Housing Inventory 2025 (page 17 of the report, page 25 of the PDF), 2006 to 2025, five columns each (authorized, completed, demolished, altered, net change). Each cell becomes a `yearly-total` claim of one definition (`hi-net-authorized`, `hi-completed-new`, `hi-demolished`, `hi-altered`, `hi-net-change`), 100 claims.
- `outside-permits.json`: buildings the City did not permit, each with the document that says so. An entry has `name`, `about` (the subject the claim is about), `address`, `homes`, `firstCompletion`, `record`, `permittedBy` and `status`. A `confirmed` entry needs a `document` (title, https url, `dated`, optional `page`) and a `quote` copied from it; a `not confirmed` entry has no quote and needs a `note`, and makes no claim (it is counted `not-confirmed`). A confirmed entry makes one `authority` claim dated by the document.

To add an entry: add the object to `buildings` with the document and the exact quote, run `npx vitest --run --project server reference/readers/hand.spec.ts`, and run `build`; the key changes with the file. Change an entry's `status` to `confirmed` only with a document read and quoted.

## What the evidence covers

Measured with `npx tsx reference/cli.ts build` then `coverage --markdown` on 12 December 2026, the key `ad126c3152f87b60`: 805,285 claims from the fourteen sources (thirteen read; the PDF is held only). Every source was already in the shared raw cache, so `fetch` printed `cached` for the five sources the record holds. The key changes with any change to `reference/`, so a later build prints a different one.

`coverage` prints four parts, in this order: the key and, per source, rows, claims and every skipped reason; for each event and year the claims, the things (distinct subjects, as `type:id`), the days marked `implausible`, and the claims by source and by way of measuring; the yearly totals by definition (`figures.homes` of `yearly-total` claims, summed by definition and year); and the days that cannot be right, by source, field and rule, with up to three examples each (the row key and the day as written). `--markdown` prints the same as tables, for pasting into a page like this one. It streams the evidence and keeps counters, so it holds no claim in memory.

Claims by event, over all years (the full table by event and year has 549 rows; run the command for it):

| Event                         | Claims  | First year | Last year | Days marked |
| ----------------------------- | ------- | ---------- | --------- | ----------- |
| `link`                        | 215,525 | undated    | undated   | 0           |
| `status`                      | 148,511 | 1981       | 2026      | 0           |
| `filed`                       | 140,426 | 1920       | 2026      | 0           |
| `closed`                      | 64,611  | 1907       | 2026      | 2           |
| `inspection`                  | 64,716  | 2014       | 2026      | 0           |
| `created`                     | 32,964  | 1973       | 2026      | 0           |
| `milestone`                   | 31,239  | 2011       | 2026      | 0           |
| `activity`                    | 31,180  | 1960       | 2032      | 3           |
| `issued`                      | 29,409  | 1977       | 2026      | 3           |
| `completed`                   | 25,085  | 1909       | 2026      | 0           |
| `decided`                     | 9,482   | 1981       | 2027      | 1           |
| `certificate`                 | 5,116   | 2002       | 2205      | 1           |
| `first-construction-document` | 5,106   | 1989       | 2026      | 0           |
| `entitled`                    | 1,736   | 1997       | 2026      | 0           |
| `yearly-total`                | 176     | 2006       | 2025      | 0           |
| `authority`                   | 3       | 2018       | 2023      | 0           |

`link` claims have no day. 104,609 of the `status` claims have none either (a status is as of the day fetched, not of a day). No claim is an `year-built`: no assessor source is in yet.

Inspections begin in 2014 (993 claims) and run at 4,116 to 6,676 claims a year from 2015 to 2025. The State's Table A2 adds `issued` and `certificate` claims from 2018 (468 `issued` claims in 2018, 620 in 2019, 219 in 2025). `completed` claims from 2005 include the Housing Production file's (300 in 2005).

Yearly totals by definition (`coverage`, third part). The Census's `census-bps-new-private-authorised` is the sum of its four size classes, 4 claims a year, 2007 to 2025, in homes: 2007 2,475; 2008 2,295; 2009 300; 2010 779; 2011 1,818; 2012 3,089; 2013 4,474; 2014 2,711; 2015 3,665; 2016 4,087; 2017 4,034; 2018 5,178; 2019 3,200; 2020 2,004; 2021 2,519; 2022 2,014; 2023 1,136; 2024 770; 2025 1,444. The Housing Inventory's five definitions have one claim a year, 2006 to 2025, and total these homes over 2015 to 2025: `hi-completed-new` 35,092 (2,497; 2,169; 4,972; 3,678; 4,449; 4,996; 4,165; 2,244; 2,059; 1,457; 2,406); `hi-net-authorized` 2025 is 1,900. `hi-altered` 2011 is -7, a net loss, kept as printed.

The days that cannot be right, all kept as written:

| Source                     | Field                       | Rule                      | Count | Examples (row key: day as written)                                       |
| -------------------------- | --------------------------- | ------------------------- | ----- | ------------------------------------------------------------------------ |
| `datasf-permits-named`     | `last_permit_activity_date` | `days/v1/after-retrieved` | 2     | `202501178634`: 2028-05-08 (twice)                                       |
| `datasf-permits-newcon`    | `last_permit_activity_date` | `days/v1/after-retrieved` | 1     | `200311120025`: 2032-11-21                                               |
| `datasf-planning-projects` | `close_date`                | `days/v1/after-retrieved` | 1     | `2025-009498PRJ`: 2026-12-18                                             |
| `datasf-planning-projects` | `project_decision_date`     | `days/v1/after-retrieved` | 1     | `2019-021884PRJ`: 2027-03-22                                             |
| `datasf-planning-records`  | `close_date`                | `days/v1/after-retrieved` | 1     | `2025-009498CUA`: 2026-12-18                                             |
| `datasf-unit-completions`  | `date_issued`               | `days/v1/after-retrieved` | 1     | `201901150455`: 2205-03-13                                               |
| `hcd-apr-table-a2`         | `BP_ISSUE_DT1`              | `days/v1/placeholder`     | 3     | `2023:201910073784`, `2023:Academe 198`, `2023:201910073782`: 2023-02-01 |

Ten days in all: none before 1900, seven after the day fetched and three placeholders. They fall in `activity` (2028 twice and 2032), `decided` (2027), `certificate` (2205), `closed` (2026, twice) and `issued` (2023, the three placeholders).

## What comes next

The evidence is the first part of the reference record. What is not built: grouping claims into one thing (a permit and its case and its lot), a synthesized history derived from the groups in the record's own vocabulary with each value traceable to its source rows, the `/history` page that replays it on the map, and the catalogue of observables with the record's own range. Each is a later session; the plan is in `docs/superpowers/specs/2026-12-11-reference-record-design.html`.
