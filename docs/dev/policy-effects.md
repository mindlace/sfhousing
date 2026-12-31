# Policy effects

Which policy effects the model gives that need a reason, and the verdicts that say they are real.
Spec: `docs/superpowers/specs/2026-11-27-effect-audit-design.html` (A1). Code:
`scripts/effect-audit.ts`, `scripts/lib/effect-audit.ts`, the verdicts in
`scripts/effect-audit-verdicts.ts`.

## Running the audit

```bash
npx tsx scripts/effect-audit.ts pipeline/out/<v> [--json]
npx tsx scripts/effect-audit.ts --version <v> [--from <origin>] [--json]   # a published dataset
```

It steps, in the world engine on the dataset's default outlook: current law (the empty document,
the comparison), each catalogue policy alone, each round over the rounds before it (`round-1` to
`round-4`), `every-policy`, and each round's document with every policy off, each through the limits
the page runs it with. It reads the money-monotone report's drops and the start model's
`keptFalls`. Exit 0 when every flag has a verdict for the dataset's simulation, 1 when one has none,
2 when it cannot run. It prints each verdict that matches no flag, so it can be removed.

**Before an upload** `npm run pipeline -- checks <v>` runs the record check, this audit and the
reach check together; each has to exit 0 (see [pipeline.md](pipeline.md)).

## Flags

At December of 2030, 2035, 2040, 2050 and 2060 and the window's last month, with a tolerance of 5
homes:

| Kind               | When                                                                        | Horizon                      |
| ------------------ | --------------------------------------------------------------------------- | ---------------------------- |
| `no-effect`        | a subject's net effect at the window's end is within 5 homes of 0           | the window's last month      |
| `below-comparison` | a subject is more than 5 homes below current law                            | each horizon                 |
| `money-drop`       | each drop the monotone report finds (subject `money:<presets>><added>`)     | its reading and year         |
| `kept-fall`        | each entry of the start model's `keptFalls` (subject `start-model`)         | the feature and bin          |
| `off-differs`      | a round's all-off document whose series differ from current law's any month | the first month that differs |

A flag's key is `subject:kind:horizon`, spaces as hyphens, compared whole. Each flag prints its
homes and whether it has a verdict; a `no-effect` or `below-comparison` flag adds its homes by lot
class and building type and the ten projects that lose most against current law.

A **verdict** (`Verdict`: key, mechanism, evidence, tier, ruled, simulation) says a flagged effect is
real: the mechanism exists outside the model, on evidence of tier 3 or better. The engine doing what
its code says is not evidence. A flag with no such evidence is an **artifact**: a defect, fixed in
the unit that owns its mechanism, never given a verdict. `off-differs` is always a defect;
`verdictList` refuses a verdict for it, a tier above 3, and an empty mechanism or evidence.

A **stated limit** is the third outcome, and only the owner makes one: a limit of the model, recorded
with its figures, taking no fix and no evidence verdict. A flag of any other kind is an artifact.
The verdicts file holds a stated limit as a group, as it holds a verdict's: the mechanism sentence,
the owner's ruling as its citation, tier 4, the day, the simulation and the exact keys. The file
(`scripts/effect-audit-verdicts.ts`) holds no entry for a simulation until a flag is traced on it.

An entry names the **simulation's key**, 16 hex, which the build prints and the manifest has under
`groups`, and not the dataset version: a change of the map moves the version and leaves the key, so
the verdicts still answer. A fixture and a version made before the groups name no key: the audit
matches no verdict for them, and says so.

### When the simulation's key moves

It moves with any edit to a file the key covers, a comment too, with a new source of the simulation
and with `SIMULATION_REVISION` ([pipeline.md](pipeline.md), "What a change rebuilds"). The audit then
answers no flag, and `checks` exits 1. Look at the flags again:

1. Build, and set `SIMULATION` in `scripts/effect-audit-verdicts.ts` to the key `build` prints
   (`simulation <key>`).
2. Run `npx tsx scripts/effect-audit.ts pipeline/out/<v>`. It names each flag with no verdict and
   each verdict that matches no flag.
3. When neither is there, the flags are the same by key. Hold their homes to the figures below: a
   verdict is for the effect it describes, and a flag's key does not say its size. Trace a new flag, as
   above; remove a verdict that matches none.
4. Write the new key where this page names it ("Flags on the dataset"), with what moved, and commit.
   The verdicts are in no group's key, so nothing is built again. Then run
   `npm run pipeline -- checks <v>`.

An edit to the engine outside the key leaves the key as it is, and the verdicts go on answering by
the flags' keys. The checks run again all the same, since their recorded pass covers the engine.

## Stated limits

The owner's ruling closing-30 (2026-12-04) makes three classes stated limits, rules of the model at
the grain of whole projects and yearly money; ruling closing-33 covers a site of the yearly call on
any lot of its size. Each is tier 4 and a group in the verdicts file. A flag is classed by the traced
mechanism that carries its drop. A flag whose drop has parts in more than one class is of each, and
is covered only when every class that carries a part of it has the owner's ruling; it is listed under
the class carrying most. A flag in no class is traced further and, where its cause is no artifact,
put to the owner by a question of its own.

| Class                                                    | Mechanism                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The yearly call ([finance-engine.md](finance-engine.md)) | A set with more money can open a July call with a smaller pot, more of the City's money having been committed to gaps; the call stops one site sooner and that site is bought a July later. A site is the same in two runs when it has the same number in the queue. The two runs' queues hold the same size at every number bought by the horizon in either |
| The order of the City's commitments                      | A row is committed when the pot holds its whole gap, in order of the day it was ready, and a row the pot cannot cover does not stop those behind it; added money that lets other rows commit sooner can leave a large row, or one ready later, waiting for a later July                                                                                      |
| The State caps                                           | A State housing programme added to a run shuts out fewer buildings, so a site can take a larger size; the larger site can be over a call's budget and wait a July, and the two runs' queues then hold other lots                                                                                                                                             |

On `2026-12-04-fd00b53d`:

| Class                               | Flags | Worst                                                                                                                         | Example                                                                                                                  |
| ----------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| The yearly call                     | 301   | -777, `money:public-bank+regional-bond>federal-support:money-drop:funded-2060`                                                | `money:>public-bank:money-drop:net-2045`, -173: site n61 (173 homes) bought July 2042 against July 2041                  |
| The order of the City's commitments | 99    | -421, `money:general-revenue+public-bank>federal-support:money-drop:funded-2035`                                              | `federal-support:below-comparison:2035-12`, -37: site n12 committed July 2032 against October 2031                       |
| The State caps                      | 257   | -1,033, `money:housing-bond+general-revenue+public-bank+state-bond-next+regional-bond>federal-support:money-drop:funded-2060` | `money:>state-bond-next:money-drop:net-2045`, -93: site n1 takes lot 3780007A (195 homes), bought July 2028 against 2027 |

The order's 99 hold Potrero's phase 4 at December 2030 under general revenue, the
SB 423 clock and round 1. The audit reads 658 flags: 1 by a verdict, 657 by a stated
limit, none held. 217 of them are `affordable` keys, read under the tiers' rule
(closing-34): the yearly call 100, the order 31, the State caps 86 (worst -771, -418 and -1,026).
A follow-up package takes up the three classes (closing-30).

## Flags on the dataset

The verdicts name the simulation `2d3a618a1e74cc49` (until 2026-12-30 `6278a3a50a8b0d3f`: `pipeline/lib/lock.ts` began to check each input file once; until 2026-12-26 `599efb6371f0aeee`: the key's form changed; every file stayed byte for byte both times). The model has not moved since `2026-12-25-cccd0420`, whose scenario files are the ones of `2026-12-22-8eef2d67` and which gives the same 658 flags. On `2026-12-20-ebbec61e`, whose model did not move from `2026-12-04-fd00b53d` (decoded dumps equal; it adds the building mesh tiles), the audit gives the same 658 flags. On `2026-12-04-fd00b53d`: 658 flags, 651 `money-drop` and 7
`below-comparison`, no `no-effect`, `kept-fall` or `off-differs`. The 651 are the money-monotone
report's drops on 92 edges of the 64 preset sets (`Not monotone: 651 drops on 92 edges`), at the
readings `net`, `funded` and `affordable` of December 2035, 2040, 2045, 2055 and 2060. The 7
`below-comparison` flags:

| Flag                                        | Homes | Held by                  |
| ------------------------------------------- | ----- | ------------------------ |
| `no-discretionary:below-comparison:2030-12` | -8    | a verdict                |
| `general-revenue:below-comparison:2030-12`  | -66   | the order of commitments |
| `sb423-clock:below-comparison:2030-12`      | -42   | the order of commitments |
| `round-1:below-comparison:2030-12`          | -27   | the order of commitments |
| `federal-support:below-comparison:2035-12`  | -37   | the order of commitments |
| `federal-support:below-comparison:2060-12`  | -172  | the order of commitments |
| `federal-support:below-comparison:2066-11`  | -86   | the yearly call          |

**The verdict** (tier 2, ruled 2026-12-03). No discretionary review is 8 homes below current law at
December 2030: six rows start construction before December 2030 instead of after it, demolishing 8
existing homes, and no completion moves across the month. A shorter permitting path brings
construction, and the demolition of the lot's homes, forward; the replacements complete after
December 2030. Evidence: SF Planning's 2025 Housing Inventory counts units demolished in the year
they are demolished, apart from units completed (p. 16, and Table 2, p. 17).

## Artifacts and their fixes

Each is a rule of the model's own, found by the checks and by tracing the held flags, and fixed
where the mechanism lives. None takes a verdict.

| Artifact                                                                 | Mechanism                                                                                                                                                                                                                                                                     | Fix                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A City commitment ended a row's State applications (closing-17, A)       | A committed row applied to no more State housing rounds, so added City money lowered the State awards of the run. MOHCD's reports print a City gap loan beside a State application still pending (`mohcd-reports.json`); nothing on record shows the City's money ending them | A City-backed row applies to State housing rounds from the day it is ready until its bond and credit award, committed or not; to a bond and credit round only once committed. An award won after the commitment lowers the City's part |
| The site draw's order depended on every earlier purchase (closing-17, B) | The k-th lot of a year was drawn from one stream over the lots then admitted, so a change in one July's purchases redrew every later site, and hid each money policy's own effect behind the redraw                                                                           | Each lot has one draw of its own, fixed by the seed and the lot; a site takes the admitted lot of its size with the greatest key (the draw to the power of one over its `siteDraw` weight)                                             |
| A phase's demolition counted from its lots (closing-18)                  | Where a HOPE SF phase's lots hold more homes than the site's plan stages for it, or none, its start took the wrong homes off net homes before its replacement: Potrero Phase 3, Block J1 at Phase 4, Sunnydale's remaining phases                                             | A phase demolishes the homes its site's plan gives it (`demolishes`, tier 1) when it enters construction; where the plan gives no count, the existing homes on its lots ([affordable-records.md](affordable-records.md))               |
| City sites smaller than the record's (closing-16)                        | A call drew evenly among admitted lots, so its sites followed the lots, which are small, and not the sizes of the sites the City's calls selected                                                                                                                             | A call draws each site's size from `call.homes` and takes a lot of that size, the `call.homes` value nearest its building's homes; the site builds the lot's own affordable building                                                   |
| A site bought at a size no State programme can fund (closing-19)         | A building's ask grows with its homes: a row over every State housing cap applies to none, and when the City's ceiling also leaves it short, it waits without end                                                                                                             | A call buys no building whose ask is over the cap of every State housing programme on offer in its month (`priceBuilding`)                                                                                                             |

## Report lines

On `2026-12-04-fd00b53d`:

- The plan's effect at December 2045 (current law less its pre-plan run): 1,217 homes, beside the
  Controller's two scenarios, 8,504 to 14,646 units by 2045.
- Each zoning subject's effect at November 2066 as a share of current law's 112,289 net homes: Taller
  near rail +4,981 (4.4%), Taller near Muni Metro +10,731 (9.6%), Taller near bus +12,099 (10.8%).
  Beside them, the outside bounds (landscape survey):
  - Auckland: broad upzoning about doubled construction, about 5% of stock (Greenaway-McGrevy);
  - Urban Institute panel: +0.8% supply over 3 to 9 years against 1 to 2.5% a year for by-right
    (Urban Institute panel against the AEI critique);
  - Houston: 34k townhouses 2007 to 2020, about 0.5% of single-family parcels redeveloped (lot-size
    reform);
  - SB 9: near-zero uptake against 700k "feasible" (Terner, "SB 9 Turns One").
- Each money subject's funded and net homes at November 2066: housing bond +410 funded, +317 net;
  general revenue +3,292, +3,199; regional bond +2,333, +2,240; federal support -86, -86; public bank
  +85, +85; second state housing bond +87, +87. The longest run: current law, 3.6 s.
