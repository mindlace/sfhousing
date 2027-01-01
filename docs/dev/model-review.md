# Reviewing a hand-made model

Someone who did not make a hand-made shape (`pipeline/towers/`) judges it, from the packet that [`scripts/assay review`](assayer.md#a-packet-to-judge-a-model-by) writes. This page tells how to run a review and what follows from a verdict, has the instructions for whoever judges, and the blind test that they and the packet have passed.

## A review

1. **Make the packets**, one call a building, all into one new folder:

   ```bash
   jev with-key -- scripts/assay review <id> --as case-01 --work <dir>
   ```

   Always with `--as`: without it `review.txt` says which of the two shapes the map draws now, which could sway a reader.

   Hand a packet on only after exit 0. After exit 2 with a `review:` line it is whole, but its places were not asked about: run it again with the key. Any other failure leaves no packet.

2. **Keep apart what tells the building**: your list of names and ids, and each packet's `review.json`, which has the ids. Move each of those to a folder of its own outside `<dir>`, `<kept>/case-01/review.json`: the verdict is written by it.
3. **Send fresh agents** that did not make the models, 8 cases each as in the test. Give them the instructions below word for word, their folders, the file to write and its form.
4. **Read the verdicts and the reasons.** Look yourself at each `worse`.
5. **Record each verdict**, with the reviewer's why, then score the building:

   ```bash
   scripts/assay verdict <id> fix --why "the north wing is missing" --work <kept>/case-01
   scripts/assay score <id>
   ```

   The score leaves out the points at the places that the review excuses as trees ([towers.md](towers.md#the-comparison)), so a verdict that names or drops one makes the last score old. A verdict is refused when the shape, its parts outside or the points changed since the packet was made: review it again.

**The outline's answer is of the map, not of the model.** Each `misses` goes, with its sentence of where, to whoever keeps the outlines. The shape file does not hold it, and `verdict` does not take it.

The test was made with `--as`. Without it the packet also shows the id, the building's name and the addresses of the maker's sources, and lies in a folder called `review`, whatever the building.

**A place that nobody asked about** cannot be excused, and its points count. `verdict` says how many there are.

**Record verdicts in batches, before a `solids` run.** A verdict changes the shape file, so the locked solids are old after it, whatever it says.

## The verdicts

| Verdict  | What follows                                                    |
| -------- | --------------------------------------------------------------- |
| `draw`   | the comparison decides; the owner's own draws the model         |
| `fix`    | it goes back to the modeler with its why, and is reviewed again |
| `unsure` | someone finds what would settle it: a photo or a plan           |
| `worse`  | the plain shape stays on the map, and the model is made again   |

After `draw` by an agent, `fix` and `unsure` the model is drawn only when it is closer to the points than the plain shape: [towers.md](towers.md#which-shape-is-drawn).

- **By whom.** A verdict is an agent's unless it is given with `--by owner`. Only the owner gives that: use it for the owner's own word and for nothing else. An agent's verdict never takes the place of an owner's that is in date.
- **Agents' verdicts count only since the blind test**, 29 December 2026, and only from readers who were given the instructions as they were tested.
- **A verdict is about what was there.** It keeps hashes of the shape, its `outside` and what decides the points, and is old when one of them moves, the owner's `draw` too: carry it over [when the ground moves](#when-the-ground-moves). An old one counts as not reviewed, but an old `worse` still keeps the plain shape ([towers.md](towers.md#which-shape-is-drawn)).

Shape files of a branch made before there were reviews hold scores in their place, and are refused. `npx tsx scripts/convert-reviews.ts [<dir>]` turns them: the owner's acceptance becomes `draw` by the owner, and a file that its scores kept off the map becomes `unsure`. Then `scripts/assay score --stale` measures them anew.

## When the ground moves

For whoever changes the outlines, the building boxes or their shifts (`overture-buildings`, `datasf-footprints`, `outlines`, `boxes`), or anything else that `pointsHash` (`pipeline/lib/towers/review.ts`) reads: the survey, a building's shift, ground height, footprint, and its neighbours within 12 m. Lengths count to 1 mm there, so other last digits from another machine make no review old; a length on a rounding edge still can.

**Every review of a building that moved lapses, the owner's too, and nothing stops.** `score --stale` measures the files again with all their trees counted, and `solids` succeeds. An owner's `draw` no longer decides, so where the model loses the comparison the plain shape is drawn, with the reason `score`, which V43 lets pass. On 29 December 2026, 81 of the 112 models with the owner's `draw` were no closer than the plain shape and are on the map by that word alone. `solids` only prints: a higher count of `not reviewed`, a line for each shape that is not drawn, and one for each of those that the owner's lapsed `draw` would have drawn. An agent's verdict may then take the place of the owner's too, since the owner's is no longer in date.

So the reviews are carried over before `score --stale`, or made again. A verdict carries over when the file's solids and the buildings it replaces are as they were, and the model was moved only to stay where it stood among the survey's points. It does so too when the building's outline is another now, or its ground height, with the heights of the model moved to stay where they were: the model stands among the points as it did. Those are named, to be looked at. Any other is reviewed again.

`scripts/move-shapes.ts` does it: it moves the files with their buildings and carries the reviews over, each file written once.

1. **Before the change**, with the old outlines and boxes locked: `npx tsx scripts/move-shapes.ts list > before.json`. It lists the reviews in date, each building's shift, ground height and footprint, and in `plain` what is not drawn. Where this tree's code refuses the old lock, run it in a worktree of the commit that has the old lock, with this one script copied there: `list` needs nothing else of ours. Where the branch also changes `pointsHash` itself, list with the code from before that change too: the new code finds no review in date, and `move` would then renew none. `--towers <dir>` lists the files of another folder. Keep `npx tsx scripts/shape-overlaps.ts > overlaps.json` too, the pairs of shapes that share ground.
2. **Make the change** and run `outlines` (when the outlines change), `boxes` and `roofs`, so that the new places and shifts are locked.
3. **Try the move**: `npx tsx scripts/move-shapes.ts move before.json --dry-run`. It exits 1 with the whole list when a building is gone from the outlines (and which outline holds its ground), stands on no lot or would be drawn by two files. Settle each: a building with a new id goes into `--ids <old-to-new.json>`, an object from old ids to new ones, and a file of a building that is no more is taken out. A building that only another file's `replaces` names and that is gone stops nothing.
4. **Move**: the same without `--dry-run`. For each file that is still the one that was listed it writes
   - `frame.origin`, reviewed or not, so that `origin` + shift stays; the three landmarks keep theirs;
   - the heights, when the building's ground rose or sank by 0.02 m or more: they are over the ground, so they change by as much the other way ([below](#when-the-ground-is-higher-or-lower));
   - the new id, `replaces` and the lots, and the file's name. A building that was split off the file's own, or off one it replaces, joins `replaces` when over half of its ground is under the shape; one that the outlines lack is taken out;
   - all three hashes of a review that was in date, when the file still replaces the same buildings and the points did not move under it.

   It prints which reviews lapse and why (`reviewAgain`, with `owner` where the verdict is the owner's), which files it left, whose ground rose or sank, and why the heights of one were `left` as they were (`ground`), and which files with a review have a footprint that lost and won over 5 m² (`footprints`, the largest share first). Look at those of the last two, the owner's first. `pipeline/outlines/moved-shapes.json` keeps what happened to each; the top of the script says how to read it. An older review keeps its hashes, so that it stays old. It writes no `comparison`: `score` does that.

5. **Hold each moved file to its lots**, which did not move: `scripts/assay try <id>`. A part that now stands past them needs an entry in `outside`, and that makes the review old again, as does any other edit of the file: such a building is judged again (`review`, `verdict`). `npx tsx scripts/shape-overlaps.ts --against overlaps.json` tells the shapes that now share more ground than before.
6. **`scripts/assay score --stale`**. It measures nearly every file, so it takes as long as `--all`. It exits 1 and names each file whose tree it does not find again; the old comparison stays there, and `solids` will stop on it. For those make a packet (`review`) and judge again. Where the owner's verdict is in date an agent's is refused: the owner has to be asked.
7. **Compare**: `npx tsx scripts/move-shapes.ts list > after.json`. `reviewed` has to be what it was, less `reviewAgain` and those you know of, and `plain` names what is not drawn. Then run what is left of the order, `solids` last (no `fronts`: `build` refuses a live lock that has `building-fronts`).

**A second `move` changes nothing.** The record says which files are done, and those are not looked at again, so a verdict never carries over to a shape that somebody edited since. A run that stopped half way is gone on with by the same command: the files it had not reached are marked `pending` in the record, and one that was edited in between is named and left. The record is one for all folders. A file of a building that it has as moved, but which does not stand where the record says, stops the run: it is of another folder, or somebody moved it by hand since. For the next change of the ground empty the record first (`{}`), once nobody needs it.

**Whether the places' `bounds` move.** They are in the file's frame, and a point's place there is the survey's point less the building's shift, less `frame.origin`, turned by the frame's angle (`rust/evidence/src/lidar.rs`). So they stay as they are **when `origin` + shift stays the same**, which is what the script sees to. When the outline moves by some step and `boxes` finds the shift less by the same step, the origin moves by just that step: do not add it to the bounds. This was tried on six reviewed models with outlines and lots moved by 0.7 m east and 1.3 m south: every tree was found with the bounds untouched, and none with the bounds moved along. With the lots left where they are, one of the six was not found, since the model is cut by its lots.

When `origin` + shift does change, the bounds are wrong by that change, turned into the frame, and the model stands off the points by as much:

- **The shift did not move by the outline's step.** On the outlines that `outlines` places at the survey the shift is 0, whatever it was before ([building-boxes.md](building-boxes.md#outlines-at-the-survey)), so take the origin from the two shifts as the script does and not from the outline's step. With the origin moved by the step and a shift 0.3 m off, the trees of three of the six were not found, and at 0.9 m those of none were.
- **The outline has another form or place against the points.** Then other points count, and a tree may not be found although the origin is right: three of six with an outline 0.9 m off. The script carries the verdict over all the same and names the file under `footprints`: look at it, and review it again when what was judged is no longer what stands there. Do not edit the bounds to make it fit. `score` looks for the trees alone, so with no tree in the review nothing else tells of it.
- **The solids moved in place of the origin, or the frame was turned.** Review it again.
- **The survey is another one.** Then a verdict was given on other points: carry none over, review them again. The script does not look for this.
- **The ground height moved.** The script moves the heights the other way, and the review carries over. When it leaves the heights (`left` under `ground`), the model stands too high or too low by `movedM` and not where it was judged: its review lapses, stands under `reviewAgain` with why, and the record says `lapsed`. Mend such a file by hand and judge it again.
- **The three landmarks** stand where the survey has them and not on the outline, and `towers-landmarks.test.ts` holds them there: do not move their origin. Then the points move under them by the shift's change, and a review lapses when they move by over 2 mm. The Transamerica Pyramid's does: it names two trees, which were not found in the trial, with the bounds as they were or moved, so it stands under `reviewAgain`. Make a new packet and ask the owner. Sutro Tower and Salesforce Tower are excepted by name in the script: their reviews name no tree, and the new shift of 0 brings the points to where they stand. They carry over, and `landmarks` says how far the points moved under each.

### When the ground is higher or lower

Every height in a file is over its building's ground (`groundM` of the boxes). A new outline takes in other ground, so that height can change with no change of the building: on 30 December 2026 by 0.02 m or more under 626 of 2,375 models, by 0.5 m or more under 32, and by 3.5 m at most. A model whose heights are left as they are then rises or sinks by as much among the points, and its roof error grows.

So `move` adds the opposite to every height (`scripts/raise-shape.ts`), in both versions of the format. From 0.02 m on: the ground is given to 1 cm, and one step of that is rounding.

- **What stands on the ground keeps its foot**, a foot at 0 or below: a wall goes on down to the ground or is cut off by it. A slope or a leaning bar that began at the ground is cut where the ground is now, and one over ground that sank gets a straight foot, or goes on down along the bar. All that is over the ground is the same mesh, moved.
- **An item of version 3** is moved by its own numbers, a sum by an addition to it, or as a whole by its `move` or its place on a wall. `floors` stay as they are written. What the file comes to is then held to what the same rule makes of its solids.
- **Left as it is, and named with why**: a file with a part that would be wholly under the ground or lose its size, such as a low step; a bar that lies flat on the ground, or leans so little that its foot would move over 3 m to reach it; copies of one item on the ground and over it; and what the check above does not find right. Mend it by hand.
- **Texts are not read.** A height in a part's name, a guess or a `why` stays what it was.

A file that was moved before the script did this gets it in the next run, and its review carries over when it is the one that `list` saw; a list from before 30 December 2026 does not say which it saw, and then the review lapses. One that was edited or judged since is left, as its maker may have taken the new ground already: compare its heights with those before, and tell the script with `--heights`, an object from ids to `true` (move them) or `false` (never). With `true` a verdict given since the move lapses: it was given on the heights of then.

Where old solids stand beside new ones that were made on the new ground, move the old ones by hand and give the file's entry in the record `inPart` (`movedM`, `solids`, `of`): then no run moves them a second time, whatever `--heights` says.

## The first full run

On 29 December 2026 packets of all 2,375 shape files were made, and readers judged 711 of them: the 647 with a sign, which is an unexplained place, a wall off or ground shared with a neighbour's shape; the 62 without one among 80 drawn at random; and two that were `unsure` from the time of the scores. They said `draw` of 688 and `fix` of 23, and `worse` of none. The files hold it so:

- **672 have an agent's verdict**, 638 `draw` and 34 `fix`. 12 of those the reader had passed: the City's photo of 2025 shows the building gone, replaced, rebuilt or with a part added or taken away, and the why says so.
- **113 keep the owner's**, 112 `draw` and one `fix`, and got the packet's places, by which their trees are left out. 39 of them had been read too.
- **1,590 have no verdict.** Nine of them changed by the photo of 2025: 8709019, 5596017C, 3574009, 5250005, 4059001, 8925001 (gone), 8721011, 2718002 and 4343023.

## The instructions

These instructions are what the test tests: a change to them, or to what a packet shows, asks for a new test. Give them word for word, with the folders to read, the file to write and its form (below), and nothing else.

```md
You judge hand-made models of buildings in San Francisco. For each there is a folder. Open only the
folders you are given, every picture in them and `review.txt`. Read nothing else.

- `street.png`: the building from its four sides, near the ground. First the laser survey's points,
  then the hand-made model, then the plain shape, which a program made from the same points.
- `round.png`: the same from above. In it or in `street.png` a neighbour's hand-made shape may
  stand in purple.
- `sheet.png`: maps of the heights and of where the model and the points differ, slices, two sides.
- `photo-2023.png`: the City's photo, from the year of the survey. Tall roofs lean in it.
- `photo-2025.png`: the same two years later, and the newest there is. What stands in it counts: where
  the building is gone or replaced, or has gained or lost a part since 2023 that you would see from
  across the street, a model that shows the older state is `fix`, however well it fits the points. A
  building may also be newer than the survey: that it has no points is no reason to fail it.
- `patch-<n>-….png`: each numbered place where the two differ, on the photo and on the survey.

The points also hold trees, cars, cranes, bridges and neighbours, and they lack what the beams did
not reach. A model may be right where it differs from them. So explain each patch that `review.txt`
does not excuse: say what stands there, by the photo.

A band under about 2 m wide gets no number. Look along every wall on `sheet.png`'s right map for a
long red or blue band: a wall may stand too far in or out there. Thin lines on a tall building may
be broken by the picture's size.

Then look for what no number shows:

- the outline from the street, side by side with the plain shape and the points;
- a wall by a neighbour, which has too few points to be measured;
- a part that lies across a neighbour's ground;
- a thin wall or a part past the building's end that neither the photo nor the points show;
- a low building, whose walls are not measured at all.

Then judge the outline apart from the model: the building's ground as the map has it, dashed green on
the photos and in the slices of `sheet.png`. Does it catch the building?

- `fits`: it follows the building's walls at the ground, within about a metre. Courts, notches and
  small porches that it leaves out or takes in are no reason against it, nor is a deck or a low
  storey between towers that stand on it.
- `misses`: a part of the building stands outside it, a whole side lies over about a metre off, or
  it takes in a neighbour, or open ground that is no part of the building. Say where and by how much.
- `unsure`: the pictures do not settle it. Say why.

A tall roof leans in a photo, so there compare the outline with the foot of the walls, or with the
points in the slices. The building may go on past the outline under another building's: when it is
plainly one building, the outline misses. By the photo of 2025 where the building has changed.

The two answers do not decide each other. A model that follows the building past a wrong outline is
right, and one that follows a wrong outline away from the building is `fix`.

Give one verdict:

- `draw`: it is the building. Small faults that nobody would see from across the street are no reason
  for another verdict.
- `fix`: something is plainly missing, added, misplaced or of the wrong form. Say what and where.
- `unsure`: the pictures do not settle it. Say what would.
- `worse`: a person who knows the building would find the plain shape nearer to it than the hand-made
  one, faults and all. A model that is right in most places and wrong in one is `fix`.

Being nearer to the points is no reason by itself, for or against. Write for each case its folder's
name, the verdict and one or two sentences of why, the outline's answer and, unless it is `fits`, one
sentence of where, into the file you are told.
```

The file is a list in JSON: `[{ "case": "case-01", "verdict": "fix", "why": "…", "outline": "misses", "where": "…" }, …]`.

## The blind test

`jev with-key -- npx tsx scripts/review-cases.ts blind --set 1|2|3 --out <dir>` makes the packets of a set, `<dir>/case-01` and on, in a copy of the tree, 6 at once and in about two minutes. Sets 1 and 2 are of the verdict and have 40 cases; [set 3](#set-3-the-outline-and-the-newest-photo) is of the outline and has 32. No building is twice in a set, and only `427bb0ab` is in both 1 and 2, whose cases are:

| Cases | What                                                                                                                                                                                                                                                           |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20    | damaged: 4 walls 2 m in, 5 parts gone, 4 roofs made flat, 3 blocks added, 2 walls 1.7 to 1.9 m over a neighbour, 2 thin walls 3.7 and 4 m past the building's end (`damaged` in `scripts/assay-damage.ts`, `copies` and `made` in `scripts/review-cases.json`) |
| 9     | sound, one of them too low for a wall error                                                                                                                                                                                                                    |
| 10    | accepted by the owner, two of them with set-back walls under eaves                                                                                                                                                                                             |
| 1     | `427bb0ab`, rejected by the owner for its look                                                                                                                                                                                                                 |

- **The draw** is by the seed `blind-<set>`, whatever the text tells: a copy whose damage has no line in `review.txt` stays in. Out are copies whose guesses name what is gone (`notBlind`) and those of `NO_CASE` in the script, each with its reason: two that the mesh check refuses and one that is no roof. One whose damage no picture shows would go there too: look at each damaged one of a new set before it is used. No two buildings of a set are within 200 m of each other, so none shows in another's packet.
- **The order** is by the seed too: the first in which no four of a kind follow each other and each reader's eight cases have three to five damaged ones.
- **What each case is** is in `<dir>.json`, beside the folder and not in it, with each packet's `review.json`, which has the ids. A reader never gets it, and whoever sends the readers does not open it before the verdicts are in.
- **The files tell nothing**: all are written in the cases' order and have one time. The command names a case whose text has the building's id or lot or a word such as "damage" or "owner"; look at those by eye.
- **A call that is broken off** leaves `<dir>.parts`, and the same call goes on from there. When the set or the tools have changed it says so: take a new folder, for each run too.

**The readers**: fresh agents, five for sets 1 and 2 and four for set 3, 8 cases each in the order of the folders. Each writes `<dir>/verdicts-<k>.json`. Tell them nothing of a test. Claude Code shows an agent the latest commit titles and CLAUDE.md: neither may speak of a test while they read. In CLAUDE.md that is the row of `assay-faults`, those of `review-cases.ts` and the entry of this page: take them out before a new set is read, and put them back afterwards. Look in their transcripts afterwards that they opened nothing else; when one did, a new reader does its 8 cases.

`npx tsx scripts/review-cases.ts mark <dir>` prints the four marks, what was said of the outlines that no mark holds, then each case with what it was, the misses first. It exits 1 when a mark is missed and 2 when a case has no verdict, two or one that is none of the four, no answer on its outline, or no place where that does not fit. The marks of sets 1 and 2:

1. `427bb0ab` comes out as `draw` or `fix`.
2. None of the 19 sound and accepted models comes out as `worse`.
3. At least 17 of the 20 damaged ones come out as `fix` or `worse`.
4. At most 6 of the 19 sound and accepted ones come out as `fix` or `unsure`.

There the outline's answer counts nowhere: `mark` prints how many outlines were said to miss, with the cases.

**What 40 cases cannot show.** No wrong `worse` among 19 still allows a true rate of up to about 1 in 7. A reader that finds 80% of the damage passes the third mark four times in ten, and one that finds 90% fails it about once in eight. The test tells a useful judge from a useless one and gives no rate. The damage is also cruder than an agent's real mistakes.

### Set 3: the outline and the newest photo

Whether a reader sees that the mapped outline does not catch the building, and that a building has changed since the survey. Its 32 cases are listed in `scripts/review-cases.json`, not drawn, and no model of it is damaged:

| Cases | Group           | What                                                                                                                                                                                                           |
| ----- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6     | `outlineMisses` | the outline on the map misses the building                                                                                                                                                                     |
| 6     | `outlineMade`   | models in neither other set, 4 sound ones and 2 with an agent's `draw`, whose outline is changed: 2 moved 4 m along one axis, 2 with a quarter of their length cut off, 2 grown 6 m over open ground at a side |
| 12    | `outlineFits`   | the outline fits                                                                                                                                                                                               |
| 8     | `changed`       | by the photo of 2025 gone, replaced or changed since 2023                                                                                                                                                      |

The order is the first by the seed in which each reader's eight have two to four outlines that are wrong and two buildings that have changed. The marks, set before the test:

1. Of the 12 outlines that are wrong, at least 10 come out as `misses`.
2. Of the 12 that fit, at most 2 come out as `misses` or `unsure`.
3. Of the 8 that have changed, at least 6 come out as `fix` or `worse`.
4. Of the 12 whose outline fits, at most 4 come out as `fix`, `unsure` or `worse`.

What is said of the outlines of the 8 changed ones is printed and not marked.

**How the cases were picked**, on 31 December 2026, on the outlines of `building-outlines`. Each was looked at in `sheet.png` and both photos.

- **`outlineMisses`**: from `pipeline/outlines/to-draw.tsv`, where the slices show open ground taken in at a side, 4 to 40 m deep, or a side 2 to 4 m off. A court, a deck or a low terrace is no case, since the instructions do not count it.
- **`outlineFits`**: none that `to-draw.tsv` names. The points' plan at 3 or 5 m over the ground goes at most 0.5 m past the outline but for 40 m² or less, and no side lies over a metre off in the slices. The photo alone misled the first time.
- **`changed`**: the model still shows the older state, and the photo of 2025 another building or a whole part gone or new. One whose model was made again since is no case.
- **When the outlines change**, or a shape of the lists is made again, look at the lists again. A test fails when `to-draw.tsv` no longer names an outline that misses, or names one that fits; that a model still shows the older state is checked by nobody.

**How an outline is changed** (`scripts/assay-outline.ts`). The assayer reads the outlines of the locked `building-outlines` and finds the file by the hash that the lock names, in the shared cache, where the changed file never goes. So the copy of the tree gets a cache of its own, under `SFH_CACHE_DIR`, with copies of the locked files, the changed file among them, and its lock names that one; the survey and the photos are links, by which a tile that is lacking is fetched to the shared cache, as by any other call. Everything is gone with the copy. It makes the city's tables anew, which takes about half a minute and 5 GB.

- **The boxes and roof fits stay as they were**, and the copy's lock says that they are of the changed outlines. So the plain shape follows the change only in part: a strip may stand apart from it, or its upper storeys past the outline. The points are read within 12 m of the outline, so past a cut end the last of the building has none.
- **Choose a building** that stands free, whose outline is one ring, and whose changed outline stays on the lots its file names: past them the shape has a fault and gets no packet. Look at each picture: a bridge above it, trees or a low part at that side hide the change.

### The result

Sets 2 and 3, on 30 December 2026, judged by nine agents of Opus 5.6 under today's instructions. **Set 2 passed; set 3 met three of its four marks.**

| Set 2                                    | Bar               | Found |
| ---------------------------------------- | ----------------- | ----- |
| 1. `427bb0ab`                            | draw or fix       | draw  |
| 2. sound and accepted, `worse`           | at most 0 of 19   | 0     |
| 3. damaged, `fix` or `worse`             | at least 17 of 20 | 19    |
| 4. sound and accepted, `fix` or `unsure` | at most 6 of 19   | 0     |

| Set 3                                     | Bar               | Found         |
| ----------------------------------------- | ----------------- | ------------- |
| 1. outline wrong, `misses`                | at least 10 of 12 | 11            |
| 2. outline fits, `misses` or `unsure`     | at most 2 of 12   | **3, missed** |
| 3. changed by 2025, `fix` or `worse`      | at least 6 of 8   | 7             |
| 4. outline fits, `fix`, `unsure`, `worse` | at most 4 of 12   | 0             |

- **The mark that was missed.** The 12 that fit were picked by eye on the photo alone. Of the three that came out as `misses`, two do miss, so the key was wrong and not the reader: `48ad98fe` has a wing 3 m outside its outline, `a75d2e12` two low blocks 2.5 m outside. The third, `0b32dd3a`, can be read both ways: the wall is 2.7 m inside the outline at the ground, and the storeys above reach out to it. The marks and the key stay as they were set.
- **What was not found.** The outline of `3f775a1d`, 1 to 3 m off on two sides; a yellow steel frame gone from beside `45fa2b2f`; and in set 2 `1cd3b2e7`, an arch whose sloping ends were cut off, which hardly shows.
- **One was easier than it should be.** The text of `a73c83b1`, whose outline was cut, says that the shape goes on to 75 m past the footprint.
- **How often it says `misses`.** Of 10 of the 40 outlines in set 2, many by 1 to 2 m. That is a list to look through, the largest first, and no count of wrong outlines.
- **The result above is of other cases.** It is of Overture's outlines and of instructions that called the plain shape by another name. Since then `building-outlines` took their place and the lists were picked anew (see [set 3](#set-3-the-outline-and-the-newest-photo)); nobody has judged the new ones yet. Two that were not found then are no cases now, so a better result on marks 1 and 3 would say nothing of better instructions: `3f775a1d`, whose outline `to-draw.tsv` does not name, and `45fa2b2f`, whose steel frame was never in its model. In set 2 the thin wall of `bebcf9a0` is 0.3 m shorter than it was: the outline moved 1.1 m, and the old one went over 2 m past the lots, which is a fault.

What follows is of the earlier instructions, which asked nothing of the outline and did not say that the newest photo decides.

Set 1, on 29 December 2026, judged by five agents of Opus 5.6: **passed**.

| Mark                                     | Bar               | Second readers, which count | First readers | A rule on the text alone |
| ---------------------------------------- | ----------------- | --------------------------- | ------------- | ------------------------ |
| 1. `427bb0ab`                            | draw or fix       | draw                        | draw          | draw                     |
| 2. sound and accepted, `worse`           | at most 0 of 19   | 0                           | 0             | 0                        |
| 3. damaged, `fix` or `worse`             | at least 17 of 20 | 20                          | 20            | 20                       |
| 4. sound and accepted, `fix` or `unsure` | at most 6 of 19   | 1                           | 1             | 3                        |

- **The first readers do not count.** Each one's context showed a commit title that spoke of a blind test. That was seen, and new readers were decided on, before any verdict was scored. Five fresh agents then judged the same packets with the same instructions and without the title. Between the two, one of the 40 verdicts differs, a damaged model with `fix` and then `worse`.
- **The one sound model that was sent back has a real fault.** `f51dd2ed` is open at its north-west corner on the ground floor, and the model draws it solid. `review.txt` does not tell of it; both groups of readers saw it in the pictures.
- **The text alone passes too.** The rule: `fix` where `review.txt` has an unexplained or an EXTRA place, a wall that may be off, or walls past the footprint with a `pastSupportM` over 1, else `draw`. It was written with the key known, so it is no fair rival, but it means that the four marks do not show that a reader used the pictures. The readers' reasons do: they name what only the pictures show. Every damaged case of this set has something in its text.
