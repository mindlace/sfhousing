# Brief: what a number of square feet in a description measures

You are reading descriptions of building work in San Francisco's public records that state a number
of square feet, and writing down, for each number, what a careful reader makes of it. Your file
becomes the test of two bars, so it must come from the records and public documents, not from any
program's answer.

## Rules

- Work in the repository you were started in. Write one file only: the one the controller names.
  Do not commit.
- Do not read `reference/data/area-words/`, `reference/data/judgments/`,
  `reference/data/not-homes/`, `reference/data/space/` or `reference/data/groups/`, and do not run
  `history area words ask` or `history area words known`.
- Your list is the numbers the controller hands you: for each, the thing, the number as written,
  and the side and use to judge. Where the description writes the same number more than once, you
  are also given its `place` and the words around it: judge the one in those words. It is the
  sample of `history area words known --sample` with the band and the chance taken off. Take no
  hint from its order, and do not look for the chance.
- Read the record with
  `source ~/.nvm/nvm.sh && nvm use && npx tsx reference/cli.ts claims <thing>`
  (every description, address, lot, figure by source, day and status). Read the whole description,
  and the other descriptions of the record, before you answer. Where one thing has several numbers
  in your list, each gets its own entry.
- Name no person, in `why` or anywhere else: a firm or an agency may be named.

## The three answers

Each is `yes`, `no` or `unsure`. `unsure` is for a number the record does not settle.

`counts`: does the number give the floor area of a building, or of part of a building, that this
work builds, adds, removes or puts to another use? `no` for a lot, a deck, a roof, a wall, a sign,
a slab, land, or the area where repairs or fittings are done and the floor stays as it was. `no`
also for a number that is not the size it seems: a part of a mistyped number, or one side of a
measurement.

`side`: is the side you were given the right one?

- `added`: floor the work adds to what stands: an addition, a new room, or one new unit, where
  other floor is kept.
- `removed`: floor the work takes away.
- `converted`: floor that goes from one use to another.
- `whole_after`: all the floor of a building, or of all of one use in it, when the work is done; the
  size of a new building. Not the size of one unit, room or storey of a building that has more.
- `whole_before`: all the floor of a building, or of all of one use in it, as it stands before.

`use`: is the use you were given the right one: what the floor is used for after the work, or,
for floor the work removes or a size before the work, before it?

- `housing`: homes, group housing, residential hotels.
- `office`: offices.
- `retail`: shops, restaurants, bars, gyms, personal services.
- `hotel`: tourist hotels.
- `industrial`: production, storage, repair, wholesale.
- `medical`: clinics, medical offices, hospitals.
- `institutional`: schools, museums, churches, arenas, civic buildings.
- `parking`: garages, carports and parking spaces.

When `counts` is `no` or `unsure`, answer `unsure` for `side` and `use`.

## The file

`numbers`: a list with one entry for each number, each
`{ thing, number, place, counts, side, use, why }`:

- `thing`: the key as you were given it, such as `permit:<number>`.
- `number`: the number as written, exactly as you were given it.
- `place`: the place you were given; left out where you were given none.
- `counts`: `yes`, `no` or `unsure`.
- `side`: `{ "answered": <the side you were given>, "right": yes | no | unsure }`.
- `use`: `{ "answered": <the use you were given>, "right": yes | no | unsure }`.
- `why`: one line, from the record: what the description shows the number to measure.

One entry for each number, once, sorted by `thing`, then `number`, then `place`. The file is
formatted as Prettier formats JSON.
