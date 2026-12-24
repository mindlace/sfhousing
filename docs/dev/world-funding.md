# World money

Public money in the month-step engine: `src/lib/sim/world/money/`, and the money frame it reads
(`src/lib/sim/world/policy/money.ts`, `round-days.ts`). It plugs into world-core's `MoneySystem` hook
([world-core.md](world-core.md), "The money hook") through `createMoneySystem()`. The model's rules,
what each step decides and its limits, are in [finance-engine.md](finance-engine.md); this page is
the code: the files, the columns, the functions the units share, the frame and the cost. Contracts:
E2, E6 and E7 of `docs/superpowers/specs/2026-11-29-contracts-design.html`.

## Files

| File                                    | What                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `money/system.ts`                       | `createMoneySystem()`: `create` is `initPools`, `moneyIn` is `arrive`, `onProjectEvent` is `moneyOnEvent`, and `month` runs E2's order, releases last                    |
| `money/pools.ts`                        | `MoneyPools`, `moneyOf`, `initPools`, `arrive`, `availableOf`, `cityPot`, `cityWeights`, `commitCity`, `payCity`, `releaseCity`, `bookPart`, `bookRound`, `moneyOnEvent` |
| `money/price.ts`                        | `offeredOf`, `closingOf`, `heldOf`, `priceRow` (and `priceBuilding`): a row priced over a set of programmes                                                              |
| `money/rounds.ts`                       | `holdRounds(ctx, closes)`: the State housing rounds, then the bond and credit rounds                                                                                     |
| `money/city.ts`                         | `lendPredevelopment`, `holdSiteCall`, `settleGaps`, `commitGaps`                                                                                                         |
| `money/own.ts`                          | `ownArrivals`, `startOwn`: sponsors' own projects                                                                                                                        |
| `rules/rounds.ts`                       | `wins(stream, pool, day, odds)`: one application's draw                                                                                                                  |
| `rules/city.ts`                         | `fundedPerYear`, `callHomes`: the site call's target                                                                                                                     |
| `rules/funding.ts`                      | `inflowArrivals`, `financeIndexOf`, `isOff`, `isOffered`, `splitPot`: the dated money rules the frame and the score share                                                |
| `policy/money.ts`                       | `createMoneyTrack`: each month's `FinanceFrame`; `recordedYearly`, `moneyOrder`                                                                                          |
| `policy/round-days.ts`                  | `roundDays`, `oddsOf`, `capOn`: a programme's rounds, odds and cap                                                                                                       |
| `money/test/`, `fixtures/money-mini.ts` | hand-built worlds and the mini money model (`miniFinance`, `miniAffordable`, `miniAffordableModel`, `miniRoundsModel`)                                                   |

The money system keeps no state of its own: everything is in the world's columns, so a cloned world
needs no more than a new system, and a restored world steps identically.

## The columns

`World.pools` under the money system is `MoneyPools` (`moneyOf(world)` throws before `initPools`):

- one row per **balance pool** of the frame, by id, in the frame's order: `received`, `committed`
  (held by commitments not yet spent), `spentGrant`, `outLoan`, `lostLoan`, `lostGuarantee`. A round
  pool has no row: its money is its bookings and its ledger events.
- `gapDollars`, `gapHomes`: the City's gap commitments of the run, less what settling released, and
  their rows' homes. `commitCity` adds its dollars plus the row's `paid`; `releaseCity` takes off
  dollars only. The site call reads neither: it divides by C1's `gapPerHome` at every call.
- **Bookings** (`mN`, `mRow`, `mProg`, `mPool`, `mInstr`, `mGrant`, `mLent`, `mReserve`,
  `mGuaranteed`): one per programme booked to a row with events still to come, in booking order,
  doubling as they grow.

The rows are made from the frame of month 1. A frame lists every pool of its document, one not yet
in force among them, so one document's rows are the same in every month, and a world runs only under
a document whose balance pools are its rows.

Row columns the money side writes (E1, [world-core.md](world-core.md)): `backing`, `fin`, `ready`,
`awarded`, `closing`, `applied`, `lost`, `held`, `paid`, `committedOn`, `funded`, `granted`, `lent`,
`guaranteed`, `programmes`. `World.steps` holds each affordable row's dated money steps for the card
([world-score.md](world-score.md)).

## The shared functions (E7)

- **Free dollars** of a balance pool: leverage times `received`, less `committed`, spent grants,
  loans out and losses. `availableOf` gives one pool's; `cityPot` the City tier's together, a pool
  below 0 counting as 0. The City tier is the pools of kind `goBond`, `cop`, `generalRevenue` and
  `dedicatedTax`; a bank pool is the City's money but joins no split.
- **`commitCity`** holds dollars of the City tier for a row: split across the tier's pools in
  proportion to their grant programmes' shares on offer, a short pool giving what it has and the rest
  split again (`splitPot`), and within a pool across its programmes by share. It adds to `committed`
  and the row's `held`, makes the bookings, writes a `commit` per booking. With 0 dollars it makes no
  split and never throws, and still counts the row in `gapDollars` and `gapHomes`.
- **`payCity`** pays a grant from the City tier spent that day (a `commit` and a `spend` per
  programme), adds it to the row's `paid` and `granted`, and leaves no booking. False, and nothing
  paid, when the pot is short.
- **`releaseCity`** returns held dollars to the pools, off the row's City bookings in proportion, with
  a `release` per booking lowered.
- **`bookPart`** books a balance pool's programme outside the City tier (a bank pool) and throws when
  its pool is short. **`bookRound`** books a round programme's award and moves no balance.
- **`moneyOnEvent`** spends a row's grants and lends its loans when it enters construction, sets its
  `held` to 0, and at completion repays its loans and releases its guarantees' reserves, then drops
  its bookings. An affordable row never exits, so nothing is released or lost there.
- **`priceRow`** prices a row with `fundBundle`, kind affordable, the month's terms, at the month's
  cost step. A row with an option is priced as that option (`sizedPrototype`); one with none (a
  recorded project, a phase) is priced as the prototype `prototypeFor` picks from its homes and
  stories, at the same cost step: the binning, tier 4 ([finance-engine.md](finance-engine.md)). A
  part is the bundle's dollars per home times the row's homes, rounded as `projectDollars` rounds.
  `covered` is `fundBundle`'s `certain`.
- `offeredOf(frame, pool)` lists a pool's programmes on offer that reach affordable homes (a market
  programme is on offer to no row); `closingOf(frame)` lists `offeredOf` for each pool of the frame's
  `closing`, in any month; `heldOf` the frame programmes a row holds.

`priceBuilding(ctx, lot, building, set)` prices a lot's option before it is a row, as `priceRow`
prices a row started with it; both run the same code, so the site call's ask of a building is the
ask the row would make.

## Loading: `initPools`

Called at the end of `createWorld`, on the dataset date:

1. Makes the balance pools' rows.
2. Holds each recorded row's `cityCommitted` (its loaded `held`) across the City tier as
   `commitCity` splits, over the City grant programmes in force on the dataset date whether or not a
   policy switched their pool off, without the throw: a pool may start below 0 free and commits
   nothing more until its arrivals bring it above. It throws on a loaded `held` or `paid` that is not
   whole dollars, and, naming the row, when no City programme is in force on that date.
3. Adds each recorded row's `paid` to its `granted`, with no booking and no ledger event: that money
   left the City before the dataset date.
4. Books to each recorded row not yet in construction the programmes of each pool in its `awarded`,
   at the part `priceRow` gives over the closing programmes, those it holds and those awarded. A pool
   that is a balance pool or that the frame lacks throws, naming the row and the pool.
5. Writes its ledger events dated the dataset date, in row order, within a row in programme order. It
   sends no world event.

A recorded row in construction gets no booking; its `programmes` lists its awarded and City
programmes in force on the dataset date, its `held` is 0, and its money is in no ledger event.

## The ledger protocol

`StepSink.ledger?(e)` receives `{ day, pool, programme, kind, dollars }`, kind `in`, `commit`,
`release`, `spend`, `repay` or `loss`; `in` has `programme` null. Every other event names its
programme, and the score classes it by the programme's instrument ([finance-score.md](finance-score.md)).

| When                                 | Events                                                     |
| ------------------------------------ | ---------------------------------------------------------- |
| `initPools`, the dataset date        | `commit` of each recorded commitment and recorded award    |
| `arrive` (system 2)                  | `in` for each arrival to a balance pool, 0 dollars skipped |
| a site bought, a predevelopment loan | `commit` and `spend` the same day (`payCity`)              |
| a round won (`bookRound`)            | `commit` against the round pool, on the round's day        |
| a City commitment                    | `commit` per booking                                       |
| a gap settled lower at the award     | `release` per City booking lowered                         |
| construction                         | `spend` of grants and loan principal                       |
| completion                           | `repay` of loans, `release` of guarantee reserves          |

Days do not ascend within a month (system order); the series are end-of-month sums.

## The money frame (E6)

`createMoneyTrack(doc, input)` builds month m's `FinanceFrame` from the money in force on its first
day (`buildFinance` once per distinct set of levers). A frame holds the pools and programmes (the same
ids in the same order in every frame of a timeline), `offered`, `terms`, `round` (1 for a round pool),
`arrivals` to balance pools, `rounds` (the rounds held this month, by day then pool), `scale`,
`programmePool` and `closing`.

- **Round pools and balance pools.** A baseline pool the rounds model names is a round pool, and so
  is an added pool of kind `state` or `federal`. Every other pool is a balance pool.
- **Programmes.** A pool riding behind another shares its programme; an added State pool is a further
  source of `addedState`'s programme or, for a renewal (`u-renew-<pool>-<n>`), of the pool it renews.
  `programmePool` holds each pool's programme pool; -1 for a balance pool and an added federal pool.
- **Recorded yearly inflow** (`recordedYearly`): the mean yearly dollars of a baseline round pool's
  inflows above 0, before any scale, a yearly inflow counting once with its yearly amount. A pool with
  none has 0, and added money then moves its programme's odds by nothing.
- **The twelve-month money rule.** A pool's money at a round is its inflows in the frame dated in the
  twelve months ending on the round's day, a baseline pool's and an added pool's alike. In the twelve
  months from the dataset date a baseline round pool whose first inflow falls in them has money from
  the dataset date; one whose first inflow is later has none before it. A pool **pays** a round when,
  in the round's month, it has a programme on offer, is not switched off or scaled to 0, and its money
  at the round is above 0. So a source that ends holds its last round within twelve months of its last
  arrival above 0, and a renewal dated a year after the last arrival takes the rounds on with no gap
  and no overlap. An inference from the data's own dates, tier 2.
- **Which rounds are held.** A round is held for a baseline pool that rides on no other while it or a
  pool behind it pays, or an added State pool of its programme funds it. `pays` is the pool itself,
  else the first pool riding behind it that pays, else the first added State pool that funds it.
  Riders are listed only while they pay. A round's lead is its programme's.
- **`closing`** is filled every month: for each programme whose rounds close, the pool a round of this
  month would name as its `pays`, read on the day of its first round held this month, or on the
  month's first day when the month has no round day of it. A programme whose round days this month
  hold no round is left out, so a commitment made at the end of such a month does not count on a
  programme whose rounds have just stopped.
- **Odds** (tier 2, an inference, as M4's): a round's odds are the programme's `oddsOf` (awarded over
  decided times the setting's multiple), times the programme's money at the round, never above 1. The
  programme's money is the scale the policy puts that month on the pool that pays (0 when none pays),
  plus, for each added State pool that funds the round, its money at the round over the round pool's
  recorded yearly inflow. A source the size of the recorded yearly inflow doubles the odds while a
  baseline pool pays, and carries them alone once none does. A rider's odds follow the same rule on
  its own programme. An added federal pool multiplies each bond and credit round's odds by 1 plus its
  money at the round over the bond pool's recorded yearly inflow, several such pools together, and
  pays no project.
- **Caps** (`capOn`): the latest cap entry from on or before the round's day; null for none.
- A step reads rounds, leads and paying pools from the month's frame alone, never the rounds model.
- The frame id covers what is offered, the terms, the pool and programme definitions and each round
  pool's odds multiple. Arrivals, round days, an added pool's money at a round and a balance pool's
  scale are outside it.
- An input whose `finance` has no `rounds` builds no frame with finance: the run has no public money.

**Keeping a world across a policy change.** A frame's id does not tell two documents' balance pools
apart, so `firstDifference` (`policy/compare.ts`) answers 1 when the two timelines' frames of month 1
list different balance pools, by id and in order ([policy-timeline.md](policy-timeline.md), The
comparison). A host then makes the world again: a kept world would drop the new pool's arrivals
unseen. Adding or removing a policy that adds or removes a pool costs one whole-window run; a change
to a policy already in the document keeps its months.

## Cost

`src/lib/sim/world/money/funded-month.perf.spec.ts`, perf project, under the measurement lock:

```
npx chreode run -- npx vitest --run --project perf src/lib/sim/world/money/funded-month.perf.spec.ts
```

One heavy funded world-month on the 150k-lot bench city holding 400 recorded affordable rows, seeds 1
to 8: the month of the first bond and credit round, in which every recorded row applies to a round,
the City's site call is held at its cap of 255 sites, a sponsor's own project arrives and the City
commits a gap. Two bars: the heaviest month, no world's step over 50 ms; and the quiet months 10 to 20 after it (no site call, no affordable start, rows still seeking money), mean at most 250 µs per world-month. Untimed `guard:` cases prove the month holds
what it claims on every seed; the timed cases run only on a quiet machine (`npm run test:perf`). p50,
p90, max and each money hook's share are printed, unasserted.

Measured 2026-12-04 on this tree (quiet reruns, load 1.7 to 1.8, two runs): the heaviest month passes, max 46.1 and 46.5 ms against 50 (52.3 ms at load about 7). The quiet months do not: mean 670.6 and 669.5 µs (p50 731 to 735, max 947) against 250. The quiet-months bar is waived (ruling checks-3; Speed waiver in [ensemble-runner.md](ensemble-runner.md)); the earlier profile put about 70% in `commitGaps`, the latest did not confirm that share. `main`'s funded month is another test (`funding/funded-month.perf.spec.ts`: bench city, baseline money, no recorded rows): mean 227.1 µs against 250.

## Tests

- `money/*.spec.ts`: `pools.spec.ts` (splits, bookings, `initPools`, identities), `price.spec.ts`,
  `rounds.spec.ts`, `city.spec.ts`, `city.run.spec.ts`, `city.big.spec.ts`, `own.spec.ts`,
  `system.spec.ts`, `system.order.spec.ts` (E2's order), `system.run.spec.ts`, `stubs.spec.ts`,
  `older-calibration.spec.ts` (a calibration with no rounds runs with no public money),
  `funded-month.spec.ts`.
- `policy/money.spec.ts`, `money.rounds.spec.ts`, `round-days.spec.ts`, `compare.spec.ts`.
- `world.money.spec.ts`, `world.wait.spec.ts`, `host.rounds.spec.ts`.
- Perf: `funded-month.perf.spec.ts` (above).
