# The history page

`/history` replays what was built, stalled, cleared and demolished in San Francisco from 1 January 2005 to the record's date, on the simulation's map, ruler and key. It runs no engine and no worker: it reads one page file and draws it. Design: `docs/superpowers/specs/2026-12-15-history-page-design.html` (part 2); plan: `docs/superpowers/plans/2026-12-16-history-page.html`.

## The page file

One JSON file, `history.json`, of two parts, plus panel buckets read on demand. The contract is `src/lib/history/file.ts`; `parseHistoryFile` checks a file against it with zod and throws `HistoryFormatError` naming the first field that breaks it (`record.projects[6].things[0].kind: unknown kind`). Every object refuses keys it does not know, and every day is checked against the calendar (no `2019-02-30`), so a hand edit or a generator fault cannot pass unseen. The file also holds: project and thing ids appear once, each thing's `project` is the project it sits in, `oneBuilding` names other buildings of the same project, and each shape names a building thing.

### Days

A day is written `YYYY-MM-DD` (`DayText`) and read as the map's integer day (`Day`, days since 1970-01-01 UTC, `src/lib/timelapse/time.ts`) by `dayOfText` (`src/lib/history/days.ts`). A time the record gives only to the month or the year stays that way in the file, as `Recorded`: exactly one of `day`, `month` (`YYYY-MM`) or `year`. `knownFrom` gives the first day it is known true: a day is itself, a month its last day, a year its 31 December. The panel shows it as written.

### The record: what a source supplies

The record part is the contract any source must meet to be shown this way: today the committed history (`reference/`), later perhaps the simulation. It holds facts by thing and lot, no shape, no map type and no engine type.

| Field        | Holds                                                                                   |
| ------------ | --------------------------------------------------------------------------------------- |
| `form`       | `1` (`HISTORY_FORM`); any other is refused                                              |
| `recordDate` | The record's date; the ruler ends and opens here                                        |
| `rulerStart` | `2005-01-01`, when the City's Housing Production rows begin                             |
| `source`     | The keys of the inputs it was made from (`thingsKey`, `projectsKey`)                    |
| `projects[]` | `id`, `name` (searched by Find an address), `bucket` (its panel bucket), `things[]`     |
| `lots[]`     | `LotFacts`: a lot's own clearing from images (`cleared`, `oldBuildingGone`, `Recorded`) |

Every thing has `id`, `project`, `lots` (today's lot ids, one or more) and, where a source states one, `ended: { how, day }` (`withdrawn`, `expired`, `cancelled` ...; `day` null when undated). Then by `kind`:

| Kind         | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `building`   | `filedAs` (`building`, or `alteration` for an alteration drawn new); `homes`, `stories`; the days `filed`, `approved`, `issued`, `authorised`, `workBegan` (inspections), `delivered` (first certificate, else completed); `certificates[]` (`day`, `homes`); `images[]`; `documents[]`; `imageRead` (an image reading names it); `oneBuilding` (the other permits of one building); `homesPermitted`; `finalCertificate`; `city`; `before` and `after` (filed as an alteration) |
| `alteration` | `before`, `after` (the building's homes, not what the permit did); `issued`, `completed`; `city`                                                                                                                                                                                                                                                                                                                                                                                 |
| `demolition` | `issued`, `completed`; `homesRemoved`; `city`                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `case`       | `filed`, `approved`; `homesAppliedFor`; `events` (every member event day, for the two-year rule)                                                                                                                                                                                                                                                                                                                                                                                 |

`city` is the City's Housing Production list for the permit, its `completed` row: `{ netHomes, day }`. Absent means the list does not name the permit. Homes are whole numbers, null where the source has none.

An image event is `{ event, after, by, noWorkSeenBefore? }`: `event` one of `old-building-gone`, `site-cleared`, `work-seen`, `structure-seen`, `work-stopped`, `work-resumed`, `finished-seen`; `by` the later image (the event's day), `after` the earlier one or null. `noWorkSeenBefore: true` marks a stop no image showed work before. A document event is `{ stated, by }`, `stated` one of `ground-broken`, `paused`, `resumed`. The meaning of each is in docs/dev/reference-record.md ("Site events").

### The shapes: the page's own

The shapes part joins the record to a dataset; another source of records would get the same join. It is the page's, not part of the contract.

| Field            | Holds                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `datasetVersion` | The dataset the lots and buildings come from                                                                                              |
| `tileSurveyDay`  | The day the tiles' buildings were surveyed                                                                                                |
| `lots`           | By lot id: `ring`, `anchor` (`[lng, lat]`, the lot's label point), `tileTopM` (the lot's tile roof in metres, null with no tile building) |
| `buildings`      | By building thing id: `by` (`survey`, `generator` or `lot`), `typology`, `stories`, `parts[]` (`ring`, `topM`)                            |

A ring is whole decimetres east and north of an anchor, delta-coded (`x0, y0, x1 - x0, y1 - y0, ...`), open (the first vertex is not repeated). A lot's ring is around its own anchor; a building's rings are around the anchor of its first lot. `ringOf(ring, anchor)` gives `[lng, lat]` vertices within 0.05 m.

### Panel buckets

A project's events, support and sources are too large for the one file, so they sit in bucket files, `panel/<n>.json`, one per `bucket` number. A bucket maps project id to its things (`PanelThing`): each event's name, `when` (`Recorded`, or null), `range.after` for an image range, `support` and `sources[]` (`name`, and `link`, `title`, `quote` where there are some). `parsePanelBucket` reads one, with the same checks.

### Folder key and size

The files are published under a folder named by the first 16 hex characters of the sha256 of `history.json`'s bytes, which the build writes deterministically: the same inputs give the same key, and a published key is never overwritten. The aim is `history.json` under 3 MB compressed.

### The hand-built file

`src/lib/history/fixtures/hand.json` is a small file on fixture-0's 25 lots, one project for each look and rule; `hand-panel.json` beside it is its one panel bucket (bucket 0), one event and one source per thing, image readings with a link. The tests of the rules, the count, the feed and the page's browser tests read it. Thing ids are made up. `tileSurveyDay` is `2023-04-30`, chosen for the file. Lots with a tile building: `3512001`, `3512002`, `3512006`, `3512010`, `3512011`, `3512013`, `3512014`, `3512015`, `3512022`, `0026T001A`, `8711023C`.

fixture-0 has 25 lots and the file needs 27 projects, so a few lots carry two: the alteration-only projects sit on the lots of buildings that start years after their tags end, and the shared lot carries the earlier building by rule.

| Project                                   | Lots             | Shows                                                                                                                                         | Days that matter                                                                                                              |
| ----------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `planning-quiet-return`                   | 3512005          | A case with homes applied for and no building permit: the outline leaves after two quiet years and returns                                    | Filed 2006-04-10; last event 2007-02-01, quiet from 2009-01-31; back 2011-09-15; last event 2012-03-01, quiet from 2014-03-01 |
| `approved-never-begun`                    | 3512007          | Approved, then Permit issued for good: authorised is not a start                                                                              | Approved 2014-03-12; issued 2016-05-04; authorised 2016-05-20; no work                                                        |
| `before-ended-by-start`                   | 3512002          | Start by inspections; the before outline while the tile building (the new one) is hidden; survey shape                                        | Work began 2015-03-02; delivered 2016-11-30; plus 90 days 2017-02-28                                                          |
| `start-images`                            | 8711023C         | Start by images only; no floors before structure-seen                                                                                         | Work seen 2014-06-15 to 2016-06-20; structure 2016-06-20 to 2017-01-15; delivered 2019-03-04                                  |
| `start-authorised-delivered`              | 0026T001A        | Authorised stands in for the start of a building later delivered                                                                              | Authorised 2009-03-20; delivered 2011-01-14                                                                                   |
| `stalled-floors`                          | 3512008          | Stalled with floors: begun by inspections, a document's pause, no image reading                                                               | Work began 2015-03-02; paused 2016-09-01; 6 stories (median 662 days)                                                         |
| `stalled-slab`                            | 3512009          | Stalled with nothing above ground (La Salle's stand-in); month-only stop                                                                      | Cleared by 2016-06-20; work seen by 2016-11 (2016-11-30); stopped after 2017-05, by 2018-02 (2018-02-28)                      |
| `cleared-no-work`                         | 3512012          | Cleared, never stalled: the only stop carries `noWorkSeenBefore`                                                                              | Old building gone by 2014-06-15; stop by 2016-06-20                                                                           |
| `demolition-work-before-clearing`         | 3512018          | Work seen only before the clearing is demolition work: cleared, not stalled                                                                   | Work seen by 2016-06-20; old building gone by 2018-06-15; stop by 2020-06-20                                                  |
| `tape-cleared-start`                      | 3513001          | Tape, then sand, then a new start; a demolition with recorded homes                                                                           | Demolition issued 2014-03-10, completed 2015-01-20 (1 home, City −1); work began 2016-02-01; delivered 2017-12-11             |
| `demolition-never-completed`              | 3512020          | Tape ended by the new start                                                                                                                   | Demolition issued 2014-05-05; work began 2016-04-04; delivered 2018-02-26                                                     |
| `demolition-city-loss`                    | 3512021          | No `homesRemoved`, the City's loss of 2; unknown next with no tile building (stays cleared)                                                   | Issued 2012-01-09; completed 2012-10-01                                                                                       |
| `unknown-next-tile`                       | 3512014          | Unknown next with a tile building: a mark, then the tile building; no homes recorded or listed                                                | Issued 2008-02-04; completed 2009-06-15; mark until 2009-12-12                                                                |
| `alteration-beside-building`              | 3512019          | A listed alteration beside its own new building, counted at the City's +7, not 26 less 16                                                     | Delivered 2017-05-15; alteration completed 2019-01-14                                                                         |
| `alteration-is-building`                  | 3512001          | An alteration that is itself the new building (listed +40, counted once as a building); an unlisted 0 to 40 alteration (the crane) on its lot | Work began 2021-03-01; delivered 2024-02-15 (after the survey); crane permit completed 2024-04-01                             |
| `finished-on-images`                      | 3512022          | Finished on images only: drawn completed, not counted                                                                                         | Finished seen after 2017-03, by 2018-06-15                                                                                    |
| `month-only-image`                        | 3512006          | A start known only to the month                                                                                                               | Work seen by 2017-02 (2017-02-28); structure by 2017-08; delivered 2018-11-20                                                 |
| `ended-and-delivered`                     | 3512010          | A stated ending with a delivery: delivered wins                                                                                               | Delivered 2017-02-10; expired 2018-01-05                                                                                      |
| `alterations-listed`                      | 3512011          | Listed alterations +4 (2 to 10) and −1 (5 to 3): the list's net, not before and after                                                         | Completed 2008-05-20 and 2010-07-12                                                                                           |
| `short-certificates-city-at-permit`       | 3512011          | Certificates 15 of 20 permitted; the list says 20: 5 more on the final certificate's day                                                      | Work began 2022-02-07; certificates 2024-03-04 (10), 2024-08-12 (5, final)                                                    |
| `alteration-pair-3590117`                 | 3512013          | Two permits 4 to 8 on one lot and day, only one listed (+4): counted once                                                                     | Both completed 2009-10-05                                                                                                     |
| `short-certificates-city-at-certificates` | 3512013          | Certificates 15 of 18 permitted; the list agrees with the certificates                                                                        | Work began 2022-04-04; certificate 2024-05-06                                                                                 |
| `alteration-net-zero`                     | 3512015          | A listed alteration with net 0: no tag                                                                                                        | Completed 2011-04-11                                                                                                          |
| `short-certificates-silent`               | 3512015          | Certificates 24 of 30 permitted; the list does not name it                                                                                    | Work began 2022-01-10; certificates 2024-06-03 (20), 2024-11-18 (4, final)                                                    |
| `homes-city-only`                         | 3512016          | No homes but the City's (24); shape the lot ring; the earlier building of the shared lot                                                      | Authorised 2007-02-20; delivered 2009-05-12                                                                                   |
| `two-lot-shared`                          | 3512016, 3512017 | A two-lot building, one lot shared: nothing hidden on either, marked from start to delivery + 90                                              | Work began 2015-09-14; delivered 2018-06-25; plus 90 days 2018-09-23                                                          |
| `one-building-paused-resumed`             | 3512023, 3512024 | A `oneBuilding` pair (30 Van Ness's stand-in) on two lots, drawn and counted once; paused and resumed by documents                            | Work began 2015-11-02; paused 2017-06-01; resumed 2018-09-04; certificates 2021-04-01 (60), 2021-10-01 (40)                   |

Shared lots, and why their days do not confuse each other:

- 3512011, 3512013, 3512015: the alteration tags (180 days from 2008-05-20, 2010-07-12, 2009-10-05, 2011-04-11) end years before the building on the lot starts (2022), and that building is delivered after `tileSurveyDay`, so the tags sit above the old tile building, which stands until the start.
- 3512001: the crane alteration is in the same project as the building and changes nothing on the map.
- 3512016: `homes-city-only` is delivered in 2009 and nothing is demolished after, so `two-lot-shared`, starting in 2015, shares the lot by rule.
