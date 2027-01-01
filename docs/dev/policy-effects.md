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
any lot of its size. The ruling of 2026-12-31 adds a fourth, the last open lot of a size. Each is
tier 4 and a group in the verdicts file. A flag is classed by the traced
mechanism that carries its drop. A flag whose drop has parts in more than one class is of each, and
is covered only when every class that carries a part of it has the owner's ruling; it is listed under
the class carrying most. A flag in no class is traced further and, where its cause is no artifact,
put to the owner by a question of its own.

| Class                                                    | Mechanism                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The yearly call ([finance-engine.md](finance-engine.md)) | A set with more money can open a July call with a smaller pot, more of the City's money having been committed to gaps; the call stops one site sooner and that site is bought a July later. A site is the same in two runs when it has the same number in the queue. The two runs' queues hold the same size at every number bought by the horizon in either |
| The order of the City's commitments                      | A row is committed when the pot holds its whole gap, in order of the day it was ready, and a row the pot cannot cover does not stop those behind it; added money that lets other rows commit sooner can leave a large row, or one ready later, waiting for a later July                                                                                      |
| The State caps                                           | A State housing programme added to a run shuts out fewer buildings, so a site can take a larger size; the larger site can be over a call's budget and wait a July, and the two runs' queues then hold other lots                                                                                                                                             |
| The last open lot of a size                              | A lot holds one site. When an earlier site of one run has taken the last lot of a size that the caps leave open, a later site that draws that size takes a smaller one, and the two runs' queues then hold other lots                                                                                                                                        |

On `2026-12-31-3901806e`:

| Class                               | Flags | With an entry | Worst                                                                                                          | Example                                                                                                                   |
| ----------------------------------- | ----- | ------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The yearly call                     | 358   | 355           | -1,115, `money:state-bond-next+regional-bond>federal-support:money-drop:net-2060`                              | `housing-bond:below-comparison:2066-11`, -313: site n139 (171 homes) bought July 2062 against July 2061                   |
| The order of the City's commitments | 129   | 126           | -723, `money:state-bond-next>housing-bond:money-drop:net-2060`                                                 | `public-bank:below-comparison:2040-12`, -68: site n38 (68 homes) committed May 2038 against July 2037                     |
| The State caps                      | 218   | 218           | -1,154, `money:housing-bond+general-revenue+federal-support+regional-bond>state-bond-next:money-drop:net-2060` | `money:>state-bond-next:money-drop:net-2045`, -458: site n1 takes lot 3780007A (195 homes), bought July 2028 against 2027 |
| The last open lot of a size         | 3     | 9             | -747, `money:general-revenue+regional-bond>federal-support:money-drop:net-2060`                                | both runs draw 174 homes at site n154; n149 has taken lot 0856003 in one of them, and n154 falls to 35                    |

The order's 126 hold Potrero's phase 4 at December 2030 under general revenue, the SB 423 clock and
round 1; under the last two, market projects that start construction sooner, and so demolish sooner,
are a smaller part (-14 and -19) that market gains outweigh. The audit reads 709 flags: 1 by a
verdict, 708 by a stated limit. 232 of the 708 are `affordable` keys, read under
the tiers' rule (closing-34): the yearly call 116, the order 39, the State caps 74, the last open
lot 3 (worst -1,106, -635, -1,146 and -742). In 18 of the State caps' flags the money added is federal support or the housing
bond, not a State programme: a site is reached in another July, when the caps shut out other lots.
A follow-up package takes up the first three classes (closing-30).

### The last open lot of a size

The owner's ruling of 2026-12-31 makes this the fourth stated limit, and its group holds nine flags.
All are at December 2060, on the keys `net`, `funded` and `affordable`:

| Edge                                                                               | Homes            | Class carrying most      | Part of this limit |
| ---------------------------------------------------------------------------------- | ---------------- | ------------------------ | ------------------ |
| `money:general-revenue+regional-bond>federal-support`                              | -747, -747, -742 | this limit               | -528, -528, -524   |
| `money:housing-bond+general-revenue+state-bond-next+regional-bond>federal-support` | -78, -78, -77    | the yearly call          | -124, -124, -123   |
| `money:general-revenue+regional-bond>public-bank`                                  | -151, -151, -150 | the order of commitments | -39, -39, -39      |

In each, the two runs' queues take other sizes from site n154 on. Both draw 174 homes there; one lot
of that size is left that the caps leave open, 0856003, and in one of the two runs site n149
has taken it, so the site falls to 35 homes. The lots of a size ran out. The yearly call's ruling asks
for the same size at every number, and the caps did not shut that lot out, so neither covers it.

### Found while tracing

Both hold on main's dataset (`2026-12-30-6c2c4397`) too. No ruling names the first.

**Added City money goes with fewer State awards.** Measured, over committed sites to the window's end:

|                                                | Current law | Housing bond alone |
| ---------------------------------------------- | ----------- | ------------------ |
| City money in committed sites                  | $4,957M     | $5,374M            |
| Homes committed                                | 16,893      | 16,399             |
| City money a home                              | $293k       | $328k              |
| State applications a site                      | 0.88        | 0.69               |
| Sites with a State award                       | 77          | 56                 |
| Months from ready to the bond and credit award | 13.3        | 11.1               |

General revenue from the first month takes applications a site from 0.88 to 0.51; on main's dataset
the two take them from 0.84 to 0.68 and 0.53. In 520 of the 709 flags (486 of main's 658) fewer sites
have a State award in the run with more money. Inferred, from the rule in `rounds.ts` and these
counts, with no run of the engine without the rule: money commits sites sooner, they win their bond
and credit award sooner, and at that award a row stops applying to State rounds, so the City's part of
each home grows. It is what is left of the artifact closing-17, A (below).

**`AFF:2016-094` can wait decades.** Measured: Mission Bay South Block 12 West, 318 homes, is ready
in June 2027 and needs $133M in the pot at once; the pot is short of it until the month it commits,
while smaller rows behind it are paid. Current law commits it in July 2034 here and in July 2057 on
main's dataset; the second State bond alone moves it from 2034 to 2057. It loses the most homes in 41
flags (18 on main). It is in the order's class, whose text speaks of a later July.

## Flags on the dataset

The verdicts name the simulation `b0e3673c901b423a`, of `2026-12-31-3901806e`; until 2026-12-31 it was
`2d3a618a1e74cc49`. What moved it: the building outlines moved to the City's footprints, so lots'
floor areas and heights changed, and with them which lots the City's calls can buy. In current law
and under the housing bond alone the first parting is lot 3514031 (floor area 8,025 m² before, when
its outline took in part of the tall building beside it, and 1,003 m² now): in July 2028 site n5
stands on it, 42 homes, where it stood on lot 6589002Z, 36 homes. From there the later calls differ,
and 40 of current law's 153 sites stand on another lot. It is not the only lot that matters: with it
kept from the calls, other changed lots part the runs later. The start model's refit moves few flags
(main's lots with the new start model give 655, 643 of them main's).

381 of the 709 keys were flags before. Of these 82 moved between the first three classes and 3 are in the fourth,
so the entries were written anew from a trace of every flag, not carried over by key. The flags are no
clear sign of a more uneven model: keeping one lot from the calls on main's dataset gave 610 to 761
flags in seven trials.

The 709 are 693 `money-drop` and 16 `below-comparison`, no `no-effect`, `kept-fall` or `off-differs`.
The 693 are the money-monotone report's drops on 95 edges of the 64 preset sets, at the readings
`net`, `funded` and `affordable` of December 2035, 2040, 2045, 2055 and 2060. The 16
`below-comparison` flags:

| Flag                                        | Homes | Held by                  |
| ------------------------------------------- | ----- | ------------------------ |
| `no-discretionary:below-comparison:2030-12` | -8    | a verdict                |
| `general-revenue:below-comparison:2030-12`  | -66   | the order of commitments |
| `sb423-clock:below-comparison:2030-12`      | -42   | the order of commitments |
| `round-1:below-comparison:2030-12`          | -27   | the order of commitments |
| `public-bank:below-comparison:2040-12`      | -68   | the order of commitments |
| `state-bond-next:below-comparison:2040-12`  | -244  | the order of commitments |
| `federal-support:below-comparison:2050-12`  | -59   | the order of commitments |
| `housing-bond:below-comparison:2050-12`     | -7    | the order of commitments |
| `public-bank:below-comparison:2050-12`      | -96   | the order of commitments |
| `state-bond-next:below-comparison:2050-12`  | -239  | the order of commitments |
| `federal-support:below-comparison:2060-12`  | -135  | the yearly call          |
| `housing-bond:below-comparison:2060-12`     | -434  | the yearly call          |
| `public-bank:below-comparison:2060-12`      | -140  | the yearly call          |
| `state-bond-next:below-comparison:2060-12`  | -166  | the order of commitments |
| `housing-bond:below-comparison:2066-11`     | -313  | the yearly call          |
| `state-bond-next:below-comparison:2066-11`  | -98   | the yearly call          |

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

On `2026-12-31-3901806e`:

- The plan's effect at December 2045 (current law less its pre-plan run): 1,660 homes, beside the
  Controller's two scenarios, 8,504 to 14,646 units by 2045.
- Each zoning subject's effect at November 2066 as a share of current law's 112,674 net homes: Taller
  near rail +4,533 (4.0%), Taller near Muni Metro +10,067 (8.9%), Taller near bus +11,729 (10.4%).
  Beside them, the outside bounds (landscape survey):
  - Auckland: broad upzoning about doubled construction, about 5% of stock (Greenaway-McGrevy);
  - Urban Institute panel: +0.8% supply over 3 to 9 years against 1 to 2.5% a year for by-right
    (Urban Institute panel against the AEI critique);
  - Houston: 34k townhouses 2007 to 2020, about 0.5% of single-family parcels redeveloped (lot-size
    reform);
  - SB 9: near-zero uptake against 700k "feasible" (Terner, "SB 9 Turns One").
- Each money subject's funded and net homes at November 2066: housing bond -344 funded, -313 net;
  general revenue +3,544, +3,451; regional bond +2,604, +2,511; federal support +45, +76; public bank
  +40, +40; second state housing bond -98, -98. The longest run: current law, 4.0 s.
