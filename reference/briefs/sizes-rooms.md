# Brief: how a building's rooms are let

You are reading building permits in San Francisco's public records and writing down for each how the
building's rooms are let, before the work and after it: to guests by the night, to people who live
there, or both. Your file becomes the test of a bar, so it must come from the records and public
documents, not from any program's answer.

## Rules

- Work in the repository you were started in. Write one file only: the one the controller names. Do
  not commit.
- Your list is ids alone. Take no hint from their order or their kinds, and do not ask how they were
  picked.
- In the repository open this brief and nothing else, and no other reader's file anywhere. Of
  `reference/cli.ts` run the two commands below and no other: `history show`, `show`, `worklist` and
  `known` without `--state` print what a program made of these same records.
- The guide, the questions and the meaning of each answer below are what the program is told too,
  word for word: keep to them. Only the right to look up public documents, and to answer `unsure`,
  is yours alone.
- Read what is shown of each id with
  `source ~/.nvm/nvm.sh && nvm use && npx chreode run -- npx tsx reference/cli.ts sizes rooms known --state <id>... > <file>`
  (all your ids in one call; the file goes into a temporary folder outside the repository). It
  writes a line of JSON for each id, in the order you gave them; a line that starts with `[chreode]`
  is the queue's. The command may wait its turn for several minutes: give it a time limit of ten,
  and check that the file has a line for each id. The lines are long, so print one record at a time,
  laid out, and read none cut short; the first is
  `grep -v '^\[chreode' <file> | sed -n 1p | python3 -m json.tool --no-ensure-ascii`
- Read each one yourself, every description whole: no script and no pattern gives an answer.
- `npx tsx reference/cli.ts claims <type:id>` prints every line the public sources hold of one more
  record, such as `claims permit:<number>` or `claims case:<number>`, where a description names one.
- Where the records do not settle it, look for a public document that does: the Planning
  Department's case report or motion, a Building Department record, the project's page. Search by
  address, permit number or case number alone, and tell no site what the search is for. Name the
  document in `why` and list it in `documents`.
- The number of another record in a description may be mistyped, or of other work: see that the work
  agrees before you use that record.
- Search for every building by its address and its name: the hotel's own page, Planning's cases, the
  City's list of residential hotels, the pages of supportive housing.
- An `unsure` is a good reading. It is right wherever the records and what you can find do not
  settle the question; a guess is not. An unsure reading moves no bar. But see `not_said` below.
- Name no person, in `why` or anywhere else: a firm or an agency may be named. Write no telephone
  number and no e-mail address.
- Write no size in `why` or in a document's title: no number of square feet, from a record or a
  document. Say which floor you mean in words.

## What is shown

`permit` is all that San Francisco's public records hold of one piece of building work:
`descriptions` of it, each whole, with the `sources` that wrote it; addresses; lots as written and
`sites`, the same lots by today's numbers; figures by source (homes, stories, cost, square feet by
use); facts such as the permit's type (1 and 2 a new building, 3 and 8 an alteration, addition or
repair, 6 a demolition); dated events and statuses.

`form` is what the permit's form states, before the work and after it: the use, the occupancy codes,
the stories and the homes. The form is often careless.

A form or occupancy code alone settles nothing about how the rooms are let, whether it names one
kind or both: with nothing else in the records, answer `not_said`. Nearly every hotel's form and
code name both a hotel and homes: the code R-1 was hotels, and before 2008 apartments too. The
building's own name, or a tied record of the same building, may settle it.

`with` holds the records a public source ties to this permit, such as its Planning case. A tied
record may cover many buildings and permits: take from it only what it says of the building at this
permit's addresses; its homes and floor figures are of its whole project.

In San Francisco a residential hotel, also called an SRO, is one whose rooms people live in, and one
building can hold such rooms beside rooms for tourists. Dwellings people live in, apartments and
condominiums, owned or rented, count as `homes`, and so does a City shelter. Beside rooms let to
guests by the night, homes make `both`.

A cancelled, withdrawn or expired permit is read as if its work were done. Neither answer is of the
building today: the first is of it just before the work, the second just after. Where a permit makes
lawful a use that is already there, before the work means the use it changes from, not the one
already there. On a building that stands, the rooms after the work are let as they were before it,
unless the records say that the work changes it. A new building has `none` before the work; after
it, the answer is what it is built as, or `not_said`. A building the work demolishes has `none`
after it. Answer `not_said` where nothing in the records says how the rooms are let.

## The questions

Each id of your list has two questions, and each gets an entry of its own.

- `<id>#rooms_1`: Before this permit's work, how are the building's rooms let?
- `<id>#rooms_2`: When this permit's work is done, how are the building's rooms let?

The answers:

- `night`: To guests by the night: a tourist hotel, motel or inn
- `homes`: To people who live there: a residential hotel, group housing, supportive housing or
  apartments
- `both`: Some of each, as separate rooms
- `none`: It has no rooms to let
- `not_said`: The records do not say how the rooms are let
- `unsure`: The records or a document speak of the rooms, and you still cannot tell which of these
  it is.

Where a public document says how this building's rooms were let at the time, answer what it says,
though the records are silent. `not_said` is for where neither says it: a reader who finds nothing
answers `not_said`, not `unsure`.

## The file

```json
{
  "readings": [
    {
      "id": "permit:<number>#rooms_1",
      "right": "<night, homes, both, none, not_said or unsure>",
      "why": "<one line>",
      "documents": [{ "title": "<title>", "url": "https://..." }]
    }
  ]
}
```

- `id`: the id as you were given it, `#` and the question.
- `why`: one line, from the records or a document: what the building is and what tells how its rooms
  are let on that side of the work.
- `documents`: the public documents the answer rests on, `[]` where the records alone settle it.

Two entries for each id, once each, sorted by `id`. Format the file with
`npx prettier --write <file>`.
