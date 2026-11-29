# The game

## The game

The game is one map. Paint rooms for homes until the goal is met; after Start the page is the
simulation tool for the rest of the game: the map with the opening's camera and buildings, the
timeline, Play and Pause, held to the policies the rounds offer so far. Twelve real policies come
three a round over four rounds (`catalogue/rounds.ts`); round 0 is current law. Round 4 offers No
discretionary review, Public bank and the Second state housing bond (`state-bond-next`). The saved
state is version 3: the round, the month to beat, the policies the player can edit and the wins. The
rules and saved games live in `src/lib/game/`:

| File                                 | Holds                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `state.ts`                           | `GameState`, `Win`, `NEW_GAME`                                                                               |
| `upgrade.ts`                         | `upgradeV2`, `V2_LADDER_YEARS`, `V2_KEYS`: a version 2 game read as version 3                                |
| `save-shape.ts`                      | `GameSave`, `SaveEntry`, `parseGameSave`, `parseGameState`                                                   |
| `rounds.ts`                          | `judge`, `Verdict`, `monthsBetween`, `spanText`, `fitState`, `takeWin`                                       |
| `offer.ts`                           | `addEntry`, `offerThrough`, `keyedById`, `catalogueDoc`, `onKeys`                                            |
| `round-panel.ts`                     | `roundPanel` (the round panel's text)                                                                        |
| `reward-cards.ts`                    | `rewardCards`, `RewardCard`, `figureText`: the gift's cards and their figures                                |
| `reveal/`                            | `plan.ts` (beats, landings, focus), `gift-reveal.svelte.ts` (`GiftReveal`)                                   |
| `limits.ts`                          | `Limits`, `limitsOf`, `within`, `runnable`, `isGiven`, `isFixed`, `whatFixed`, `canRemove`                   |
| `words.ts`                           | The store's and the sync's words                                                                             |
| `catalogue/rounds.ts`                | The twelve policies (`CATALOGUE`, `POLICY_KEYS`, `ROUNDS`, `keyOf`, `keyOfId`, `keyIds`); `RETIRED`, `KNOWN` |
| `ui/`                                | The screens and header parts                                                                                 |
| `store.svelte.ts`, `saves.ts`        | The store, `MAX_SAVES`, storage keys                                                                         |
| `save-sync.svelte.ts`, `save-api.ts` | The browser's sync with an account                                                                           |
| `e2e.ts`                             | The e2e seam's readers                                                                                       |

Syncing saved games to an account is [game-save.md](game-save.md). The page's shell, autosave and
the simulation are [sim-page.md](sim-page.md); the timeline and its worker messages are
[timeline-ui.md](timeline-ui.md); the map's interfaces are [map-interfaces.md](map-interfaces.md).

## The page

The game has one address, `/`. `/sim` is a 308 to `/` (`src/routes/sim/+page.ts`), query dropped.

`src/routes/+page.svelte` picks the body: nothing until mount, then the editor of the open game,
the simulation when the game's `phase` is `'runs'`, else the opening. The opening
(`src/lib/shell/PaintOpening.svelte`) is the brush editor on the map with the plan's autosave. When
the latest complete score meets the goal and no pointer is held, `game.won()` runs and the opening
card shows (`OpeningCard`, `opening-start`). Start reads the map's camera and calls
`game.startRuns()`; a refused write keeps the opening and says so. The simulation (`SimRoute`,
then `SimPage`) mounts with that camera as `initialFrame`, so the map remounts once at Start and
keeps its view.

After Start the page is one screen, the simulation tool, at every load: the map (never locked or
flattened), the timeline with its Playhead, chart and rows, Play and Pause (Space too), the map
key, project cards and the tooltip, held to what the game offers ([Limits](#limits)). When the
document loads in a game, `SimPage`'s `load` adds every catalogue policy of rounds 1 to the
current round, and every editable key, that the document lacks, off (`offerThrough`), as the
store's reset (no undo step).

`addEntry` puts a round's policy in force from month 1 with no end, except a money policy, which
starts in its preset's earliest month (`presetStartMonth`: the preset's first event at least six
months after `asOf`, plus its lag, held to the window; [sim-funding.md](sim-funding.md)).

A catalogue policy's key is its id (`keyOfId`): `addEntry` names a transit policy `transit-rail`
and the policies a preset adds `housing-bond`, `housing-bond-2`, ... (`keyIds`). An edit to what a
given measure pays clears its `preset` (the player's own measure, `lens.ts`), but never its id, so
the policy stays keyed: it runs, its row reads Edit and the open editor stays open, and no load adds
a second copy. A catalogue timing policy keeps its name through a custom edit (`readTiming` leaves
a policy `keyOfId` names alone). `keyOf` tries the id, then the preset: a document with no keyed
ids (a version 2 game's, its bought policies added with "+") is keyed by preset, and
`offerThrough` first gives each such policy its key's id (`keyedById`, for keys no id names yet),
changing nothing else, before any edit can clear the preset. Published documents carry these ids;
outside a game they are plain ids.

The header has no steps; the site name is the way home. In the opening it shows the name, the save
state, the pinned room score, Publish and the Menu button. After it: the name, the round ("Current
law", "Round 2", "Every policy": plain text, not a control; `round-label`, below sm in the Menu's
panel beside the name as `round-label-menu`; only on `/`, never for the open game and never on
`/p/<id>`, `/s/<id>` or another page, whatever game the browser holds), the save state (or
"Updating"), the pinned goal (`GoalHeadline`: pending, win or late) and the actions: Undo and Redo while a pointer is
coarse, Publish and the Menu button. The Menu holds the saved games (`GamePanel`), the account entry
and About. In the open game the Menu has no game part. Below sm the pinned item leads the bar
and grows to the Menu button, the status cell between them.

In a game the goal is `defaultGoal(asOf)` with the target as its deadline (the legal deadline,
`defaultGoal(asOf).deadline`, while there is none) and the e2e amount when one is set.

## The game's state

`GameState` (`state.ts`), version 3:

| Field        | Holds                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------- |
| `phase`      | `'opening'` or `'runs'`                                                                     |
| `firstWinAt` | ISO time of the first room goal met, or null                                                |
| `round`      | Rounds offered so far, 0 (current law) to `ROUNDS` (4)                                      |
| `target`     | The first day of the month to beat, or null (none yet: the legal deadline stands)           |
| `editable`   | Catalogue keys the player can edit, sorted                                                  |
| `wins`       | `Win[]`: `round`, `goalMonth`, `beat` (the target it beat, or null), `at`, `datasetVersion` |
| `finished`   | The last round was won: every policy but painted zoning                                     |
| `own`        | Upgraded from version 2 with a run played: transit rules outside the catalogue run          |

`NEW_GAME` is the frozen new game: phase `'opening'`, round 0, no target, nothing editable, no
wins, not finished, not own. Nothing is reset in place: a new game is a new save made from
`NEW_GAME` (`structuredClone`).

`firstWinAt` is set once, by `game.won()`, at the first room goal met. That is also when the
account is made: the sync mints an anonymous account at the first win ([auth.md](auth.md)). A
refused write leaves `firstWinAt` null, so the next win tries again.

`takeWin(state, { goalMonth, on, datasetVersion, at })` (`rounds.ts`) is what a win does: the
target becomes `goalMonth` (kept when null), a `Win` is added with the old target as `beat`, every
key in `on` that is offered becomes editable, and the round goes up by one; a win in the last round
sets `finished` with every key editable; a win once finished changes only the target and the wins.
`fitState(state)` fits a state to this build: unknown and duplicate editable keys dropped (sorted),
the round held to `ROUNDS`; it returns the same object when nothing changes.

### Taking a win

There is no victory dialog: the win is the pinned goal's state and its gift. A win that arrives
on the page plays the goal's arrival (a ripple, the gift popping in, line 2 counting up to the
margin; `data-arrival="running"` on `goal-headline` until all three end). The gift can be pressed
at any time, during the arrival too; only while its reveal runs (`giftOpening`) is it disabled.
Pressing the gift calls `SimPage`'s `takeWin`: `game.takeWin` with
`onKeys(document)` (the keys whose policies are on), then the store reset to
`offerThrough(document, round, cal, editable)` of the new state (no undo step, so Undo and Redo
are cleared and no earlier step can remove an offered policy), and the autosave flushed. Then
`rewardCards(before, after, cal)` gives one card per new policy (the one "Every policy" card when
the win finished the game, none when it was finished before), `landingsOf` pairs each with the
rows its entry added (a card with no row has no target), and a `GiftReveal`
(`reveal/gift-reveal.svelte.ts`) holds them: the beat as `phase` (`box`, `deal`, `turn`,
`accept`, `land`, `settled`, forward only), the ids of the rows the cards have not reached
(`withheld`) and the motion (`'full'` or `'reduced'`, read from `prefers-reduced-motion` when the
win is taken). `RewardDialog` is mounted on it.

The beats, each ending on its animations' `finished` (never a timer):

1. **The box** arrives, shakes and opens, confetti leaving it.
2. **The deal**: the cards fly out of it face down.
3. **The turn**: each card turns over, its icon drawing, a shine crossing and its figure counting.
4. **Accept** pops in and takes focus. From here the dialog waits.
5. **The landing**, on Accept: the backdrop clears; for each card in the timeline's order the
   timeline brings its row into view (`revealRow`), the card flies to it, the row is released and
   starts to flash (`flashRow`) as its New pill pops, and the next card flies `LAND_GAP_MS` later,
   the flash running on under it. Below md the cards first shrink and drop to the bottom, and each
   lands on its kind's line (the new count pops).
6. **The settle**: the reveal is `settled`, the dialog closes and `SimPage` unmounts it.

The page stays as it was before the gift until each beat reaches it: the new rows are withheld
(drawn hidden, not counted by the kind's count or New count) until their card lands; the goal
headline keeps the win, the ruler's target flag the old target and the header's "Round N" the
old round (`useHeldRound`, `TimelineMode`'s `gift` prop), with the gift still drawn in the goal
but disabled, with no jiggle or pulse. At the settle they take their new values: the flag slides
once to the new target (one Web Animation, `slideGoalFrom`) and the pending state returns.

A press or a key during the box, the deal or the turn jumps to Accept with every card face up;
during the landing it finishes the flight or gap in progress, stops waiting on a scroll, finishes
the rows' flashes (`finishFlashes`) and skips the rest, as does the width crossing md (the page
settles for the new width). Escape and Enter press Accept; Tab stays on it. A skipped landing and
the reduced form settle the same way: every row shows, from md every kind that got a row opens and
the last new row is scrolled into view; below md every kind's sheet remembers its new row and the
first kind's line is scrolled into view.

Focus, once the dialog has closed: from md the last landed row's New button; below md the first
landed kind's toggle; with no landed row (the "Every policy" card, or a card with no row) the goal
button, and a game finished before opens no dialog and focuses the goal button too. A polite
status says "3 new policies in the timeline, switched off." (the landed count; nothing with none).

Reduced motion (read live): the dialog opens at Accept with every card face up, no box, no
confetti, no flight, no flash, no slide; Accept settles at once. Switched on after the gift, the
landing reads it at each card: the flights run at 0 ms, the scrolls are instant and no row flashes. The New pills and the kinds' "N
new" carry what the flights would have shown. A reload shows the settled state: no dialog, no
withheld row, the New pills and counts as saved.

The pinned goal stays pending until the next change. After a reload the same unchanged forecast
reads late ("Not earlier") once the target is seen: the win set the target to its goal month, so
the goal month equals the target and is not earlier. Both are by design. When the store refuses
the write nothing changes: the document, the history and the held win stay, and the gift can be
pressed again. The undo handler for a rejected run restores its document through `offerThrough`
with the game's current state, so the offered policies are never lost.

## Version 2 games

A game the points build saved (units, the tree's purchases, the ladder of deadlines, side goals and
the last run) is upgraded wherever it is parsed, in the browser and by `PUT /api/game`, and never
moved aside or deleted. `upgradeV2` (`upgrade.ts`) reads it leniently: only `phase`, `firstWinAt`,
`bought`, `rung`, `met` and `runs` are checked; anything else (units, side goals, the last run, a
field no build knew) is ignored.

- An opening is `NEW_GAME` with its `firstWinAt`.
- No run played: round 0 and nothing else.
- Otherwise: round `min(rung + 1, 4)`; the target is the first day of December of
  `V2_LADDER_YEARS[top - 1]` (2060, 2055, 2045, 2040) for the highest rung met above 0, else null;
  `editable` the bought node ids among the nine permitting and money keys (the version 2 node ids
  are the catalogue keys); one `Win` per met rung (`goalMonth` the first day of its `reachedOn`
  month, `beat` that rung's month, null for rung 0); `finished` when rung 4 was met (round 4 then);
  `own` true.

`own` keeps a version 2 game's own transit rule (`game-transit`) running at whatever reach and
height it holds, even above today's maxima. Its plan and policy text pass through unchanged.

## Limits

`limitsOf(state)` (`limits.ts`) is what the game offers:

| Field      | Holds                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| `open`     | False: a game                                                                                            |
| `whole`    | `finished`: every lever but painted zoning                                                               |
| `own`      | The state's `own`                                                                                        |
| `offered`  | The known keys (`KNOWN`) of rounds 1 to `round`, plus `editable`                                         |
| `editable` | `editable` (only known keys); every key when whole                                                       |
| `stops`    | The offered transit entries' stop types; every stop type when whole                                      |
| `money`    | Any money entry offered: the free measures run, and "+" offers those not retired (`federal-credits-off`) |

**A retired key.** `state-double` ("State money doubled") is `RETIRED`: in no round's offer, never
added to a new game, yet `isPolicyKey`, `entryOf` and `keyOf` know it, so a saved game that holds it
loads, shows and runs it, fixed, and the version 2 upgrade still reads it (`V2_KEYS`). A saved
round-4 game that holds `state-double` keeps it and also shows `state-bond-next`, switched off, so
its document lists four round-4 policies while the round panel lists three.

`OPEN_LIMITS` is open, whole and own with every key offered and editable, every stop type and
money: the open game and a page with no game.

`within(kind, policy, limits)` says whether one policy runs: everything when open; the selector
must fit the kind; a catalogue policy (`keyOf`) runs when its key is offered, whatever its values;
otherwise painted zoning never runs in a game, a protection runs once a stop type is offered, a
transit rule outside the catalogue runs when whole or own, other timings when whole, and money
outside the catalogue when whole, or when it is a `FREE_MEASURES` preset (`state-off`,
`federal-credits-off`, `isGiven`) and money is offered. `runnable(doc, limits)` keeps the policies
that do, and returns `doc` itself when none goes. The simulation shows the whole document, and the
worker runs and Publish sends the runnable one.

`isFixed(policy, limits)`: a catalogue policy the player cannot edit yet (not open, not whole, its
key not editable). Its row's switch is its only control: the row reads New, and selecting it opens
`PolicyDetails`, its values in words with no editor. `whatFixed(policy, limits)` is what the
Inspector's What reads: `isFixed`, or, in a game before the end, a given measure outside the
catalogue (the free measures, which run at any values); such a measure keeps its switch, order and
When, with `PolicySummary` as its What. `canRemove(policy,
limits)`: no game, a finished game, or a policy outside the catalogue.

## The screens and header parts

All in `src/lib/game/ui/`; none renders for the open game.

- **`OpeningCard`** (`opening-card`, `opening-start`): the room goal met; Start has focus.
- **`GoalHeadline`** (`goal-headline` with `data-state`, `goal-box`, `goal-headline-button`,
  `goal-line1`, `goal-phone`, `goal-bar`, `goal-line2`, `goal-gift`, `goal-live`): the pinned goal,
  the round's result state (P19). Props `{ state, words, fill, ongift?, panel? }`: `state` is
  `'pending'`, `'win'` or `'late'`; `words` from `pinnedWords(verdict, ctx)` (`ui/round-words.ts`),
  drawn from sm as line 1, the bar (`fill`, 0 to 1: the homes at the playhead's month over the
  amount) and line 2. Below sm it is `goal-phone` (count, " homes" in pending, a space, the rest:
  the month, "by Mar 2058"; then in a win or late a separator and the result, "2 yr 3 mo
  early"), from the bar's left up to the Menu with the bar under it. It reads on one line when it
  fits; when it does not, the result wraps beneath as a second line, within the 48 px bar, with no
  leading dot (the row starts one separator to the left of the clipped line), and nothing is cut
  off. The line is an inline-size container: at 17rem or less "homes" hides, at 13rem or less the
  short count ("82k") replaces the full one; the month and the result always show. Below sm the
  header's status cell is icons in a game: a spinner for "Updating" in a box always reserved, an
  icon-only "Autosave off" ([timeline-ui.md](timeline-ui.md), rule 32). A win reads "early" in
  words and adds an accent border; with `ongift` it carries the gift, a 30 px button named by
  `words.gift` that jiggles once every `JIGGLE_MS` (4 s, `ui/motion.ts`; a 600 ms turn,
  the keyframes' first 15%) and is still under reduced motion. A win arriving after mount plays
  the win beat (a ripple, the gift popping in, line 2 counting up to the margin) with
  `data-arrival="running"` on the root until it ends; reduced motion skips it. With `giftOpening`
  the gift stays, disabled, with no jiggle or ring. Win and late arriving after mount put
  `words.live` in the polite `goal-live` region; the state at mount says nothing. With `panel` the
  lines are a button (`aria-expanded`, `aria-controls`) that opens it under the goal; without, they
  are plain text and no control. The panel is a header overlay (`headerOverlay`: it and the Menu
  never show together), not modal, and holds nothing focusable; Escape and a press outside close
  it, and focus ends on the button (after a press, only when nothing else took it). The status cell
  is never inside it. `TimelineMode` gives it the shown verdict ([timeline-ui.md](timeline-ui.md),
  "In a game"): a policy change resets the timeline and clears a held win or late; and the round
  panel as its `panel` (below).
- **`RoundPanel`** (`round-panel`, props `{ data: RoundPanelData }`): information only, with no
  button or link in it. `roundPanel(state, doc, legal)` gives `title` (`roundName`), `items` (the
  current round's policies as `${label}: ${rulesText(entry, policy)}` read from the document, so
  as set, with " (off)" when the policy is off; "No policies yet" in round 0; none when finished)
  and `earlier` (newest first: "Round 1: goal reached Jun 2060, 1 yr 4 mo earlier", with no
  "earlier" part when the win beat no month; "Baseline: Oct 2061", or "Baseline: after Oct 2066"
  when current law did not reach the goal; a win after the one that finished the game, the first
  of round 4, reads "Every policy: goal reached …", read from the order of `wins`, so a saved
  state needs nothing new).
- **`RewardDialog`** (`reward-dialog` with `data-phase`: `box`, `deal`, `turn`, `accept`, `land`
  or `settled`; `reward-cards`, `reward-accept`): the gift as a native modal `<dialog>` (the page
  is inert behind it) with a transparent surface over a `GiftReveal`; props `reveal`, `wide`,
  `bottomInset`, `spot`, `landed`, `onsettle` and `onclose`. It runs the beats of "Taking a win" (`choreo.ts`
  makes each step an animation whose end is a promise; `motion.ts` holds the timings). From md the
  cards and Accept are centred in the room above the page's dock (`bottomInset`), and in the
  viewport's centre when there is too little room; the dialog scrolls when its content is taller
  than the viewport. Accept is focused and the only control; Escape acts as Accept. When the
  reveal is `settled` it closes and calls `onclose`.
- **`RewardCard`** (`reward-card` with `data-kind`, `data-face`; `reward-face`, `reward-back`,
  `reward-shine`, `reward-figure`): one card per new policy, in [ui-parts.md](ui-parts.md), "Reward
  card". The figure and line come from `rewardCards` and the catalogue, never from the component.
- **`GamePanel`** (`game-panel`, `game-stage`, `game-sync`, `save-row`, `game-error`): rendered in
  place inside the header Menu's panel (`SiteHeader`, after mount, never for the open game; its root
  carries `data-header-keep-open`, so a press on its buttons leaves the Menu open). The current
  game's name and stage (`entryStage(phase, round, finished)`: "Painting" in the opening, else
  `roundName(round, finished)`, so a finished game reads "Every policy" there and in its row),
  the sync line and the saved games (switch, rename in place,
  delete after one question, "New game"). A change that loads another game calls `reloadGame()`
  (`ui/reload.ts`), a full page load of `/`. At `MAX_SAVES` "New game" is `aria-disabled`; a
  refused change shows `FULL_TEXT` or `STORAGE_TEXT`.

The words are in `ui/words.ts` and `ui/round-words.ts`.

## The store

`GameStore` (`store.svelte.ts`) holds every saved game in memory and writes through to storage.

Reactive getters: `state`, `limits` (`OPEN_LIMITS` for the open game, else `limitsOf(state)`),
`saves` (`SaveEntry[]`, latest first, ties by id), `currentId`. Plain: `open`, `sync`.

| Method             | Does                                                                         |
| ------------------ | ---------------------------------------------------------------------------- |
| `won()`            | Sets `firstWinAt` once                                                       |
| `startRuns()`      | Sets `phase` `'runs'`; refused (`storage`) while `firstWinAt` is null        |
| `takeWin(w)`       | `takeWin` of `rounds.ts` at the store's clock, written                       |
| `touched()`        | The page's autosave wrote a record key: the save's records and time update   |
| `newGame()`        | A new game becomes current                                                   |
| `switchTo(id)`     | Another game becomes current                                                 |
| `rename(id, name)` | Trims, keeps 60 code points, ignores an empty name; a duplicate is allowed   |
| `remove(id)`       | Removes a game; removing the current one makes the latest other game current |
| `read(id)`         | A copy of the save; the current one with its record keys as they are         |
| `adopt(saves)`     | Takes saves from the account                                                 |
| `rekey(id, newId)` | Gives a save a new id                                                        |
| `beforeLeave(fn)`  | Registers `fn`; returns its remover                                          |

Every write is one sequence: it puts back the keys it wrote and keeps memory as it was when one
throws, and answers `{ ok: false, reason: 'storage' }`; `full` and `changed` are the other
refusals. Each accepted write calls `sync.changed(id)`, or `sync.removed(id)` for a removed game;
`newGame` calls `changed` for the game left and the game made, `switchTo` for the game left.
`rekey` and `adopt` call neither. In memory mode `won`, `startRuns`, `takeWin`, `touched` and
`rename` change memory and call the sync, writing nothing; `switchTo` of the current id answers `ok`;
the others answer `storage`. The open game's `takeWin` answers `ok` and changes nothing.

Every save the store reads, from storage or from the account, goes through `parseGameSave` (which
upgrades a version 2 state) and then `fitState` on its state.

`beforeLeave`: a page that autosaves a record key registers its autosave's `flush()` when it
mounts and removes it on unmount. `newGame`, `switchTo` of another game, `remove` of the current
game and `adopt` of saves holding the current id call every function in order, once their checks
pass and before they read or write a record key; one that throws is skipped. `adopt` of the
current id answers `changed` and writes nothing when a function moved the game's played time.
After one of these changes answers `ok`, `touched()` does nothing: the caller loads a page in full
next. Two tabs share one storage, each keeps its own memory, and the last write wins.

## Saved games and storage

`GameSave` (`save-shape.ts`) is the envelope, still version 2 (only the state inside moved to
version 3): `id`, `name`, `nameIsDefault`, `state`, `plan` and `policy` (the text of the two record
keys, or null) and `savedAt`. `parseGameSave` returns a new save of the known fields, or null;
`parseGameState` takes a version 3 state strictly (each field's type, `round` a whole number,
`target` null or a whole number, `editable` non-empty strings, each `Win` valid, and the phase
agreeing: an opening has round 0, no target, no wins, nothing editable and is not finished; the
runs have a `firstWinAt`) and a version 2 state through `upgradeV2`. `MAX_SAVES` is 12 and
`SAVE_NAME_MAX` is 60 code points. `defaultSaveName(from, taken)` (`words.ts`) names a game: "Game,
22 Nov", or "{name} (this device)" for a conflict; the first candidate not in `taken`, with " (2)",
" (3)" and so on, cut to 60 code points. `saves.ts`, `save-shape.ts`, `state.ts` and `upgrade.ts`
import values only by relative path, because `e2e/helpers/game.ts` loads them under Playwright.

| Key                                     | Holds                                                               |
| --------------------------------------- | ------------------------------------------------------------------- |
| `sfhousing:saves:v1`                    | The index `{ v: 2, current, saves: SaveEntry[] }`, latest first     |
| `sfhousing:save:<id>`                   | One `GameSave` as JSON                                              |
| `sfhousing:save:corrupt:<ISO>`          | The raw text of a save or index that would not parse                |
| `sfhousing:sim:corrupt:<ISO>`           | The v1 policy text, copied aside when `sfhousing:sim:v2` was absent |
| `sfhousing:plan:v1`, `sfhousing:sim:v2` | The current game's records, as the pages write them                 |

A `SaveEntry` carries `phase`, `round` and `finished`. An index the points build wrote has `rung`
in its entries: it is read as the round and the index is rewritten with `round`. An entry with no
`finished` (written before it) reads false and is rewritten from its save on the next read, as any
entry that differs from its save. A version 2 save stays as
it was stored until the game's next write, which stores it as version 3. Loading removes
`sfhousing:run:collect` and `sfhousing:run:muted`, the old run's switches, which nothing reads.

The store reads storage once, at construction:

1. Storage null or a read throwing: memory mode, one new game; what construction set is put back.
2. No index: the first game, made from the two record keys, is saved, then the index.
3. An invalid index: it goes to a corrupt key and the store rebuilds from every `sfhousing:save:`
   key that parses and whose `id` matches its key; the rest go aside.
4. A valid index: each entry's save is read; an absent or unparsable save is left out and its text
   goes aside. When the current game is left out, a new game from the records is current.
5. Anything left out, added or corrected rewrites the index; a refused write puts everything back
   and leaves memory mode with the games read.

A record (`sfhousing:plan:v1`, `sfhousing:sim:v2`) belongs to the current game; a change that makes
another game current copies the old one out first, and writes the new game's records. Whenever a
change writes them and `sfhousing:sim:v1` holds a value, it removes it (copied aside first when
`sfhousing:sim:v2` was absent).

A five-level record (a save or index with `v` 1) is deleted at load, unread. Any other text that
is not a save moves aside. The server side is [game-save.md](game-save.md).

## The open game and memory mode

Memory mode is a store with no usable storage: it keeps its games and writes nothing.

`openGame()` is a store in memory mode with one game "Game": phase `'runs'`, `firstWinAt`
`1970-01-01T00:00:00.000Z`, the last round, finished, every key editable and `own` (a state that
passes its own parser), `limits` equal to `OPEN_LIMITS`, `open` true and a sync that does nothing
(`state` `'local'`, no account). It is the whole tool: `SimRoute` hands the page no game for it, so
there is no goal headline and nothing is locked. `open` is true only for this store and never
changes; pages read `open`. Its writes do nothing.

The server renders the open game: the layout provides `openGame()` when not in the browser, and
`/` renders an empty frame until it mounts. `/s/<id>` shows a published policy read-only: the page
in view mode with no game and no autosave. `useGame()` returns the provided store, or a new
`openGame()` outside a provider.

## The root layout and mounting

`src/routes/+layout.svelte` calls `provideGame(makeGame())` once, at init. On the server
`makeGame()` gives `openGame()`. In the browser it builds the real store before any page script
runs: `getStorage()`, then `e2eOpen(storage)` (then `openGame()`), else `createSaveSync`,
`new GameStore({ storage, sync })` and `sync.attach(store)`. The layout is not remounted by a
client navigation, so this runs once per document.

Until mounted, the server's store is the open game and the browser's may be at any phase, so the
first client render must match the server's. A component whose markup depends on the game (the
phase, the round, the saved games, a game-only control) keeps its own `mounted` flag, set in
`onMount`, and renders no game part until then. `+page.svelte` renders its empty frame until
mount; `SiteHeader` renders `GamePanel` only after mount. Scripts, effects and `onMount` may read
the store at any time.

## Publishing

Publish sends the plan in the opening and the runnable document after it: `SimPage`'s `publishDoc`
is the document with `run` (`runnable(doc, limits)`) as its policy, so a game publishes what runs
and never a locked policy. The header's Publish opens nothing while the document is empty. There
is no Remix.

## The e2e seams

On a `VITE_E2E=1` build (`src/lib/game/e2e.ts`):

- `sfhousing:e2e:game`: `e2eOpen(storage)` is true when the key is absent, storage is null, or
  reading throws: the layout provides the open game. Without `VITE_E2E=1` it is false.
- `sfhousing:e2e:goal`: `e2eGoalAmount(storage)` is that amount (a whole number of 1 or more), else
  null. The opening and the simulation each read it once, when they mount, for the goal's amount.
  The fixture city is too small for the real goal: the opening's specs use amount 1 (one stroke
  makes room for about 70 homes), the rounds use `FIXTURE_AMOUNT` (below), and a journey that goes
  from one to the other sets the key between them (`setGoalAmount`, before Start).
- `data-phase` on `reward-dialog` and on `tl-timeline`: the reveal's beat (the timeline's only
  while a reveal runs, and `settled` after it). `data-arrival` on `goal-headline`: the win beat
  is running. A spec waits on these, never on time. `takeGift` (below) waits on the dialog at
  `accept` and the timeline at `settled`.
- `window.__sfhFzp` (`src/lib/fzp/debug.ts`, fields in [timeline-ui.md](timeline-ui.md)): the
  playhead's `day`, `playing`, the `policy` on show and `heights`, the last height-limit city the
  worker posted (its `sourceIds` name the rules that set a limit).

A spec knows the page is the simulation tool when its dock (`tl-dock`) shows, and the round's
result by the pinned goal's `data-state` (`goal-headline`: `pending`, `win` or `late`).

`e2e/helpers/game.ts` (before the page loads): `seedGame(page, state?)` stores a game over
`NEW_GAME` and switches the real game on (a phase `'runs'` state gets a `firstWinAt`);
`seedV2Game(page, v2, policy?, plan?)` stores a raw version 2 save as the points build wrote it
(its index entry with `rung`), with `policy` and `plan` (document texts) as its autosave records
(`{ v: 1, savedAt, plan }`, under the record keys and in the save), for the upgrade journey;
`newVisitor(page)` switches it on with nothing stored; `seedGoalAmount(page, amount)`. Each page
takes one of `seedGame`, `seedV2Game` or `newVisitor`.

`e2e/helpers/sharing.ts`: `gotoEditor(page)` calls `newVisitor` the first time it is called for a
page and goes to `/`; a spec that seeds its own game and wants `/` calls `gotoHydrated(page, '/')`.

`e2e/helpers/play.ts` plays the game; every wait is a state in the page or in storage. The game
specs run with reduced motion (`test.use({ reducedMotion: 'reduce' })`), where the dialog opens at
Accept and settles at once; `e2e/gift-reveal.spec.ts` is the one spec in full motion, on both
projects (below).

| Helper                            | Does                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `seedRuns(page, state?, amount?)` | The goal's amount (default 1) and a seeded game (default: in the runs, round 1)                                                                                          |
| `setGoalAmount(page, amount)`     | Writes the goal's amount now; the part that mounts next reads it                                                                                                         |
| `savedGame(page)`                 | The current game as storage holds it                                                                                                                                     |
| `waitSaved(page, ok)`             | Polls `savedGame` every 50 ms until `ok` holds                                                                                                                           |
| `waitSim(page)`                   | Waits for the simulation tool: `tl-dock` visible                                                                                                                         |
| `frameMap(page)`                  | The simulation's map, once ready, on the fixture's frame (zoom 18.5, flat), idle                                                                                         |
| `waitResult(page, state)`         | Waits for `goal-headline`'s `data-state`                                                                                                                                 |
| `playToResult(page)`              | Plays at 3x until the state leaves pending, bounded by the test's timeout; the state                                                                                     |
| `takeGift(page, by)`              | Presses the gift (`'pointer'`, or `'keys'`: Shift+Tab to it, Enter), waits for the box at Accept, presses Accept and waits for the timeline to settle; the cards' titles |
| `toEnd(page)`                     | The ruler's End: the playhead at the window's last month                                                                                                                 |
| `tabTo`, `tabBackTo`, `tabCount`  | Tab (or Shift+Tab), at most 80 presses, until `target` has focus; `tabCount` says how many                                                                               |
| `openGamePanel(page)`             | Opens the header Menu, which holds the game panel                                                                                                                        |
| `policyRow`, `policyRowNamed`     | A policy's row parts by id (a catalogue transit rule's id is its key) or by label                                                                                        |

`ROUND_0_RUNS` is `{ phase: 'runs', round: 0 }`, the state of the first win.

`FIXTURE_AMOUNT` (451), `FIXTURE_ROUTE` (`'switch'`), `FIXTURE_TARGET` (null),
`FIXTURE_LAW_MONTH` (Jun 2038) and `FIXTURE_RAIL_MONTH` (Jul 2033) are the probe's: on fixture-0
at 451 homes current law reaches the goal in Jun 2038 and the rail rule alone in Jul 2033, 59
months earlier ("4 yr 11 mo early"), so switching the rail rule on in round 1 wins. The rail rule is
the only round 1 policy that wins alone at 450 to 452 homes (re-probed on the money-limited engine);
451 sits in the middle. Below 450 the SB 423 clock wins too, or no round 1 policy is earlier than
current law; at 453 to 460 the rail rule is later than current law. A test has 30 s. The
probe is a scratch script over `openEngine` (`scripts/lib/engine-runner.ts`) and `catalogueDoc`; run
it again and update the constants when the engine or the fixture changes the months.
`monthDay(y, m)` is the first day of a month as a `Day`.

`e2e/helpers/header-text.ts` has `widestGameHeader(page)`, which writes the pinned goal's widest
words (`WIDEST_PINNED`, measured in the line's font: the month phrase "before May 2066" and the
result "10 yr 11 mo early") into its two lines and into each part of its phone line, and
`goalLine(page, word)` with `expectGoalLineWhole`, which check every drawn part of the phone line
lies inside its clipped box (the bar's own overflow cannot show a clip inside the line). Their
helpers for the status: `refusePolicyRecord` (autosave off) and `staleEdit` ("Updating", after
`installPolicyHold`) in `play.ts`.

### The journeys

`e2e/game-journey.spec.ts`, at `FIXTURE_AMOUNT`. Each journey is two tests cut at round 1 (the
second seeds round 1 with current law's month to beat, the state the first ends in), since a
journey whole plays about 8 s of months on top of the page's work and nears a test's 30 s:

- **By pointer** (both projects): a new visitor paints to a room goal of 1, reads the opening's
  camera, sets the amount and presses Start, and puts that camera back; the simulation keeps the
  opening's pitch with buildings drawn; Play at 3x to current law's
  win, the gift, three reward cards, three New rows off. Then round 1: Play, the rail rule
  switched on (playback stops, the playhead goes to the later of today and its first month,
  pending), played to the win "4 yr 11 mo early", the gift, round 2's reward cards; the rail row
  reads Edit and band 2 set to 1,200 m holds; the account holds the one game, in round 2.
- **By keyboard only** (desktop): the same loop with Tab, Shift+Tab, Enter, Space and the
  ruler's End: Enter stamps on the map and presses Start, End wins current law, the gift by keys
  (focus then on the last New row, here Housing bond's); the New pane by Enter (focus stays on New) and closed; the rail rule
  switched on by Space; 3x by Enter, Space plays to the win; Edit by Enter, 1,200 m typed into
  band 2.
- **Late**: round 1 with Jan 2035 to beat; played to it: `late`, "3 yr 5 mo late", no gift, the
  saved state unchanged.
- **The ending**: round 4 with Jan 2045 to beat; played to the win, the gift "Open the gift: every
  policy", the one "Every policy" card, the saved game finished; the zoning "+" offers "Transit
  rule".
- **The reveal in full motion** (`e2e/gift-reveal.spec.ts`, both projects): round 0 won at the ruler's
  End, the gift pressed once `data-arrival` is gone, the box at Accept, Accept, the timeline
  `settled`, the dialog gone, each kind "1 new" and focus on the last New (below md, on Zoning's
  toggle); and a press during the deal skips to Accept (the first card reads "7 stories") and a
  press during the landing settles with no row left withheld.
- **A saved version 2 game** (`seedV2Game`, its own transit rule at 3,219 m and 12 stories, a
  plan): it opens on the simulation in round 2 with its plan kept, the rule in the document as
  stored and on, the worker's height limits naming it with contours at its 12 stories, and its
  editor showing 3219.

`e2e/game-a11y.spec.ts` runs the accessibility checklist on each state ([accessibility.md](accessibility.md)).
`e2e/game-shell.spec.ts` checks the round's header at 320 and 375 px in pending, win and late,
with no status and beside "Autosave off", and pending beside "Updating" alone and with "Autosave
off" (stale numbers read pending): every part of the goal line inside the line's box and the
viewport, with the page's words and with the widest, the row fitting, the word ("before",
"early", "late") drawn, and the line not moving when "Updating" comes; the win on one line at
375 px with no status, and the widest win wrapped within the 48 px bar at 320 px beside "Autosave
off"; and the round panel inside the viewport under the header at 320 and 1280 px.

## The reach check

```
npx tsx scripts/reach-check.ts <datasetDir> [--amount <homes>] [--cars on|off] [--outlook <id>]
npx tsx scripts/reach-check.ts --version <datasetVersion> [--from <origin>] [--amount <homes>] [--cars on|off] [--outlook <id>]
```

`--cars off` runs the worlds without the car system (default `on`, [cars.md](cars.md)).
`--outlook <id>` runs them on that named outlook, and the first line then reads `Dataset <v>,
outlook <id>`; without it they run on the dataset's default outlook ([outlook.md](outlook.md)). Two
sources: a built dataset directory, or a published version fetched from an origin (`--from`,
default production). Amount 82,069 homes unless `--amount` gives another.

**The rule.** Every policy of the catalogue on at its fixed values (`catalogueDoc` with all twelve
keys, `src/lib/game/catalogue/rounds.ts`) must reach the goal inside the window. It is the only
gate: exit 0 when it does (`Report.all.reachedOn` is not null), 1 when it does not.

**The report.** Beside the rule the check asks the engine for current law, every policy alone
against current law, every policy over the rounds before its own (round 1 policies read as alone),
and rounds 1 to 4 all on: 30 views at most, one at a time, a repeated list of keys read once
(`measure`). Each reading (`readReading`) is the first month the goal's amount is met and the homes
by the window's last month. Lines on stdout, in this order:

```
Dataset <datasetVersion>
Goal: <amount> homes
Every policy: reached <Mon YYYY>            (or: not by <Mon YYYY>, the window's last month)
Current law: reached <Mon YYYY>
Alone, against current law:
  <label>: <Mon YYYY>, <n> months earlier, +<homes> homes by <Mon YYYY>
In its round, against the rounds before:
  <label>: ...                              (one line per policy, catalogue order)
Rounds, all on:
  <k>: <Mon YYYY>, <n> months earlier, <homes> homes by <Mon YYYY>   (against the row above)
To judge: nothing                           (or "To judge:" and the lines below)
Filled in <s> s (cars on|off)
```

A policy line reads `no change` for 0 months, `<n> months later` when later, and `n/a` for the
months with `not by <Mon YYYY>` for the month when it misses (or when what it is compared with
misses). "To judge" lists `Round k gains nothing` for a round that is not earlier than the row
above (current law for round 1) or misses, and `<label> alone: <n> fewer homes` or
`<label> in its round: <n> fewer homes` for a policy that builds fewer homes than what it is
compared with. The last line is the opening fill's wall-clock time (`Engine.fillMs`) and the car
switch. Nothing in the report gates; it is for the person reading it.

Exit 2 when the check could not run, with one stderr line, `reach-check: <reason>`, and nothing on
stdout (no source, both a directory and `--version`, an unknown flag, `--from` without
`--version`, an `--amount` that is not a whole number above 0, a `--cars` that is not `on` or
`off`, or the engine failing).

It is run before every dataset upload, on the directory that is then uploaded, after the record
check and the effect audit, and must exit 0 ([pipeline.md](pipeline.md)). Its test is `scripts/reach-check.spec.ts`, on a stub engine with
synthetic numbers and the fixture dataset at an amount of 1; no test holds a figure measured on the
production dataset.

Result on `2026-11-28-ecffeb9a` (goal 82,069 homes; cars on), both exit 0. Every policy reaches
the goal in January 2045 on `controller-low` (the default outlook) and in September 2051 on
`today-holds`; current law in August 2051 and March 2065. Each cell is the goal month, the months
earlier than what it is compared with (current law alone; the rounds before in its round) and the
homes by October 2066 against it:

| Policy                        | Alone, `controller-low`       | In its round, `controller-low` | Alone, `today-holds`         | In its round, `today-holds`  |
| ----------------------------- | ----------------------------- | ------------------------------ | ---------------------------- | ---------------------------- |
| Taller near BART and Caltrain | Feb 2051, 6 earlier, +3,681   | Feb 2051, 6 earlier, +3,681    | Jun 2062, 33 earlier, +1,487 | Jun 2062, 33 earlier, +1,487 |
| SB 423 clock                  | Apr 2051, 4 earlier, +837     | Apr 2051, 4 earlier, +837      | Dec 2064, 3 earlier, +295    | Dec 2064, 3 earlier, +295    |
| Housing bond                  | Apr 2051, 4 earlier, +211     | Apr 2051, 4 earlier, +211      | Sep 2063, 18 earlier, +1,023 | Sep 2063, 18 earlier, +1,023 |
| Taller near Muni Metro        | Oct 2050, 10 earlier, +10,587 | May 2049, 11 earlier, +8,641   | Mar 2061, 48 earlier, +2,640 | Jul 2058, 34 earlier, +1,957 |
| Benchmark permits             | Oct 2050, 10 earlier, +6,294  | Aug 2049, 8 earlier, +5,988    | Jun 2063, 21 earlier, +580   | Jan 2061, 4 earlier, +232    |
| General revenue               | Nov 2050, 9 earlier, +3,445   | Feb 2049, 14 earlier, +1,837   | Jan 2062, 38 earlier, +2,657 | Feb 2057, 51 earlier, +2,678 |
| Taller near bus               | Apr 2049, 28 earlier, +12,713 | Jun 2046, 14 earlier, +5,663   | Nov 2059, 64 earlier, +3,381 | Feb 2055, 13 earlier, +2,732 |
| Revolving fund                | Aug 2051, no change, −11      | Aug 2047, no change, −5        | Mar 2065, no change, +4      | Mar 2056, no change, +0      |
| Federal support               | Dec 2050, 8 earlier, +722     | May 2047, 3 earlier, +445      | Jun 2063, 21 earlier, +1,280 | May 2055, 10 earlier, +1,987 |
| No discretionary review       | Feb 2051, 6 earlier, +2,158   | Jan 2045, 19 earlier, +5,866   | Mar 2063, 24 earlier, +1,268 | Nov 2051, 30 earlier, +2,608 |
| Public bank                   | Aug 2051, no change, +2       | Aug 2046, no change, +0        | Mar 2065, no change, +0      | May 2054, no change, −718    |
| Second state housing bond     | Feb 2051, 6 earlier, +235     | Jun 2046, 2 earlier, +579      | Aug 2064, 7 earlier, +696    | Mar 2054, 2 earlier, +1,038  |

| Rounds, all on | `controller-low`                           | `today-holds`                              |
| -------------- | ------------------------------------------ | ------------------------------------------ |
| 1              | Apr 2050, 16 months earlier, 121,483 homes | May 2061, 46 months earlier, 87,780 homes  |
| 2              | Aug 2047, 32 months earlier, 138,396 homes | Mar 2056, 62 months earlier, 92,501 homes  |
| 3              | Aug 2046, 12 months earlier, 145,499 homes | May 2054, 22 months earlier, 96,785 homes  |
| 4              | Jan 2045, 19 months earlier, 151,944 homes | Sep 2051, 32 months earlier, 100,981 homes |

To judge: the revolving fund, 11 fewer homes alone and 5 in its round (`controller-low`); the public
bank in its round, 718 fewer (`today-holds`). Both are stated limits of the model
([policy-effects.md](policy-effects.md)). Goal months are sensitive to the line's order at the
grain of single projects; that page gives this dataset's two cases.

## Words

`src/lib/game/words.ts` holds the store's and the sync's words: `syncText`, `playedText(savedAt,
now)` ("Today", "Yesterday", "4 Mar", "4 Mar 2025"), `defaultSaveName`, `FULL_TEXT` and
`STORAGE_TEXT`. `ui/words.ts` and `ui/round-words.ts` hold the screens' words, and
`src/lib/timeline/copy.ts` the simulation page's (`NOT_IN_GAME`, under a policy that does not run
in the game). A page that shows a full list, a refused write or the sync's state imports these;
none writes its own wording.
