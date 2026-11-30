(Report as returned in the implementer's final message; written here by the controller.)
Status: DONE_WITH_CONCERNS. Commit ad939174 feat(project-records): join affordable records by lot, address and link; their applications.
Tests: joins.test.ts + applications.test.ts 16 passed; prettier, eslint clean. RED reconstructed (implementation moved aside -> "Cannot find module"; restored -> pass).
Files: pipeline/lib/affordable-records/{address,join,applications}.ts; pipeline/test/affordable-records/{joins,applications}.test.ts. No existing test edited.
Concerns:
1. staffApplication takes the 4% round's year from the meeting date (award year), not the application number (CA-22 awarded 2023 -> 2023 round).
2. applicationKey = normalised State application number when given, else programme|round. MOHCD applications carry no State number (TranscribedApplication has none) -> Task 5 must pass it or keys differ.
3. joinTo returns by:'link' when a link selects among several lot/address candidates or is the only match; BuildError when a probe is linked to more than one candidate.
4. workbookApplications takes units/construction/stage/project from an application's first row, counts rows; reads the nine existing columns only (the three new ones are Task 4).
5. recordedApplication throws BuildError for a programme failing isProgrammeId (not asked by brief).
# Task 3 report

Implemented address.ts, join.ts, applications.ts and their tests (commit ad939174). 16 tests passed; RED was captured after the fact (modules missing). Concerns as reported in the first hand-back: meeting year used for 4% staff rounds; `applicationKey` keyed by State number else programme|round; joinTo returns by 'link' when a link decides; workbookApplications reads the nine existing columns only; recordedApplication throws on a non-programme id.

## Fix round 1
Changes (applications.ts, applications.test.ts):
- Added `SourcedApplication` and `mergeRecordApplications(apps)` returning `{ applications, notes }`. Within one record, entries with the same programme and round are one application. The entry with the State number decides on outcome, dollars and day; empty values (null, 'unknown') fill from the other; a real disagreement keeps the numbered source and adds a note naming both sources. Two different State numbers in one programme and round stay two applications; an unnumbered entry then joins the first numbered one, with a note.
- `workbookApplications` throws a BuildError naming the application when rows differ in credit, year, construction or stage.
- Tests: replaced the MOHCD/staff key test (MOHCD side now has no number); added the disagreement note, two distinct numbers, and the differing workbook rows.
Command: `npx vitest run --project pipeline pipeline/test/affordable-records/` : 53 passed (all of the directory). eslint and prettier clean.
Other Minors left as instructed. `applicationKey` is kept.
