# The assayer

The tools that a person or an agent models a building with ([towers.md](towers.md)). `scripts/assay <command>` holds a building's shape file to the rules and to the LiDAR, draws pictures, answers questions to the points, measures the plain shape and the file's against them, makes the packet a model is reviewed by and writes the verdict. How to model is in [pipeline/towers/README.md](../../pipeline/towers/README.md); `scripts/assay --help` and `scripts/assay ask --help` give every command and option. This page says how the tools work.

- `scripts/assay` builds the program and runs it.
- `rust/measure` reads nothing and writes nothing: the points' cloud, the errors, the differences, the profiles and the pictures. It builds for a browser too.
- `rust/evidence` fetches and keeps the LiDAR's points and the City's photos.
- `rust/assay` is the client, the server and the commands.
- `pipeline/assayer` is what runs in Node: the shape files, the meshes and the city's tables, by the same code as `solids` (`pipeline/lib/towers`).

Setup: Rust ([rustup](https://rustup.rs) reads the version from `rust/rust-toolchain.toml`; `npm run pipeline -- doctor` checks it) and the raw files (`npm run pipeline -- fetch --restore`). `rust/check.sh` runs the format, the lints, the tests and the browser build; signoff runs it when `rust/` or `scripts/assay` changes.

## How a call finds its server

1. `scripts/assay` hashes the files of `rust/`. When no program of that key is kept, it builds one, in about a minute.
2. The client reads the words and refuses wrong ones at once, with exit code 2.
3. It works out the **version** of this worktree's tools and connects to the server of that version. When there is none it copies the code into the version's folder, starts the server from there and waits for it. Clients that come at the same time wait for that one start.
4. The server reads the shape file from the caller's worktree, does the work and answers. Pictures are written into the caller's worktree.

So two worktrees with the same tools share a server, and each gets answers about its own files. An edit of the tools gives a new version: the next call starts a new server, and the old one ends by itself.

A server ends after 15 minutes with no request. `scripts/assay status` prints a line for each server that runs, of any version; `scripts/assay stop` ends the one of this worktree's version. A server that dies under a call is started once more and asked again, but not for `new`, whose file may be there already.

## What the version covers

The version is the first 16 hex digits of a hash over every file that `pipeline/assayer/inputs.txt` names, the list itself, the Node that runs the workers and the program's target. It goes by the files on the disk, committed or not. The list holds the modules that the Node workers import, the code and sources that make the city's tables, the two lock files, `package.json`, its lock and `rust/`.

It leaves out:

- **the shape files.** They are read at each call, so an edit of one needs no new server;
- `rust/golden` and `rust/target`;
- the installed packages themselves: the lock stands for them.

**After a new import** in the workers' code, or a file taken away, run `npx tsx pipeline/assayer/inputs.ts --write` and commit the list. `pipeline/test/assayer-inputs.test.ts` fails when it is not as the imports are.

## The folders

Under `assayer/` in the machine's shared cache ([pipeline.md](pipeline.md#shared-cache)):

| folder            | holds                                                                                |
| ----------------- | ------------------------------------------------------------------------------------ |
| `programs/<key>/` | the program built from one state of `rust/`                                          |
| `<version>/`      | the program, a copy of the code, the socket, `server.log`                            |
| `city/`           | the city's tables, a file for each state of the sources and the code that reads them |
| `locks/`          | a file for each version, held by whoever starts or clears it. They stay              |
| `slots/`          | the machine's slots, `gather` and `line/` ([below](#the-line)). They stay            |

A version nobody has called for 14 days is cleared when another is made, and a city's tables that nobody has opened for 7 days. The points are kept beside them, in `ept/`, which the other LiDAR commands share. Pictures go to `pipeline/.cache/towers/<building id>/` in the worktree, or the folder of `--work`.

**The City's photos** are kept once for the machine, for every building and worktree, in `imagery/` of the same cache: `sf-rgb-<year>/19/<x>/<y>.png`, the City's own tiles of zoom 19. An empty file says that the City has no photo there (it answers 204), and it is not asked again. A year that the City does not have yet (404) leaves nothing, and is asked for at each call. `photo` gives the photos of 2023 and 2025 unless `--year` names others: a tree or a change shows by the two together. It asks for what is not there, and writes each file whole under another name first, down to the disk: a file left empty by a power cut would say that there is no photo. The infrared photo of 2023 (`sf-irg-2023/`, [pipeline.md](pipeline.md#shared-cache)) has the same form. It is evidence for the roofs, and `photo` never draws it.

**The first call after the sources change** reads the city: about a minute and 5 GB. Others wait for it and say so.

**When a message names a lock file.** The city's tables are made by one process at a time, with a lock file beside them that names it. A process that waits prints the holder's number and machine, and the lock file. A lock whose process has died on this machine is taken away by the next that asks, so mostly there is nothing to do. Look whether that process runs (`ps -p <number>`, on the machine it names) and is making the city. If it is, wait. If it is not, remove the one file that the message names. Remove nothing else in the folder. The files in `locks/` and `slots/` are not of this kind: the system frees them when a process ends, and one that is removed makes two processes hold the same thing.

## The limits

| what                  | limit                                      | past it                                                                  |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------------ |
| a worker's one answer | 60 s of processor time, 180 s by the clock | the worker is stopped, and the command says so with code 2               |
| a worker's memory     | 1 GB while it works, 0.9 GB after it       | stopped, or replaced before the next answer (`score-stale`: from 0.8 GB) |
| making the city       | 600 s                                      | stopped                                                                  |
| points kept in memory | 3 GB a server                              | the ones used longest ago go                                             |
| plain shapes kept     | 50 buildings a server                      | the ones used longest ago go                                             |
| first drafts kept     | 1,000 buildings a server                   | the ones used longest ago go                                             |
| a shape file          | 16 MB                                      | refused                                                                  |

A server has three workers. The mesh check, the slowest thing they do, takes a median of 0.13 s, and 22 s for the slowest good file (`4d399567`, the transit centre). **Two limits**, because each stops another fault. A loop without an end uses up its 60 s of processor time however busy the machine is, and a sound check never does, since it is not charged for waiting: the same file takes 37 to 43 s by the clock when the machine is full. A check that waits for something that never comes uses no processor time, and the 180 s stop that one.

**The points kept** are the largest part of a server: with 3 GB of them it took 5.4 GB at the most, its workers too, in the replay [below](#many-agents-at-once). Fifty agents at large buildings ask about some 54 of them at a time, and with 1 GB each building was read over and over. That run had 10 `try` calls of 5,990, and by the limits a server can take more: 3 GB of points and 1 GB for each of its three workers. Two servers of two versions can so come to 12 GB of the machine's 24, and what their jobs use themselves comes on top, over 1.3 GB for the largest building. They share the slots, but each has its own [places for what is in memory](#the-line). A server lets nothing go while it runs: the one that is called no more ends after its 15 minutes, and all its memory is free then.

Points are read within 12 m of the footprint. A shape is measured and drawn within 30 m of it; a part further off is left out, and the answer says so.

## The line

At most 6 jobs run at once on the machine, whatever server they ask. The slots are files in `slots/`, held by a lock, so those of a server that dies are free at once. `SFH_ASSAY_JOBS` changes the 6 for a server that it starts. Jobs go first come, first served, across servers too. A call that waits over 5 seconds says how many are before it.

**Jobs are weighed by points.** A job takes one slot for each 1.5 million points about its building, so a large one takes several: the largest, of 5.5 million points, needs over 1.3 GB, and six of those at once would not fit. The points are counted before any is read, from the survey's own index, by the share of each of its boxes that lies under the building's. That gives more than there are, never fewer: 1.1 to 3.8 times on the 62 buildings of the goldens.

**A large `try` has two parts.** The mesh check reads no points and can take 20 s, so it runs with one slot. Then the job gives that slot back and waits for all it needs for the points. It keeps the place it had when it came, before the jobs in its server's line that came later. One of those that takes its slots just as they come free goes first, and so does one of another server that is already gathering slots; neither can hold it up for more than its own turn. It never waits with a slot in its hand, so no two jobs wait for each other, in one server or in two. A `try` that needs one slot reads its points while the check runs.

**What is in memory takes no slot.** Slots are for reading points. `ask`, one question or a list, `walls` and `profile` first look whether the server keeps both the building's points and its cloud, which reads nothing and waits for nobody. When it does, the call takes a place in the server's own room (`room.rs`) in place of slots: as many places as the machine has processors, less four, first come first served. It looks again once it has the place, and holds both from then on, so that they stay whole to its end. If they went while it waited, it takes the line like any other. A call that waits holds nothing, so what is held past the 3 GB is at most what the calls in the room work on. A building with no shape file goes the same way once its first draft is kept, which tells its frame.

`look`, `try`, `score` and `review` always take slots. Their cloud goes by the model's outline too, so whether it is kept is known only when a worker has made the mesh, and it is mostly not kept after an edit; and they draw or measure besides.

`photo` fetches the tiles that the machine lacks outside the line, 4 at a time for each server and each once, whoever asks, and takes a slot only to draw. A request may take 20 s, and is tried four times. A call that waits over 5 seconds for them says once how many tiles are left, of all the years it was asked for, and `status` tells how many calls wait for photos: they are in neither its `running` nor its `waiting`, which are jobs in the line. Nor are the calls in the room, which it tells as `answered from memory`, with those that wait for a place there beside them.

`review` and `score` of several buildings are one job a building, so that others get their turns between. `verdict` reads no points and takes no slot.

## The answers

Exit code 0 when the work is done, 1 on a fault of the shape or its file, 2 when a command is asked wrongly or cannot run.

**`try`** checks the file first ([what a check covers](towers.md#what-a-check-covers)), with a fault for each part that leaves the building's space ([the boundary](towers.md#which-shape-is-drawn)). Then it measures the shape, by the same code as `score`, and names the places where the shape and the points are apart. `sheet.png` shows them. For a version 3 file the first line after any faults says how much the file comes to: `41 solids, 1 of them cut away, from 7 entries`. An entry is an item that is no group, those in groups and cuts too. What is measured is the finished pieces, cut by lot as the map draws them; what the sheet draws, and whose triangles it counts, is the shape before that cut, so it has no edge where two lots meet.

**A low model.** The errors take only the points over 4 m (`LEAST_Z_M`). Where the model's walls or its roofs end at 4 m or lower, `try` gives no such error but `not measured`, and says why: the points up there are of something else, such as a tree, a neighbour or the model's own higher faces.

**Under z 0** the map's tiles hold nothing, and a corner there is drawn at z 0. An upright wall only loses its foot, and a flat roof is raised to z 0. A slope is bent, and is then lit as the face it was before: the fault `lit … degrees off the face`. `try` notes each solid with such a roof or slope, how far it goes under and what to do (`pipeline/assayer/under-ground.ts`). It names the solid in the fault when raising the face turns it by over 1 degree, which is what the fault takes. A surface that is off by 5 cm or less, half of what a height is kept to, is noted only when it makes a fault.

**`fold`** writes a version 2 file again as version 3, with its copies as repeats and the same solids ([how a file is read](towers.md#how-a-file-is-read)). It checks the new file as `try` does, reads no points, and takes one slot. It prints one line, the file with its solids before and its entries now. A file that is version 3 already, or has a fault, or whose surface would move is refused with exit code 1, and nothing is written.

**The kinds of place.** Each says what the survey shows and what the model has:

| kind             | when                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MISSING`        | the building's own points stand over the model                                                                                                            |
| `EXTRA`          | the model stands over the building's own points                                                                                                           |
| `NO POINTS`      | the model has a part, and no point is there                                                                                                               |
| `ON A NEIGHBOUR` | the model stands on a neighbour's mapped ground, and the points there are over 1 m lower, or there are none                                               |
| `WHOSE?`         | the model and the points agree on a neighbour's mapped ground; or the building's own ground has points, no model, and a neighbour as high across the line |

`narrow` marks a place under 2 m wide. `WHOSE?` reaches at most 4 m from the line between the two buildings: a larger piece without a model is `MISSING`.

**Why the words are careful.** An agent does what a line says. The survey does not know a tree from a wing, or whose wall stands on a crooked property line, and many finished models are right where it differs from them. So a line gives an order only where the survey bears it. Where it does not, it says what would settle the question, mostly a photo, and the text says that a right model may leave every line standing. The survey's true height is always given, never 0. A change that turns such a line into an order makes good models worse: try it on the finished ones first.

A wall behind a neighbour as high is seen from inside only, so its offset reads 0.1 to 0.6 m in. `try` excuses that much and no more, and no side that has 2 m or more of wall, however thin, whose outer face stands over 1 m past the line.

**Ground that two shapes share** (`pipeline/assayer/shared-ground.ts`). Two buildings that meet are modeled by two agents: one follows the points, the other the mapped line, and the map then draws both on one strip. `try` tells each other file whose solids stand on ground of this one's 2.5 m over each building's own ground, from 4 m² on and 0.3 m wide on average: `SHARED GROUND`, the widest first, four at most without `--all`. It is no fault: the exit code does not go by it. What to do is as the README says: follow the points when they show the shared wall, else the mapped line, and leave the other file alone but name it in the report.

- The width is that of a strip with the same area and the same length of edge, a mean of all the places together. A slit of up to 2 cm between two solids of a shape does not count. The bounds are round all the places, in this file's frame. The heights go up and down from 2.5 m as long as both shapes stand on at least half of the ground, over this building's ground; the other's are moved by the difference of the two grounds.
- Two files have frames of their own. Both are put into the city's coordinates by `frame`, as the build does, and by nothing else.
- The worker that checks the shape does this, since it reads shape files already. It keeps, for each file of the folder, the bounds of its plan at that height, with what the file replaces, and reads a file again only when its size or time moved (`shapesIn`). So a call looks at the times of all the files and reads only those whose bounds meet this one's. A new worker reads the whole folder once.
- A file that cannot be read is passed over. When its building is a neighbour of this one, `try` says that the shape was not held to it.

**Where a wall stands** (`rust/measure/src/walls.rs`) is read from the points within 1 m of each wall of the model. The model says which walls are looked for, from where to where, and which points are nearest to each; within that metre the number does not lean to where the wall is drawn. A wall gives a narrow line of points along all of it, from its foot to its top. A hedge, a tree, a roof and the floors behind glass spread, or are at a few heights.

1. The model's walls are its plane upright faces, 3 m long or more, with nothing of the model for 1.25 m before them. A metre at the foot and at the top and half a metre at each end are left out, and a point counts for the wall it is nearest to.
2. A wall is split into places, 1 m long and 0.5 m high. A line 0.2 m wide is tried every 5 cm, from 1 m in to 1 m out of the drawn wall, and the places it has points in are counted, not the points.
3. A line is the wall when it has points in a third of the places, of the lower half and of the upper half each.
4. When another line, 0.3 m or more away, has over half as many places, it is not told which is the wall.
5. A wall 0.3 m off or more is a `WALL OFF` line, unless it is further in than the model's and the roof's edge over it is within 0.2 m of the model's: then the edge is drawn right, and the number says `under an eave`.

Everything else has no line. A side's number is that of the wall at half the area of those found, and a side where none was found reads `none`. `try` tells for each side how many of its walls have no line and how long they are, also when another wall gave the side a number. A wall over 1 m off has no line either, and often no patch: patches start about 2 m from the model beside a wall as high. Why a wall has no line is told in the [README](../../pipeline/towers/README.md#a-round-of-try), not in each answer, which gives one line for all of them. The wall and roof errors go by none of this: they take every point.

The numbers were set on 313 finished buildings of which another reader had told where the walls stand from the same points, up to four walls a side. `npx tsx scripts/assay-walls.ts <sides.tsv> --towers <folder>` runs `try` on such a list and prints where the two differ. A wall is known there by its length and heights alone, so of two bays alike one passes for the other. It gives each share twice: strictly, for that very wall with the reader's number within 0.15 m, and loosely, for anything told on the side. Of the 25 sides of the 313 that the reader found off, `try` names that very wall on 8, and tells something on 17: an eave on 6 of these, another wall on 3.

What a `WALL OFF` line is worth was read blind, on buildings that the numbers were not set on. Two readers who knew neither which walls were named nor where they were drawn read 40 named walls and 40 others. The first was sure of 31 named walls: 27 of them are 0.3 m or more off, the other four 0.24 to 0.29 m, and all 31 stand within 0.15 m of the number. The second found 25 of 31 off. The line shows where points form a wall, not whose wall it is. It moves the wall alone: on 6 of the 8 sides that the last change of the rule added on the open half, the roof's edge stands further out than the wall that is drawn, and an agent that draws both as one outline would pull it in, so the words under `WALL OFF` say that the edge stays. Silence is worth less: of the walls known to be off, the rule named 4 in 10.

**`ask`** answers one question in one line of JSON (`rust/measure/src/survey.rs`):

| question  | answers                                                                    |
| --------- | -------------------------------------------------------------------------- |
| `near`    | how far the points beside a line are from it, how high and where along it  |
| `box`     | the bounds and the heights of the points in a box                          |
| `height`  | the highest point about a place, and the median                            |
| `section` | the plan of all that is as high as a height or higher, as rings of corners |

`asked` in an answer says the question back, a box as `x`, `y` and `z`, each from low to high. A box whose low is over its high is refused, and the message gives the order.

**A list.** `ask <id> -` answers the questions of its standard input, one a line, each as the words after the id. The client reads them whole, refuses a list with none or over 200, and sends them with the request (`Request::input`); the server reads the points once, in one job, and answers in order. A bad line gets `{"asked": …, "error": …}` in its place, and the exit code is 2 at the end.

**Strays.** A point with under 14 points within 0.7 m of it, itself among them and heights counted a third, is a stray: an echo off glass, a bird, a rail (`Cloud::kept`). No answer's numbers count one, and the pictures draw them all. `near` and `box` say under `straysLeftOut` how many were where they were asked, over a neighbour's ground too, 0 when none. A real wall of glass may give strays alone, so a `count` of 0 beside some is no proof that no wall is there.

**Several numbers in one argument** count as many, in `ask`, `walls` and the options that take numbers: zsh does not split a variable, so `ask $ID height $p` gives `10 20` as one. An id and the folder of `--work` are never split.

**The evidence.** `evidence` in an answer names what it rests on. There is one kind today, `lidar`: the 2023 survey. A building's shift is 0 since the outlines stand at the survey ([outlines.md](outlines.md)), so the points are where they were measured. The City's photos are only drawn, never measured. Each answer has the `count` of points it rests on, and `null` where none tells it. A building that the survey does not cover is still checked: `try` says `no survey evidence (LiDAR)` in place of the measures.

## A packet to judge a model by

`scripts/assay review <id>…` writes a folder from which someone who did not make a model says whether it is right ([model-review.md](model-review.md)): `pipeline/.cache/towers/<id>/review/`, or with `--work <dir>` a folder a building in it. It takes about 1 to 7 seconds a building and changes no shape file. The server draws; the client asks for one building after the other and writes the text. Run it as `jev with-key -- scripts/assay review <id>…`, so that it can ask [what stands at a place](#what-stands-at-a-place).

| File                                           | What it shows                                                                                                                                                                       |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `street.png`                                   | the points, the model (sand) and the plain shape (blue), each from the four sides at one scale                                                                                      |
| `round.png`                                    | the same from above, the points on the model, and in purple the hand-made shape of a neighbour that stands on the same ground                                                       |
| `sheet.png`                                    | the sheet of `try`, with the packet's own places numbered and a word on the bands that get no number                                                                                |
| `photo-2023.png`, `photo-2025.png`             | the City's photos, as `photo` draws them                                                                                                                                            |
| `patch-<n>-survey.png`, `patch-<n>-aerial.png` | one place where the model and the points are apart, outlined in red, on the points' heights and on the photo of 2023, the survey's year                                             |
| `review.txt`                                   | which of the two shapes the map draws and why, the places, the walls, the ground shared with a neighbour, the parts outside, the maker's guesses and sources, what was not measured |
| `review.json`                                  | the same for programs, with three hashes; it is written last, so a folder that has it is whole                                                                                      |

- **The plain shape** is the one that a program makes from the same points: the boxes or the roof fit, never a model. It is what the map draws only where the model is not drawn, so no picture says which of the two is on the map.
- **Which of the two the map draws** is a line of `review.txt`, with why, by the rule of `solids` ([which shape is drawn](towers.md#which-shape-is-drawn)): the file's review and comparison as they are now, so the map itself follows at the next `solids`. With an old comparison the line says what the last score gave and that it is old; with none, that it is open. A packet made with `--as` does not say it, since that could sway a reader who is to judge the two blind.
- **No error is told as a number**, neither the model's nor that of the plain shape: whoever judged by those was often wrong. The line of what is drawn may name the error on which the model lost.
- **The places are larger than those of `try`**: 1.5 m apart and 8 m² (`REVIEW_LIMITS` in `rust/measure/src/patches.rs`), not 1 m and 4 m².
- **A wall that nothing is told of may still be wrong.** The text says so and counts such walls by side.
- **A building newer than the survey gets a packet too.** Where the points have not half of the model's height on over half of its ground, the text says that they show little of it, and gives the guesses and the sources first. That is so of a model drawn far too high as well, so the text gives both readings and leaves it to the photo of 2025 and the sources. Only a building with no points at all about it is refused (`no survey evidence (LiDAR)`, exit 2).
- **`--as <name>`** is for a [blind test](model-review.md#the-blind-test). The name stands in place of one building's id and lots on every picture and in the text, and in place of its own name (the file's `name`, in the same letters) in the guesses and the parts outside; the neighbours are numbered. Which shape the map draws is not said. The maker's sources are left out, since their addresses and titles tell the building. Of a building that the points show little of, their kinds and years are told: photo (2025), City record. It does not hide the streets that a guess names, a part of the building's name, what the photos show, nor anything in `review.json`, which keeps the ids: do not hand that on.
- **The hashes** (`pipeline/lib/towers/review-hashes.ts`): `shape` is [the file's hash](towers.md#how-a-file-is-read), which leaves out the review and its comparison, `outside` and, in a version 3 file, the names, labels and groups of its items; `outside` is of that list, `points` of the survey, the building's place in it and the ground about it. A verdict is about these three: when one moves, the model has to be reviewed again. `verdict` writes them into the file. `fold` moves the first, though the solids stay, and gives a review in date the new one.
- A shape with a fault gets no packet and exit 1. The files of an earlier packet are taken away before anything else is done, by their names, so a review that is refused or fails leaves none; other files in the folder stay. Of several buildings, one that fails, or whose text cannot be written, is named, the rest go on and the exit code is 1.

It takes its turns in [the line](#the-line) as `try` does, and gives them back while it fetches photos.

### The score

`scripts/assay score <id>… | --all | --stale [--dry-run]` holds the plain shape and the file's to the same points and writes what it finds into the file's `comparison`, which decides whether the model is drawn ([the comparison](towers.md#the-comparison)). For a building with no shape file it prints the plain shape alone.

- For each file the worker is asked twice. `score-hold` tells which places the review lists, the trees apart; `score-write` takes the measures, works out the hashes and writes the file, or with `--dry-run` only gives the line.
- `--stale` skips what is in date. For the others it prints why, then `<n> to score`, then measures them. The client asks once for all of them (`score [<id>…] --why`, its own word), and the server asks a worker about 50 files at a time (`score-stale`): all of the city's in one ask pass 1 GB. A batch at which the worker passes a limit or ends is asked again in halves, down to one file. A file that cannot be asked about is told as an error, the others are scored, and the exit code is 1: the worker failed at it alone, it does not parse, its name is not the one its building and lots make, or another file has or replaces its building. After 8 files in a row at which the worker fails, the rest are not asked about, which is told.
- **The plain shapes.** A comparison is held to the shape that `solids` makes of the building and of those it replaces. The workers take these from the store that `solids` keeps, `kept/solids/` in the shared cache, under the same keys ([Kept results](pipeline.md#kept-results)), and keep there what they had to make. For all 2,375 files `--stale` took 23 to 32 s with every shape kept and under 3 minutes with none. The server's log says how many were kept and made. None is made again to be checked: each run of `solids` does that. When a kept one is damaged, the message names its file: remove it and run the same command again.
- **After a change of the code or the lock** a server that runs answers no more: the change gives another version, and that one's server reads its own copy. The copy's code gives the same keys as the worktree's.
- **Trees.** Where the review excuses any, the places are found on the shape and the cloud that `review` has (`commands/trees.rs`), and the points over them are taken out (`without_places`, `rust/measure`). The cloud without them is made anew and not kept. A tree that is not found again is an error: exit 1.
- `try` measures by the same code but leaves nothing out: whoever makes a model has no review of it.

### The verdict

`scripts/assay verdict <id> draw|fix|unsure|worse --why "…" [--by owner] [--work <dir>]` writes what a reviewer said into the shape file's `review` ([what each means](model-review.md#the-verdicts)). It takes the hashes and the places, excused and unexplained, from the packet's `review.json`: in the building's own work folder, or with `--work` in the packet's own folder or in the one that `review` was given.

It writes nothing in these cases:

- **Exit 1**: the shape, its `outside` or what decides the points is no longer what the packet showed (it works the hashes out anew and says which moved); an agent's verdict would take the place of one by the owner that is in date; the file changed while it was judged.
- **Exit 2**: no `review.json`, one of another building, or one whose places something other than Jev was asked about (`SFH_ASSAY_JEV_PORT`); no why; a verdict that is none of the four.

### What stands at a place

A tree over a roof leaves a place where the model is lower than the points, and so does a wing that the model lacks. The client asks Jev, an image model, which it is (`rust/assay/src/jev.rs`): one request a place, 10 at once, for each place where the top of the points is 1.5 m or more over the model's and there is a photo of 2023 (`asked`).

- **What excuses a place** is a tree, a bridge or freeway, or a crane, ship or vehicle, with a share of 0.7 or more. A roof or open ground does not, and a place where the model is the higher is never asked about nor excused. An excuse is for the points there and no more: over a building newer than the survey a tree says nothing for the model, and the text says so.
- **Where it is told**: at the end of the place's line in `review.txt`, such as `: excused, tree (0.97)` or `: unexplained, roof (0.99)`, the share rounded down, and as `named` (`what`, `share`) and `excused` in `review.json`.
- **What goes out** is the place's two pictures and fixed words: no id, lot, address or path, and no picture of the whole building. The question's words, their order and the model were tested together: a change of any of them needs the study again.
- **The key** is `TYPESAFE_API_KEY`, and `jev with-key` sets it. The client alone has it: whatever `scripts/assay` starts before it, the build, the copy of the code, the server and its workers are started without it, and no message holds it.
- **Without a key or an answer** the packet is whole, the place says `unexplained, not asked`, the reason is on standard error and the exit code is 2. A busy service or a lost connection is tried 5 times, with a wait that doubles from a second; a refusal is not tried again. A building with nothing to ask about needs no key.
- **What counts as an answer** is one of the model that was asked, to this question, with one of its five choices, each share from 0 to 1 and none over the choice's own (`read`). Any other leaves the place `not asked`. `rust/assay/tests/answers.json` lists what counts and what does not, for the program and for the study.
- **`SFH_ASSAY_JEV_PORT`** is a port of this machine that stands in for the service, for the tests and the study. It is a port and no address, and no proxy is used for it, whatever the environment names, so that the client sends the pictures to this machine alone (the study's port hands them on to the service). It never gets the key: `stand-in` is sent in its place. While it is set a line on standard error says so, and `review.txt` (and `standIn` in `review.json`) says that the answers are not Jev's.
- **A proxy** that the environment names (`ALL_PROXY`, `HTTPS_PROXY`, `HTTP_PROXY`) is used for the service itself. It sees the service's address, the sizes and the times, and not the key or the pictures, which go through it sealed (https).

**The study.** `jev with-key -- npx tsx scripts/review-cases.ts study --out <dir>` runs the cases of `scripts/review-cases.json` through `review` in a copy of the tree, 6 at once, and prints a table: 40 sound models, 83 that the owner accepted, and 122 copies of the 40 with a wall moved in, a part gone, a roof made flat or a block added (`scripts/assay-damage.ts`). The damage is made to solids, so a version 3 file is refused by its name, here and in `blind` and `assay-faults.ts`: take another building for the case. It takes about 6 minutes. A second call goes on where the first stopped, and asks nothing again that has its answer under `<dir>/answers`; `--minutes <n>` takes no new case after so long. Exit 1 when a bar is missed, 3 when cases are left. Run it after a change to the question, the limits, the patches or their pictures. The table has more lines, such as the damage patches that were not asked about. Four copies with a part taken out are marked `notBlind` by `readCases`: a guess that is left tells of the part, so they are no cases for a judge who is not to know what was done. On 29 December 2026, with 241 requests:

| What                                               | Found          | Bar         |
| -------------------------------------------------- | -------------- | ----------- |
| places that the damage made and Jev excused        | 1 of 111 asked | at most 2   |
| sound models with nothing wide left unexplained    | 36 of 40       | at least 26 |
| accepted models with nothing wide left unexplained | 76 of 83       | at least 60 |
| copies with a new place or a fault of the check    | 110 of 122     | none        |

Asked all over again the same day, the table was the same. An answer is not: of the 241 places 89 got another share, by up to 0.10, and 2 another answer, but none another excuse.

The one that was excused is a tree: with the wall 2 m in, its leaves at the building's edge stand over no model. Nothing in the list tells 12 copies. Six have a side wall 2 m in: a strip has to be a little over 2 m wide to be told as a place, and `WALL OFF` looks no further than 1 m, so that `review.txt` says only that the points tell nothing of that side, while `sheet.png` shows the strip in red. So each packet's text and sheet say that a band under about 2 m wide gets no number, and where to look for one. The other six are thin or small parts and a low gable, which change too little in one place.

## The log

`<version>/server.log` has a line when the server starts and one when it ends, what the making of the city said, and what went wrong with a client, a slot or a worker. An error that the server caused names the log.

Each job leaves a line with its exit code, how long it took and the seconds of each stage:

```
job try 4d399567-…: code 0, 24.10 s: line 0.50, worker wait 0.25, worker 23.00, points 1.20, measuring 0.10, drawing 0.05
```

`line` is the wait for slots, or for a place in the room, and `worker wait` the wait for one of the three workers. The stages do not add up to the whole: a `try` with one slot reads the points while a worker checks the mesh, and some of a job is in no stage. A large `try` waits in the line twice, and `line` is both waits. A job whose client left while it waited has no line. That can be in the middle of a large `try`, between its two parts, and the check of its mesh may then have taken 20 s of a worker that the log does not show.

## Testing the tools

- `sh rust/check.sh`: the Rust tests. Twelve small buildings of `rust/golden` are among them.
- `npm run test:pipeline -- pipeline/test/assayer`: the workers, and the commands against a real server on the mini fixture (left out where there is no `cargo`).
- `npx tsx scripts/assay-faults.ts` makes 13 faults on copies of good models, such as a wing gone, a wall moved out or a roof too low, and says whether `try` tells each. Exit 1 when one is not told. Run it after a change to what `try` tells. It works in a copy of the tree and needs the LiDAR.
- `jev with-key -- npx tsx scripts/review-cases.ts study --out <dir>` holds `review` to its bars ([the study](#what-stands-at-a-place)).
- `npx tsx scripts/assay-walls.ts <sides.tsv> --towers <folder>` compares what `try` says of the walls of many finished buildings with what a reader said of them, 5 at once, and lists each side on which they differ and each call (`scripts/assay-sides.ts` holds the comparison). Run it after a change to `walls.rs`. A report, never a gate.
- `npx tsx scripts/assay-load.ts worker` drives one worker through a thousand checks and prints its memory and times: exit 1 when it grows past 1 GB or gets slower. `npx tsx scripts/assay-load.ts overhead` times a call with no work, 50 ms at most.
- `npx tsx scripts/assay-load.ts agents` simulates 200 modeling agents for 10 minutes ([below](#many-agents-at-once)).

### Many agents at once

`npx tsx scripts/assay-load.ts agents [--count 200] [--minutes 10] [--pause 48] [--seed 1]` runs the real `scripts/assay` as so many agents would. It needs macOS, a machine with nothing else to do, and no server of this worktree. It takes about 3 minutes longer than `--minutes`.

In each round an agent draws one of all the shape files, runs `try`, and in 40% of the rounds then `look`, in 25% `ask` and in 10% `profile` of the same building. Then it pauses, 48 s on average. The seed settles what is drawn. The agents write no shape file; their pictures go to a temporary folder.

It passes when `try` takes under 3 s at the median and under 10 s at the 95th percentile, at least half the cores are free on average, swap does not grow, the server with its workers stays under 7 GB, and every round has an answer. A fault of the model is an answer.

**The limits are no longer a gate.** The last run, of 3 minutes, missed three of them and was accepted: `try` took 4.98 s at the median and 16.01 s at the 95th percentile, and the server with its workers had 4,598 MB, where the limit was 4.5 GB. That was with 1 GB of points kept. The 7 GB are 3 GB of points, three workers of 1 GB and 1 GB for the jobs' own use; they have not been measured with `try` running and the 3 GB full. The simulator still names each limit that a run misses, and exits 1.

**Large buildings.** The simulator draws from all buildings, and the worst wait was elsewhere: 50 agents that began on 477 large apartment buildings, whose calls waited about 6 s each. The order of buildings and commands of 1,500 of those calls was sent again by 50 callers, with plain questions (`height`, `near`), on a machine that others used too (a load of 14 to 26 on 15 processors):

|                                           | 1 GB, slots for every call | 3 GB, none for what is in memory |
| ----------------------------------------- | -------------------------- | -------------------------------- |
| the whole time                            | 135.5 s                    | 23.5 s                           |
| time in line, all calls together          | 5,832 s                    | 625 s                            |
| a call, median and 95th percentile        | 3.49 s, 9.33 s             | 0.24 s, 3.01 s                   |
| calls that read points or waited for them | 818                        | 117                              |
| most memory, server and workers           | 3,613 MB                   | 4,266 MB                         |

All 5,990 calls of the stretch took 72.6 s with the second, and 5,357 MB at the most.

**Reading the memory.** Once a minute, at the end of the load and after two minutes without any, it prints:

| figure            | what it is                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| the first number  | resident memory (`ps`), of which the 7 GB are counted, every second                                                                         |
| `footprint`       | what the system charges the process with, swapped memory too                                                                                |
| `in use`          | the server's blocks of memory that it holds                                                                                                 |
| `evidence`        | the server's own count of the points and clouds that it keeps, at most 3 GB. The rest in use is the jobs' own and what the count leaves out |
| `let go but kept` | memory that the server has freed and the system's allocator keeps for its next blocks                                                       |

What the simulator itself takes is told apart. Every call, second and job is in `scratch/assay-load/agents.json`, or the file of `--out`.

**A change to a measure** changes what a verdict and a comparison rest on: raise `REVIEW_RULES`, which makes every review and every comparison old ([an old review](towers.md#which-shape-is-drawn)).

## The goldens

The measures were first written in Python. What it answered is kept, and the Rust is held to it:

- `rust/golden`, committed: twelve small buildings, a made survey, and the spaces and first drafts of 62. The paragraph on the walls in `score.txt` is not compared: the Python told how far the points stood from the nearest wall, by another rule.
- `assayer-golden/` in the shared cache: the points, the noise, the measures and the texts of 62 buildings, and `checks.json`, the lines and exit code of the check of every file. It was read from the same cached points (`ept/`) that the assayer reads.

Tests that read the second are left out of a normal run. To run them, from `rust/`:

```bash
cargo test --release -p sfh-evidence -p assay --test same_points --test same_clouds --test same_measures \
  --test same_profiles --test counts --test golden_pictures -- --include-ignored --nocapture --test-threads=1
```

and `npx tsx scripts/assay-load.ts worker --golden ~/.cache/sfhousing/assayer-golden/checks.json` for the checks, over 10 minutes. A shape file changed since then differs rightly.

**Making them again** needs the old tools. They are gone; commit `a5f77993e` is the last that has them, with `pipeline/test/assayer-golden.ts`. It is on the pull request that brought the assayer, so when your clone lacks it, ask for its number (`gh pr list --state merged --head worktree-model-assayer`) and fetch that (`git fetch origin pull/<its number>/head`). Then:

1. Make a worktree at that commit, with `npm install` and `uv`.
2. Move `assayer-golden/` away. The capture goes on from what it finds, so answers for older files or other points would stay in it.
3. Leave `SFH_CACHE_DIR` unset, so that it reads the same points as the assayer and writes where the tests look.
4. Run `npx tsx pipeline/test/assayer-golden.ts` with `checks`, then `buildings`, then `spaces`.
5. The last two write `rust/golden` in that worktree. Copy it over this one's.
