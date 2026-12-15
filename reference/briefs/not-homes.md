# Brief: do these figures count homes

You are reading figures in San Francisco's public records and writing down, for each, whether it
counts dwellings in the record it is filed under, as a careful reader would. Your file becomes the
test of a bar, so it must come from the records and not from any program's answer.

## Rules

- Work in the repository you were started in. Change one file only: `reference/known/not-homes.json`.
  Do not commit.
- Do not read `reference/data/not-homes/`, and do not run `history ask` or `history known`. Do not
  read `reference/data/judgments/` or `reference/data/groups/`. Read no answer of Jev's.
- Your list has three parts:
  1. The figures the controller hands you from the sample (`history known --sample`), each as a
     thing, a figure name, a value and a source, with the band and the chance taken off. Take no
     hint from their order.
  2. Every thing whose claims carry a homes figure and whose description names a hotel, motel,
     single-room occupancy or group housing. Find them with
     `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts claims --find '<text>'`
     for each of those words and their spellings, keeping the things whose claims carry a homes figure: `proposedHomes`, `existingHomes`, `netHomes`,
     `newHomes`, `completedNewHomes`, `homes`, `approvedHomes`, `disapprovedHomes`, `affordableHomes`
     or `demolished` (the table's `homesFigures`). A figure of 0 is not asked; leave it out.
  3. The two permits keyed at 5,540 homes. Find them by scanning the `proposedHomes` of the permit
     desk's claims for 5540 (`claims permit:8308598` and `claims permit:8500988` are the two).
- Read each record whole with
  `PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts claims permit:<number>`
  (or `case:<id>`, `building:<name>`): every description, address, lot, figure by source, day and
  status. Read the records tied to it, which its claims name, when the description is not enough.
- A figure counts homes when it counts dwellings: homes proposed, existing, removed, lost, net,
  completed or affordable. It does not when the record shows it counts something else: a hotel's or a
  group housing's rooms or beds, a count the record's own description cannot hold (thousands of
  homes on a permit for a two-family dwelling), or a count of another thing. Give a reading only from
  what the record shows. Where it does not settle the question, the reading is `unsure`.
- Name no person, in `why` or anywhere else: a firm or an agency may be named. The records you read
  name none; do not look one up.

## The file

`figures`: a list with one entry for each figure you read, each
`{ thing, source, figure, value, reading, why, band }`:

- `thing`: the thing's key as `claims` prints it, `permit:<number>`, `case:<id>` or `building:<name>`.
- `source` and `figure` and `value`: as the list gives them. For a figure you found by your own scan,
  the source or sources that give it, sorted and joined with `, `, the claim's figure name and its
  value. A figure given by two sources is one entry, with both sources joined as above.
- `reading`: `homes`, `not-homes` or `unsure`.
- `why`: one line, from the record: what the description or the other records show.
- `band`: `sample`, `hotel` or `two-keyed`, by the part of your list the figure came from.

One entry for each figure, once. Sort by `thing`, then `figure`, then `value`. The file is
formatted as Prettier formats JSON.
