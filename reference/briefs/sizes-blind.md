# Brief: how much floor a building or a job has

You are reading building permits in San Francisco's public records and writing down, for each, how
many square feet of floor the building has, or the job adds, takes away or changes in use. Your file
is the test of what a program made of the same records, so it must come from the records and public
documents, not from the program.

## Rules

- Work in the repository you were started in. Write one file only: the one the controller names. Do
  not commit.
- In the repository open this brief and nothing else, and no other reader's file anywhere. Of
  `reference/cli.ts` run the one command below and no other: `sizes`, `history`, `show`, `worklist`
  and `known` print what a program made of these records.
- Read each permit with
  `source ~/.nvm/nvm.sh && nvm use && npx tsx reference/cli.ts claims permit:<number>`: every line
  that the public sources hold of it. `claims case:<number>` prints a Planning case, and
  `claims --find <text>` finds records by an address or a number. Read each one yourself: no script
  gives an answer.
- Then look for documents: the Planning Department's case report, motion or plans, the Assessor's
  roll in the City's open data, a certificate, the architect's, the builder's or the owner's page, a
  report of a sale or a lease, an energy report. Search by address, permit number or case number
  alone, and tell no site what the search is for. Where a site refuses you, use another source.
- Two sources that agree and do not copy each other are better than one. Where they differ, give the
  figure of the one nearest to the building as built, and let the low and the high take in the others
  that may be right.
- `sized: false` is a good reading. It is right where nothing says how large the floor is; a guess is
  not. An estimate from drawn or stated measures (a width by a depth, a floor's size by its stories)
  is a size, with a range that fits it: say so in `why`.
- Name no person anywhere: a firm or an agency may be named. No telephone number, no e-mail address.

## What to size

A building's permit (your list says `building`) is of a new building: all of its floor when it was
done, by use. A job's permit (`job`) is of work on a building that stands: only the floor that this
job adds, takes away, or moves from one use to another. Floor that is refitted, repaired or divided
and keeps its use is none of these, and where that is all the job does, every part is 0 and `sized` is
true.

Floor is gross: walls, halls, stairs and lobbies are in it. Parking is not: leave it out, and where a
figure has it in and nothing says how much, say so in `why` and let the low reach down for it. Decks,
roofs and yards are not floor. A basement is, where it is used for more than parking.

Two of the permits may be of one project: size what each permit's own building or job has, never the
whole project's figure for one of several buildings.

The uses: `housing` (homes, group housing, residential hotels), `office`, `retail` (shops,
restaurants, bars, gyms, personal services), `hotel` (tourist hotels), `industrial` (production,
storage, repair, wholesale), `medical` (clinics, medical offices, hospitals), `institutional`
(schools, museums, churches, arenas, civic buildings), and `unknown`. Floor made from a garage has
`parking` as the use before.

## The file

```json
{
  "readings": [
    {
      "id": "permit:<number>",
      "sized": true,
      "total": { "squareFeet": 0, "low": 0, "high": 0 },
      "added": [{ "use": "housing", "squareFeet": 0, "low": 0, "high": 0 }],
      "removed": [],
      "moved": [{ "from": "parking", "to": "housing", "squareFeet": 0, "low": 0, "high": 0 }],
      "documents": [{ "title": "<title>", "url": "https://..." }],
      "why": "<one or two lines>"
    }
  ]
}
```

- A building has `total` and, under `added`, its floor by use where that is known; `removed` and
  `moved` are empty. A job has `total` null.
- `sized: false`: `total` null and the three lists empty; `why` says what was looked at.
- `low` and `high`: what the sources leave open. One stated figure of the building as built has both
  within a tenth of it.
- `why`: which source gives the figure, what it measures, and what makes the range.

One entry for each id, once, sorted by `id`. Format the file with `npx prettier --write <file>`.
