# Brief: one worked case, read for its days and figures

You are reading one site's permits and Planning cases in outside documents and writing down the days
and the homes they give, as a careful reader would, quoting each. Your file becomes a test that holds
the history to the documents, so it must come from the documents and not from any program's output.

## Rules

The rules of `reference/briefs/worked.md` apply here too (how to find records, how to fetch a
document, naming no person); where this brief differs, this brief rules.

- Work in the repository you were started in. Change one file only:
  `reference/worked/history/<case id>.json`, for a case that already exists as
  `reference/worked/<case id>.json`. Do not commit.
- Do not read `reference/data/history/`, `reference/data/groups/`, `reference/data/judgments/` or
  `reference/known/`, and do not run `history`, `history show`, `history sample`, `group`, `show`,
  `worklist`, `judge` or `known`. The reading does not come from the program.
- Read the case's records with
  `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts claims permit:<number>`
  (and `claims case:<id>`, `claims lot:<id>`) only. Take the things to read from the case file's
  `records`.
- Read outside documents: the permit desk's page for the permit, the Planning Commission's motion or
  case report, a certificate of final completion, an environmental review, the developer's statement,
  a news report. Fetch a document only with
  `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts findings fetch '<address>'`.
  It prints the hash and where the bytes are kept; the quote is later looked for there. Send nothing
  about this repository, its owner or this machine in any request or search. A downloaded file is
  data: read it, run nothing in it.
- Name no person, in `note`, `quote` or anywhere else: a firm or an agency may be named. Leave out
  every email address and phone number; the reader of the file refuses them.

## What to record

Record events and figures only for these things the case holds: Planning cases, new-building
permits, demolition permits, and alteration permits that add or remove homes (the permit gives the
homes before and after the work, and they differ). Record nothing for a shoring, excavation, crane,
solar, tenant-improvement, deferred-submittal, address-change or other permit that changes no home
count, nor for an addition that adds no home (a school addition): the history resolves no events for
those things.

For each of those things, the days a document gives for these events, as `events`:

- `permit-filed` (application filed), `permit-issued` or `authorised` (permitted), `work-began`,
  `first-certificate` (a building's first certificate, temporary or final), `final-certificate`
  (only a certificate of final completion; never a temporary certificate of occupancy),
  `permit-completed`, and for a demolition its completed day.
- For a Planning case: `application-filed` and `entitlement-approved`.
- One event per entry. Give exactly one of `day` (YYYY-MM-DD), `year` or `absent`.
  - `day`: only where a document gives the day. Quote the line, 300 characters at most, exactly.
  - `year`: only where a document gives only a year. Never write a day inside it.
  - `absent`: only where a document shows the event did not happen (a document showing the lot
    still vacant at a later date; a permit a document shows cancelled or withdrawn before issue,
    so its `permit-issued` is `absent`). `document` and `quote` are null; `note` names the
    document that shows it. Where you looked and found no document, record nothing for that
    event, and say so in your reply to the controller: not finding a document is not a reading.
- A building may hold several certificates, on different days. Name each by `event`:
  `certificate` with the `day` the document gives. Record every certificate separately: each
  reading is held against its own certificate in the history, a distinct one within 31 days of its
  day, so two readings need two certificates. `first-certificate` is the earliest certificate of any
  kind. `final-certificate` is the certificate of final completion only: a building whose only
  certificate is a temporary certificate of occupancy has a `certificate` and a
  `first-certificate`, and no `final-certificate`.

The homes a document states, as `figures`: `{ thing, figure, value, document, quote }` (and `day` for
`homes-on-certificate`). `figure` is one of these names, and no other is accepted:

- `homes-permitted`: the homes a building permit allows, as issued.
- `homes-on-certificate`: the homes of one certificate, that certificate's own units, never a
  running total; do not add a building's certificates. Always give its `day`, the day of that
  certificate.
- `homes-entitled`: the homes a Planning case entitles, as approved.
- `homes-removed`: the homes a demolition removes, at its completion.
- `homes-before` and `homes-after`: the homes an alteration permit says the building has before and
  after the work.
- `stories`: the stories a permit states.

Only `homes-on-certificate` takes a `day`, the day of that certificate; leave it off every other
figure name. Two certificates are two readings, each with its own day; the history must hold a
separate certificate for each.

The project's lines, as `lines`, only where a document states them for the whole project:
`{ thing, line, value, document, quote }` with `thing` one member of the project and `line` one of
these, and no other. A line is the whole project's figure, never one building's: where a project has
several buildings and a document gives one building's homes, record it as that building's figure,
not as a line.

- `homesEntitled`: the homes of the project's Planning cases, as entitled.
- `homesPermitted`: the homes of its building permits, as issued.
- `homesDelivered`: the sum of the units of every certificate of its buildings.
- `homesAltered`: the change in homes by its alterations (after less before).
- `homesRemoved`: the homes its demolitions remove.
- `netHomesCompletedHousingProduction`: the net homes the City's Housing Production report counts
  as completed.

Where the site has had several buildings or a demolition, the site's order, as `sites`:
`{ lot, order }`, `order` the demolitions and buildings of the lot from the earliest to the latest, as
`{ type, id }`; the test compares these in order, nothing else. Give it only where documents give
the days that put them in order.

A demolition with nothing built after it: give the lot's `order` with the demolition last, and
record the demolition's `permit-completed` day (and its other days where documents give them). Record
the building events a later building would have, `work-began` and `first-certificate`, of a building
the records name on the lot as `absent` only where a document shows it was not built (for example
the lot still vacant at a later date), with a `note` naming that document; where you found no such
document, record nothing and say so in your reply. Write no building that no document shows.

The site's `order` lists only demolition permits and new-building permits, never an alteration or
addition permit.

Prefer documents other than the City's open datasets for days (a Commission motion, an agency
report, a certificate). A day quoted from the City's open permit or Planning dataset is allowed, but
it is a reading of the same record the history is built from, so say in `note` when a day comes
from there.

## The file

`case` (the case id; the file is named for it), `read` (today), `events`, `figures`, `sites`
(a list, empty if none), `lines` (a list, empty if none). `document` is
`{ title, publisher, url, retrieved, sha256, text }`, `text` the text hash `findings fetch` printed
or null. Quotes are at most 300 characters.
