# Brief: which floor a stated size measures

You are reading building permits in San Francisco's public records that state one size or several in
square feet, and writing down, of each size, which floor it measures and what that floor was used
for before, and of each two sizes, whether they measure the same floor. Your file becomes the test
of three bars, so it must come from the records and public documents, not from any program's answer.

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
  `source ~/.nvm/nvm.sh && nvm use && npx chreode run -- npx tsx reference/cli.ts sizes figures known --state <id>... > <file>`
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
- An `unsure` is a good reading. It is right wherever the records and what you can find do not
  settle the question; a guess is not. An unsure reading moves no bar. But see `not_said` below for
  the use before.
- Name no person, in `why` or anywhere else: a firm or an agency may be named. Write no telephone
  number and no e-mail address.
- Write no size in `why` or in a document's title: no number of square feet, from a record or a
  document. Say which floor you mean in words.

## What is shown

`permits` is one building permit of San Francisco's public records, or several that look to be of
one job.

Each is all that the records hold of it: `descriptions`, each whole, with the `sources` that wrote
it; addresses; lots as written and `sites`, the same lots by today's numbers; figures by source
(homes, stories, cost); facts such as the permit's type (1 and 2 a new building, 3 and 8 an
alteration, addition or repair, 6 a demolition); dated events and statuses.

`form` is what the permit's form states before the work and after it, [before, after]: the use, the
occupancy codes, the stories and the homes. The form is often careless.

`figures` are the sizes to answer about: `written`, the number as a description or a list writes it;
`permit`, the permit it is of; `in_words`, the words around it, where one text writes the same
number twice; and `source`, where a list gives it and not a description. `adds_up`, where given,
says which figures add up exactly to another.

A cancelled, withdrawn or expired permit is read as if its work were done. Answer for a figure as
the text uses it, not for what the work as a whole does.

One floor is often told more than once: a total and then its storeys or units, or the same size
again in a revision. Figures that add up to another are its parts, but a sum can be chance: the
words decide. Rooms, units or storeys listed one by one, none of them a total of the others, are
apart. A unit that the work makes is added floor where it is built on, and converted floor where it
is made of floor that stands. The size of a new building is a whole size after the work.

## The questions

Each id of your list has several questions, and each question gets an entry of its own. Of the
figures `figure_1`, `figure_2` and so on that its line shows:

- `<id>#role_<n>` and `<id>#use_before_<n>` for every figure, `<n>` its number.
- `<id>#relation_<n>_<m>` for every two of them, the smaller number first: `<n>` is the first figure
  and `<m>` the second. An id with one figure has none.

So an id with one figure has 2 entries, with two figures 5, with three 9, with four 14. Answer all
of them, also where one seems to follow from another. Each answer is one of the names below, or
`unsure`.

### `relation_<n>_<m>`

How does the floor that the first figure measures stand to the floor that the second figure
measures?

- `same`: It is the same floor, stated twice
- `first_in_second`: The floor of the first figure is one part of the floor of the second figure,
  such as a storey, a unit or a room of a total
- `second_in_first`: The floor of the second figure is one part of the floor of the first figure,
  such as a storey, a unit or a room of a total
- `apart`: They are two floors, and neither holds the other, such as rooms, storeys or units listed
  one by one: together they are more floor than either

### `role_<n>`

Which floor does the figure measure?

- `added`: New floor that the work builds onto what stands, or one part of it: an addition, a room
  or a new unit built on
- `removed`: Floor that the work takes away
- `converted`: Floor that stands already and goes from one use to another, such as a garage or a
  basement made a new unit or rooms to live in
- `whole_after`: The finished size, the floor that was there before with the new: all of a building,
  of a use, or of a unit that stood before and is enlarged; or the size of a new building. Not the
  size of a unit, a room or a storey that the work makes
- `whole_before`: All the floor of a building, a unit or a use as it stands before the work: an
  existing size

### `use_before_<n>`

What was the floor that the figure measures used for before the work?

- `housing`: Homes, group housing, residential hotels
- `office`: Offices
- `retail`: Shops, restaurants, bars, gyms, personal services
- `hotel`: Tourist hotels
- `industrial`: Production, storage, repair, wholesale
- `medical`: Clinics, medical offices, hospitals
- `institutional`: Schools, museums, churches, arenas, civic buildings
- `parking`: Garages, carports and parking spaces, and a home's own storage, basement or attic
- `new`: Nothing: the floor was not there before, and the work builds it
- `not_said`: The floor was there, and the records do not say what it was used for

Where a public document tells the use and the records do not, answer the use. `not_said` is for
floor that stood and of which neither tells it. `unsure` is for where they speak of it and you still
cannot tell, and for a figure that takes in old floor and new where no one answer fits both.

## The file

```json
{
  "readings": [
    {
      "id": "permit:<number>#role_1",
      "right": "<one of the names above, or unsure>",
      "why": "<one line>",
      "documents": [{ "title": "<title>", "url": "https://..." }]
    }
  ]
}
```

- `id`: the id as you were given it, `#` and the question.
- `why`: one line, from the records or a document: the words that settle it. Call a figure by its
  name, `figure_1`, never by its size.
- `documents`: the public documents the answer rests on, `[]` where the records alone settle it.

One entry for each question of each id, once, sorted by `id`. Format the file with
`npx prettier --write <file>`.
