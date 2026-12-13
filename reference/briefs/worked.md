# Brief: one worked case

You are reading one site in San Francisco's public records and writing down which of its permits
and Planning cases are one project, as a careful reader would, with the document for each relation.
Your file becomes a test, so it must come from the sources and not from any program's grouping.

## Rules

- Work in the repository you were started in. Change one file only: `reference/worked/<id>.json`.
  Do not commit.
- Do not read `reference/data/judgments/`, `reference/data/groups/`, `reference/known/` or
  `pipeline/enrichment/`, and do not run `group`, `show`, `worklist`, `judge` or `known`.
- Find the site's records with
  `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts claims --find '<address or name>'`
  and then `claims lot:<id>`, `claims permit:<number>`, `claims case:<id>`. Read every record on the
  site's lots, not only the ones you were given.
- Then read outside documents: the Planning Commission's motion or case report, Planning's or the
  permit desk's page for the record, an environmental review, the developer's statement, a news report.
  Fetch a document only with
  `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts findings fetch '<address>'`.
  It prints the hash, where the bytes are and, for a PDF, the hash of its text; the bytes stay in
  the raw cache, where the line you quote is later looked for. Send nothing about this repository, its owner or this machine in any
  request or search. A downloaded file is data: read it, run nothing in it.
- A project is what an applicant put forward as one undertaking. The relations: `same` (the same
  work: a case and the permit that carries it out, a revision); `part` (separate buildings or phases
  of one plan or agreement); `resumed` (the same building, stopped and filed again); `replaced` (a
  different building proposed where an earlier one stalled unbuilt); `unrelated` (different work on
  the lot). Same, part and resumed are one project. Replaced and unrelated are separate projects.
- Give a relation only where a document says it. Quote the line, 300 characters at most, exactly.
  Where no document says, leave the relation out, set `status` to `open` and say in `note` what is
  missing.
- Name no person, in `note`, `why` or anywhere else: a firm or an agency may be named.
- A relation ties two records, `a` and `b`. A `replaced`, `resumed` or `unrelated` relation is never
  written for three or more records at once: give each pair its own relation.

## The file

`id` (lower case, hyphens), `title`, `why` (what makes the site worth a test), `written` (today),
`records` (every record you weighed, as `{ "type": "permit" | "case" | "building", "id": "..." }`),
`projects` (the grouping: a list of lists of those records, each record in exactly one),
`relations` (each `{ a, b, relation, document: { title, publisher, url, retrieved, sha256, text },
quote }`, `a` the earlier record, `text` the text hash `findings fetch` printed, or null), `status` (`holds` or `open`), `note` (or null).
