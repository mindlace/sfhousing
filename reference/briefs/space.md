# Brief: what a permit does to floor area and use

You are reading building permits in San Francisco's public records and writing down, for each, what
a careful reader makes of its work: whether it adds or takes away floor area, moves floor from one
use to another, or makes homes from a garage, and what the building was used for before and after.
Your file becomes the test of five bars, so it must come from the records and public documents, not
from any program's answer.

## Rules

- Work in the repository you were started in. Write one file only: the one the controller names.
  Do not commit.
- Do not read `reference/data/space/`, `reference/data/area-words/`, `reference/data/judgments/`,
  `reference/data/not-homes/` or `reference/data/groups/`, and do not run `history area ask` or
  `history area known` but with `--state`, as below.
- Your list is the permits the controller hands you, by their keys alone. They were drawn by how
  likely a program found a yes: the controller keeps that back and adds it when you are done. Take
  no hint from the order of your list, and do not ask for the chance.
- Read what is shown of each permit with
  `source ~/.nvm/nvm.sh && nvm use && npx tsx reference/cli.ts history area known --state <permit>...`
  (all your permits in one call: it takes half a minute whatever their number). It prints a line of
  JSON for each: `asks`, the permit's `record`, its `form`, the records tied to it (`with`) and those
  on its lots that its descriptions name (`same_lots`).
- Read the whole description first. The form is a hint and no more: many forms repeat one value on
  both sides though the work changes it, and many give two values though the work changes nothing.
  A sprinkler, shoring or revision permit often carries the stories and use of the whole job.
- Where the record does not settle it, look for a public document that does: the Planning
  Department's case report, a Building Department record, the project's page. Name it in `why`.
- An `unsure` is a good reading. It is right wherever the record and what you can find do not
  settle the question; a guess is not. An unsure reading moves no bar.
- Name no person, in `why` or anywhere else: a firm or an agency may be named.

## The four questions

Each is `yes`, `no` or `unsure`, of this permit's own work alone. For a new building or a
demolition (`asks` is `building` or `demolition`) answer `unsure` to all four: only its uses are read.
Read a cancelled or expired permit as if its work were done.

`adds_floor_area`: the work adds enclosed floor area to the building: a story, an addition at the
back, side or front, a mezzanine, a penthouse, a filled-in light well or an enclosed porch. `no` when
floor already enclosed is only finished, remodeled, legalized or divided; when a deck, a roof, an
open stair or a foundation is built; and when the addition is other work that this permit only
equips, repairs or inspects. A new attached garage adds floor. So does a room made larger by digging;
a floor only lowered does not. New rooms on a ground floor are `unsure` when nothing shows whether
that floor was enclosed before.

`removes_floor_area`: the work takes away enclosed floor area: a story, a wing, a mezzanine or an
enclosed room. `no` when only walls, stairs, a kitchen, a bath or a separate home are taken out and
the floor they stood on stays, and when an addition not yet built is made smaller.

`changes_use`: the work moves floor from one of the seven uses below to another. `no` when the floor
keeps its use, such as a shop that becomes a restaurant, a salon or a gym.

`homes_from_garage`: the work makes homes, or rooms to live in, out of a garage, parking, storage, or a
basement or ground floor that was not lived in. `no` when the garage, storage or basement stays as it
is, and when the homes are made from a warehouse, a shop, an office or rooms already lived in, such as
an illegal home made legal. Garage floor that becomes any part of a home, a hall, a bath or an entry
too, is a `yes`. New rooms with nothing said of what was there are `unsure`.

## The uses

`usesBefore` and `usesAfter` are the uses the building holds before the work and when it is done, the
whole building and not only the floor the permit works on. For a new building give `usesAfter` alone,
for a demolition `usesBefore` alone, and make the other side `null`.

- `housing`: homes, group housing, residential hotels.
- `office`: offices.
- `retail`: shops, restaurants, bars, gyms, personal services.
- `hotel`: tourist hotels.
- `industrial`: production, storage, repair, wholesale.
- `medical`: clinics, medical offices, hospitals.
- `institutional`: schools, museums, churches, arenas, civic buildings.

List a use only when the record or a document shows it. A garage, a carport or a shed that serves a
home is none of the seven, and neither is an empty lot. Four more cases:

- A building still going up on an empty lot holds nothing before, also for a permit that only equips
  or revises it: `usesBefore` is `[]`, and `usesAfter` is what the building will hold.
- A vacant space holds its last known use.
- Car rental is `retail`, as Planning counts it. Childcare is `institutional`.
- An occupancy code alone, such as `B` with no word of what it is, shows no use.

Two answers look alike and are not:

- An empty list, `[]`, says that the building holds none of the seven: an empty lot, or a home's
  garage standing alone. Each of the seven then counts as a no.
- `null` says that you could not tell what the building is used for. It is a good reading, and it
  counts for nothing.

## The size

`squareFeet` is how much floor the change covers, copied from a source: a description, the Planning
case, a document. For a `no`, it is the floor the permit works on, where a source states it. For a
new building or a demolition it is the whole building's. Where no source states a size it is `null`:
never estimate one, and never work one out: not from stories or a lot, and not by taking one total from
another. Where a source gives the floor before and after, put both in `why`.

## The file

`permits`: a list with one entry for each permit, each
`{ thing, why, adds_floor_area, removes_floor_area, changes_use, homes_from_garage, usesBefore, usesAfter, squareFeet }`:

- `thing`: the key as you were given it, `permit:<number>`.
- `why`: one line, from the record or a document: what the work is, and where the size is stated.
- the four answers, the two lists of uses and the size, as above.

One entry for each permit, once, sorted by `thing`. The file is formatted as Prettier formats JSON.

## For the controller

`history area known --sample` draws 40 permits from each of six bands of the chance of
`adds_floor_area`, 30 from each for `changes_use`, 20 from each for `removes_floor_area` and
`homes_from_garage`, and 100 new buildings and demolitions for their uses, 40 of them with more than
one occupancy code; a band with fewer gives what it has. It draws nothing until every request is
answered, since a case stands for its band's `of / taken` permits. It prints a line for each band,
then one for each permit; a permit can be drawn for several questions. Hand each reader the permits'
keys alone. When the readings are back, add to each entry the `drawn` list from its line and put it
into `reference/known/space.json`. The bars rest on it.

A line that ends in `already read` is a permit the file holds, read for the question it is drawn for:
hand it to no reader, and put the line's list in place of its entry's `drawn`. A drawn permit that the
file holds and whose line does not say so was left open on that question: have it read, and let the
new entry take the old one's place. An entry with `drawn: []`, picked by hand or for the trial of the
request, moves no bar; it still decides its own permit.
