# Brief: whether two pieces of building work make the same floor

You are reading pairs of records of building work in San Francisco and writing down for each whether
the two are the same work, so that the floor each makes or changes is the same floor and must be
counted once. Your file becomes the test of two bars, so it must come from the records and public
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
  `source ~/.nvm/nvm.sh && nvm use && npx chreode run -- npx tsx reference/cli.ts sizes floor known --state <id>... > <file>`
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
- Never run `claims` on either record of a pair of your list. A permit or a case that its output
  lists (`link`, `buildingPermits`) is evidence, not proof, as a number in a description is: say in
  `why` what of the work agrees.
- An `unsure` is a good reading. It is right wherever the records and what you can find do not
  settle the question; a guess is not. An unsure reading moves no bar.
- Name no person, in `why` or anywhere else: a firm or an agency may be named. Write no telephone
  number and no e-mail address.
- Write no size in `why` or in a document's title: no number of square feet, from a record or a
  document. Say which floor you mean in words.

## What is shown

`earlier` and `later` are two pieces of building work in San Francisco's public records, each a
building permit or a building that a source names, in the order they were filed.

Each is all that the records hold of it: `descriptions`, each whole, with the `sources` that wrote
it; addresses; lots as written and `sites`, the same lots by today's numbers; figures by source
(homes, stories, cost); facts such as the permit's type (1 and 2 a new building, 3 and 8 an
alteration, addition or repair, 6 a demolition); dated events and statuses. `form` is what the
permit's form states before the work and after it, [before, after]: the use, the occupancy codes,
the stories and the homes. The form of a permit for one part of a job, such as a revision, a
foundation or a sprinkler permit, often carries the stories, homes and use of the whole job.

`shared_sites` are the lots both are on. `later_filed` says how long after the earlier permit the
later one was filed, and how far the earlier one had come by then; where it is `not known`, the
order of the two means nothing.

One building often has several permits: a first filing and the one that takes its place, a site
permit, revisions while the work is under way, and later jobs of their own. One lot often holds
several buildings, filed together in the same words. Two permits with numbers of their own, filed on
one day, are of separate buildings or separate works unless the record says otherwise, whether both
were issued or neither ever was: no. Different labels, of a building, a unit or a lot, mean
different buildings, whatever the days: no. Where nothing tells the two apart and exactly one of
them was ever issued, they are two filings of the same floor: yes. Where the two were filed on
different days, neither was ever issued, their addresses and words are alike, and neither names a
building, unit or lot of its own, the later is a second filing of the same floor: yes.

All this is for where the records are silent: where a record says how the two stand to each other,
go by what it says. A permit's or a case's number written in a record is evidence, not proof:
numbers are mistyped, and a record may name other work.

Later work on floor that was already finished is other work, though it is in the same place: no.
Where an earlier plan expired, was cancelled or was replaced, and the later one takes its spot, the
floor is the same, with the same design or with another, since only one of the two was or will be
built: yes.

## The question

Are these two pieces of building work the same work, so that the floor each one makes or changes is
the same floor?

- `yes`: Both make or change the same floor of one building: a later filing that takes the place of
  a plan that was not built, with the same design or another; a site permit and its later parts; a
  revision of the same plans that is of the floor the first one measures; or a permit for one part
  of the work that the other covers.
- `no`: Each makes or changes floor of its own: separate buildings on one lot, even where they
  belong to one project; a revision or a later filing that makes other floor of the same building,
  such as another storey or another addition; or later work on floor that the earlier one had
  already finished.
- `unsure`: The records and what you can find do not settle it.

Where a public document says how the two stand to each other and the records do not, go by the
document.

## The file

```json
{
  "readings": [
    {
      "id": "<record>+<record>",
      "right": "<yes, no or unsure>",
      "why": "<one line>",
      "documents": [{ "title": "<title>", "url": "https://..." }]
    }
  ]
}
```

- `id`: the pair as you were given it.
- `why`: one line, from the records or a document: what each of the two is, and what tells that their
  floor is the same or not.
- `documents`: the public documents the answer rests on, `[]` where the records alone settle it.

One entry for each id, once, sorted by `id`. Format the file with `npx prettier --write <file>`.
