# Brief: one worked case, read for its days and figures

You are reading one site's permits and Planning cases in outside documents and writing down the days
and the homes they give, as a careful reader would, quoting each. Your file becomes a test that holds
the history to the documents, so it must come from the documents and not from any program's output.

## Rules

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

For each thing (a permit or a Planning case) the case holds, the days a document gives for these
events, as `events`:

- `permit-filed` (application filed), `permit-issued` or `authorised` (permitted), `work-began`,
  `first-certificate` and `final-certificate` (a certificate of occupancy or of final completion;
  the first and the last of a building's), `permit-completed`, and for a demolition its completed
  day.
- For a Planning case: `application-filed` and `entitlement-approved`.
- One event per entry. Give exactly one of `day` (YYYY-MM-DD), `year` or `absent`.
  - `day`: only where a document gives the day. Quote the line, 300 characters at most, exactly.
  - `year`: only where a document gives only a year. Never write a day inside it.
  - `absent`: where you looked and no document gives the event. `document` and `quote` are null;
    `note` says where you looked.
- A building may hold several certificates, on different days. Name each by `event`:
  `certificate` with the `day` the document gives; the history holds it when any of the building's
  certificates is within 31 days of it. `first-certificate` and `final-certificate` are the
  earliest and the latest.

The homes at each event, as `figures`: `{ thing, event, figure, value, document, quote }`, `figure`
the name the document's line has (units, dwelling units, net units), `value` the number the
document states for that event's certificate or permit alone. A certificate's homes are that
certificate's own units; do not add a building's certificates. For one of several certificates,
add the `day` of the certificate.

The project's lines, as `lines`, only where a document states them: `{ thing, line, value,
document, quote }` with `thing` one member of the project and `line` one of `homesEntitled`,
`homesPermitted`, `homesDelivered`, `homesAltered`, `homesRemoved`. `homesDelivered` is the sum of
the units of all the building's certificates.

Where the site has had several buildings or a demolition, the site's order, as `sites`:
`{ lot, order }`, `order` the things standing on the lot from the earliest to the latest, as
`{ type, id }`. Give it only where documents give the days that put them in order.

## The file

`case` (the case id; the file is named for it), `read` (today), `events`, `figures`, `sites`
(a list, empty if none), `lines` (a list, empty if none). `document` is
`{ title, publisher, url, retrieved, sha256, text }`, `text` the text hash `findings fetch` printed
or null. Quotes are at most 300 characters.
