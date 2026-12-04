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
`keptFalls`. Exit 0 when every flag has a verdict for the dataset, 1 when one has none, 2 when it
cannot run. It prints each verdict that matches no flag, so it can be removed.

**Upload order**: record check, effect audit, reach check, each exit 0, in that order, before any
dataset upload (see [pipeline.md](pipeline.md)).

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

A **verdict** (`Verdict`: key, mechanism, evidence, tier, ruled, dataset) says a flagged effect is
real: the mechanism exists outside the model, on evidence of tier 3 or better. The engine doing what
its code says is not evidence. A flag with no such evidence is an **artifact**: a defect, fixed in
the unit that owns its mechanism, never given a verdict. `off-differs` is always a defect;
`verdictList` refuses a verdict for it, a tier above 3, and an empty mechanism or evidence.

A **stated limit** is the third outcome, and only the owner makes one: a limit of the model, recorded
with its figures, taking no fix and no evidence verdict. A flag of any other kind is an artifact.
The verdicts file holds a stated limit as a group, as it holds a verdict's: the mechanism sentence,
the owner's ruling as its citation, tier 4, the day, the dataset and the exact keys. The file
(`scripts/effect-audit-verdicts.ts`) holds no entry for a dataset until a flag is traced on it.

## Stated limits

The owner's ruling closing-30 (2026-12-04) extends the rule "accept lumpy-year and line-order
effects" to three classes; ruling closing-33 widens the yearly call to a site on any lot of its
size. Each is tier 4 and a group in the verdicts file. A flag is classed by the
rows that carry its drop, a City site by its number in the queue on whichever lot of its size; a flag
with parts in more than one class is covered when each part is in one, and listed under the class
carrying most. On `2026-12-04-fd00b53d` (flags, worst, an example):

| Class                                                    | Mechanism                                                                                                                                                                                    | Flags | Worst                                                                                                                         | Example                                                                                                                  |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| The yearly call ([finance-engine.md](finance-engine.md)) | Money moves the July pot, so a site (its number in the queue) is bought in another July and on any lot of its size; bought later, or on a lot whose project takes longer, it completes later | 306   | -777, `money:public-bank+regional-bond>federal-support:money-drop:funded-2060`                                                | `money:>public-bank:money-drop:net-2045`, -173: site n61 (173 homes) bought July 2042 against July 2041                  |
| The order of the City's commitments                      | Earliest ready first, passing over a row the pot cannot cover; a change that lets other rows commit first leaves a row waiting a July                                                        | 95    | -421, `money:general-revenue+public-bank>federal-support:money-drop:funded-2035`                                              | `federal-support:below-comparison:2035-12`, -37: site n12 committed July 2032 against October 2031                       |
| The State caps                                           | Money that brings a building's State ask under the cap lets a site take a larger lot, over that July's budget; the queues then hold other lots                                               | 261   | -1,033, `money:housing-bond+general-revenue+public-bank+state-bond-next+regional-bond>federal-support:money-drop:funded-2060` | `money:>state-bond-next:money-drop:net-2045`, -93: site n1 takes lot 3780007A (195 homes), bought July 2028 against 2027 |

The order's 95 hold Potrero's phase 4 at December 2030 under general revenue, the SB 423 clock and
round 1. On `2026-12-04-fd00b53d` the audit reads 663 flags: 1 by a verdict, 662 by a stated limit,
none held. A follow-up package takes up the three classes (closing-30).

## Flags on the draft build

On `2026-11-30-178b51f5`: 971 flags, 955 `money-drop` and 16 `below-comparison`, no `no-effect`,
`kept-fall` or `off-differs`; 0 with a verdict, 0 with a stated limit, 971 held
<!-- refresh: 178b51f5 -->. The 955 are the money-monotone report's drops on 116 edges of the 64

preset sets (`Not monotone: 955 drops on 116 edges`) <!-- refresh: 178b51f5 -->, at the readings
`net`, `funded` and `affordable` of December 2035, 2040, 2045, 2055 and 2060. The 16
`below-comparison` flags:

| Subject                                                                                | Horizons                  |
| -------------------------------------------------------------------------------------- | ------------------------- |
| the housing bond, general revenue, the regional bond, the second state bond, `round-1` | 2030-12                   |
| Taller near rail, metro and bus, No discretionary review                               | 2030-12                   |
| federal support                                                                        | 2040-12, 2060-12, 2066-10 |
| the public bank                                                                        | 2035-12, 2060-12, 2066-10 |
| the second state bond                                                                  | 2066-10                   |

All nine flags at December 2030 name `CASE:2010.0515PRX:phase:3` in their detail lines (the third
phase of Potrero) <!-- refresh: 178b51f5 -->. No flag has a verdict until the artifacts below are
fixed and the audit is run on the rebuilt dataset; a flag that remains is then traced to its
mechanism, and is a verdict, a stated limit the owner makes, or an artifact.

## Artifacts and their fixes

Each is a rule of the model's own, found by the checks and by tracing the held flags, and fixed
where the mechanism lives. None takes a verdict. <!-- verify after merge: closing-17, closing-18 -->

| Artifact                                                                 | Mechanism                                                                                                                                                                                                                                                                     | Fix                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A City commitment ended a row's State applications (closing-17, A)       | A committed row applied to no more State housing rounds, so added City money lowered the State awards of the run. MOHCD's reports print a City gap loan beside a State application still pending (`mohcd-reports.json`); nothing on record shows the City's money ending them | A City-backed row applies to State housing rounds from the day it is ready until its bond and credit award, committed or not; to a bond and credit round only once committed. An award won after the commitment lowers the City's part |
| The site draw's order depended on every earlier purchase (closing-17, B) | The k-th lot of a year was drawn from one stream over the lots then admitted, so a change in one July's purchases redrew every later site, and hid each money policy's own effect behind the redraw                                                                           | Each lot has one draw of its own, fixed by the seed and the lot; a call takes the admitted lot of the greatest key (the draw to the power of one over its `siteDraw` weight) that can hold the site's homes                            |
| A phase's demolition counted from its lots (closing-18)                  | Where a HOPE SF phase's lots hold more homes than the site's plan stages for it, or none, its start took the wrong homes off net homes before its replacement: Potrero Phase 3, Block J1 at Phase 4, Sunnydale's remaining phases                                             | A phase demolishes the homes its site's plan gives it (`demolishes`, tier 1) when it enters construction; where the plan gives no count, the existing homes on its lots ([affordable-records.md](affordable-records.md))               |
| City sites smaller than the record's (closing-16)                        | A call drew evenly among admitted lots, so its sites followed the lots, which are small, and not the sizes of the sites the City's calls selected                                                                                                                             | A call draws each site's homes from `call.homes` and builds the lot's largest option of at most those homes (`affordableUpTo`)                                                                                                         |
| A site bought at a size no State programme can fund (closing-19)         | A building's ask grows with its homes: a row over every State housing cap applies to none, and when the City's ceiling also leaves it short, it waits without end                                                                                                             | A call buys no building whose ask is over the cap of every State housing programme on offer in its month (`priceBuilding`)                                                                                                             |

The City's sites, the order of its lots and the phases' demolitions each move the flags above; the
audit is run again on the rebuilt dataset before any flag is traced
<!-- verify after merge: closing-16, closing-19 -->.

## Report lines

On `2026-11-30-178b51f5` <!-- refresh: 178b51f5 -->:

- The plan's effect at December 2045 (current law less its pre-plan run): 1,399 homes, beside the
  Controller's two scenarios, 8,504 to 14,646 units by 2045.
- Each zoning subject's effect at October 2066 as a share of current law's 113,198 net homes: Taller
  near rail +4,694 (4.1%), Taller near Muni Metro +9,961 (8.8%), Taller near bus +12,690 (11.2%).
  Beside them, the outside bounds (landscape survey):
  - Auckland: broad upzoning about doubled construction, about 5% of stock (Greenaway-McGrevy);
  - Urban Institute panel: +0.8% supply over 3 to 9 years against 1 to 2.5% a year for by-right
    (Urban Institute panel against the AEI critique);
  - Houston: 34k townhouses 2007 to 2020, about 0.5% of single-family parcels redeveloped (lot-size
    reform);
  - SB 9: near-zero uptake against 700k "feasible" (Terner, "SB 9 Turns One").
- Each money subject's funded and net homes at October 2066: housing bond +161 funded, +189 net;
  general revenue +6,253, +5,986; regional bond +4,087, +3,340; federal support +66, -176; public
  bank -412, -1,258; second state housing bond -72, -144. The longest run: round 3, 6.4 s.
