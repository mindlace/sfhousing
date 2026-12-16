# Brief: does this alteration put up a new building

You are reading permits in San Francisco's public records that are filed as alterations and add 10
or more homes to a lot with none, and writing down, for each, whether the work puts up a new
structure or changes a building that already stands, as a careful reader would. Your file becomes
the test of a bar, so it must come from the records and public documents, not from any program's
answer.

## Rules

- Work in the repository you were started in. Change one file only:
  `reference/known/new-structure.json`. Do not commit.
- Do not read `reference/data/new-structure/`, and do not run `history structure ask` or
  `history structure known`. Do not read `reference/data/judgments/`, `reference/data/not-homes/`
  or `reference/data/groups/`. Read no answer of Jev's.
- Your list is the permits the controller hands you from the sample
  (`history structure known --sample`), each as a thing key, with the band and the chance taken
  off, and `permit:201912139539` (30 Van Ness). Take no hint from their order.
- Read each permit whole with
  `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts history show permit:<number>`
  (its events, figures and lots, and what else happened on its lots) and
  `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts claims permit:<number>`
  (every description, address, lot, figure by source, day and status). `history show lot:<lot>`
  lists everything on the lot in the order it happened.
- Where the record does not settle it, find a public document that does: the Planning
  Department's case report or decision, a Building Department record, the developer's or the
  City's project page. Record it in `document`. 30 Van Ness is read as `yes` only on its documents.
- `yes`: the work builds a building that did not stand before: on an empty lot or a parking lot,
  after a demolition, or over a kept facade or a kept podium. A tower over an old front is a new
  structure.
- `no`: the work changes a building that still stands: converting it to homes (an office, a hotel,
  a warehouse, a school), adding storeys to it, or dividing or adding homes within it.
- `unsure`: neither the record nor a document you can find settles it.
- Name no person, in `why` or anywhere else: a firm or an agency may be named.

## The file

`alterations`: a list with one entry for each permit, each
`{ thing, newStructure, why, document? }`:

- `thing`: the key as `claims` prints it, `permit:<number>`.
- `newStructure`: `yes`, `no` or `unsure`.
- `why`: one line, from the record or the document: what the description, the lot's history or the
  document shows.
- `document`: `{ title, url }`, where the record is unclear and a public document settles it.

One entry for each permit, once, sorted by `thing`. At least 30 entries that are not `unsure`. The
file is formatted as Prettier formats JSON.
