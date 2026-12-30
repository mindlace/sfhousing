# Brief: whether a change of use takes the whole building

You are reading building permits in San Francisco's public records that change what floor is used
for, and saying of each whether the whole building changes its use or a part of it. Your file
becomes the test of a bar, so it must come from the records and public documents, not from any
program's answer.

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
  `source ~/.nvm/nvm.sh && nvm use && npx chreode run -- npx tsx reference/cli.ts sizes whole known --state <id>... > <file>`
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
- Search for the building by its address and its name: Planning's cases, a page on its history, a
  report of its sale or of its new use. A document that says who else was in the building, or what
  the rest of it was used for, at the time of the permit settles much.
- An `unsure` is a good reading. It is right wherever the records and what you can find do not
  settle the question; a guess is not. An unsure reading moves no bar.
- Name no person, in `why` or anywhere else: a firm or an agency may be named. Write no telephone
  number and no e-mail address.
- Write no size in `why` or in a document's title: no number of square feet, from a record or a
  document. Say which floor you mean in words.

## What is shown

`permits` are the building permits that a program takes for one job, most often a single one. Each
is all that San Francisco's public records hold of it: `descriptions`, each whole, with the
`sources` that wrote it; addresses; lots as written and `sites`, the same lots by today's numbers;
figures by source (homes, stories, cost, and square feet by use where a list gives them); facts such
as the permit's type (1 and 2 a new building, 3 and 8 an alteration, addition or repair, 6 a
demolition); dated events and statuses. `form` is what the permit's form states before the work and
after it, [before, after]: the use, the occupancy codes, the stories and the homes. The form is
often careless, and does not say whether it speaks of the whole building or of the space the work is
in. What the use was and what it becomes is to be read from the words and the form, and a permit may
say neither.

`roll` is what the Assessor's roll lists on the job's lots, by today's numbers, in one `year`;
`when` says whether that is before the work or after the permit was filed, when a roll can show the
work already done. It gives the square feet of floor, in all and `by_use`, the stories, the homes
and the year built. It counts all that stands on the lots, at times more than one building. The use
it gives to floor can be out of date, and it can leave out floor or homes. Where there is no `roll`,
none is held.

`planning_case`, where there is one, is a Planning case that a program takes to be of this work, and
it can be wrong. Of several it is one that states floor other than parking, if any does, and of
those the one approved last, or the first by its number where no approval is known; `other_cases`
says how many more there are. It gives its `descriptions`, whole; its dated events in `days`; and
`floor`, the square feet that it states by use, [before, after] the work. There null is a side that
the case leaves blank, which is not 0, and a use with no floor on either side is left out; where
there is no `floor`, the case states none. The case may speak of more work than this job's, or of
the whole site: it is evidence only where it describes this change.

`other_changes` are other jobs on the same lots, filed within three years before or after this one,
that a program reads as changing a use, and it can be wrong: their `permits`, how far apart they
were `filed`, and their `descriptions`.

The building is the one that stands at the permit's address, as it stood before the work. Its whole
use changes where all of its floor in use goes to another use, whatever it held before: one use or
several, and one use after or several. Only a part changes where any of its floor keeps the use it
had: a job that takes one floor, a suite, a shop, a unit or a room is of a part, and so is one that
leaves a shop on the ground floor as it is. Parking, stairs, lobbies and the storage that serves
another use are not uses of their own: they may stay as they are in a building that changes whole. A
warehouse is a use. Floor that the work adds does not count. A new use that comes beside the old
one, such as an office in a home, is of a part.

Words like "all windows", "all restrooms", "all floors sprinklered" or "entire roof" say how far a
repair goes, and nothing of how much changes its use. Several jobs may change a building between
them, each its own part: each is then of a part. Several permits for the same change of the whole
building are each of the whole. A cancelled, withdrawn or expired permit is read as if its work were
done. Where a permit makes lawful a use that is already there, the change is from the use it had
before that.

Where the words name no part and do not say whole, weigh all that is shown: the floor and the
stories of the building, how many uses it holds, the homes before and after, the floor that the
records state for the change, what else is on the lot and what the work costs. A small cost for a
large building is a sign of a part. A form that names one use before and another after does not
settle it alone.

## The question

Does this job change the use of the whole building, and not of a part of it?

- `yes`: The whole: all of the building's floor in use goes to another use, and no use that was
  there stays in any of it.
- `no`: A part: a floor, a suite, a shop, a unit or a room changes its use, or some of the
  building's floor keeps the use it had.
- `unsure`: The records and what you can find do not settle it.

Where a public document says how much of the building changed its use, answer what it says, though
the records are silent.

## The file

```json
{
  "readings": [
    {
      "id": "permit:<number>",
      "right": "<yes, no or unsure>",
      "why": "<one line>",
      "documents": [{ "title": "<title>", "url": "https://..." }]
    }
  ]
}
```

- `id`: the id as you were given it.
- `why`: one line, from the records or a document: what the building is, and what tells that all of
  it changes or that a part does.
- `documents`: the public documents the answer rests on, `[]` where the records alone settle it.

One entry for each id, once, sorted by `id`. Format the file with `npx prettier --write <file>`.
