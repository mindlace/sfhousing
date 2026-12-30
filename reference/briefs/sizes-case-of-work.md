# Brief: whether a Planning case is about a permit's work

You are reading pairs of San Francisco's public records, a piece of building work and a Planning
case, and writing down for each whether the case is about that work. Your file becomes the test of
two bars, so it must come from the records and public documents, not from any program's answer.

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
  `source ~/.nvm/nvm.sh && nvm use && npx chreode run -- npx tsx reference/cli.ts sizes case known --state <id>... > <file>`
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

`permit` is one piece of building work in San Francisco's public records: a building permit, or a
building a source names. `planning_case` is one Planning case or project.

Each is all that the records hold of it: `descriptions`, each whole, with the `sources` that wrote
it; addresses; lots as written and `sites`, the same lots by today's numbers; figures by source
(homes, stories, cost, and square feet by use, `floorAreaBefore` as it stood and `floorAreaAfter` as
proposed); facts such as the permit's type (1 and 2 a new building, 3 and 8 an alteration, addition
or repair, 6 a demolition); dated events and statuses. `shared_sites` are the lots both are on.
`case_filed` says how long before or after the permit the case was filed.

A cancelled, withdrawn or expired permit is read as if its work were done. Whether the case was
approved is no part of the question. Many cases record no decision: a missing one is no reason for
no. A withdrawn or disapproved case is about the work where the permit builds what that case
proposed, as any other case is.

The size, the homes and the stories of the two may differ and the work be the same, since a plan
changes on its way to a permit; they may agree and the work be other work. A permit's or a case's
number written in a record is evidence, not proof: numbers are mistyped, and a record may name other
work. That the two share no lot says nothing of the answer, nor does which sources hold a record.

One lot can see several projects over the years, so a lot in common does not show that the work is
the same. One case often covers several permits: each building of a project, what is taken down for
it, and later revisions.

## The question

Is this Planning case about the building work that this permit carries out?

- `yes`: The permit carries out what the case describes, or a part of it: one of its buildings, what
  is taken down for it, or a later revision of it.
- `no`: The case is of other work on the lot, of an earlier or later project, or of a plan that was
  given up for the one the permit carries out.
- `unsure`: The records and what you can find do not settle it.

## The file

```json
{
  "readings": [
    {
      "id": "permit:<number>+case:<number>",
      "right": "<yes, no or unsure>",
      "why": "<one line>",
      "documents": [{ "title": "<title>", "url": "https://..." }]
    }
  ]
}
```

- `id`: the pair as you were given it.
- `why`: one line, from the records or a document: what the permit's work is, what the case is about,
  and what tells that they are the same or not.
- `documents`: the public documents the answer rests on, `[]` where the records alone settle it.

One entry for each id, once, sorted by `id`. Format the file with `npx prettier --write <file>`.
