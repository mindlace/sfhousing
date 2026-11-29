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
with its figures, taking no fix and no evidence verdict. The owner's rule of 2026-11-28 (ruling
closing-40): a money drop whose traced mechanism is the yearly arrival of federal or state money (a
pool short after a large award, or money above what a pool may hold being lost) or the order of the
line is a stated effect. So are the limits the owner has named. A flag of any other kind is an
artifact. The verdicts file holds a stated limit as a group, as it holds a verdict's: the mechanism
sentence, the owner's ruling as its citation, tier 4, the day, the dataset and the exact keys.

## Verdicts and stated limits

On dataset `2026-11-28-ecffeb9a` (twelve offered policies, `controller-low`): 188 flags, 184
`money-drop`, 3 `below-comparison`, 1 `no-effect`, 0 `off-differs`, in seven groups traced to their
mechanism. One row a group; the exact keys are in the verdicts file. "Limit of the model" marks a
stated limit or effect.

| Group (flags)           | Outcome                                              | Subject                                                                                                                                                                     | Effect (homes)                                                                                                                                                                                                            | Mechanism                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Evidence (tier)                                                                                                                                                                                                                     |
| ----------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GA (1)                  | Verdict                                              | `no-discretionary:below-comparison:2030-12`                                                                                                                                 | −8 at December 2030 (815 lots retimed; type V −6, III −1, I −1)                                                                                                                                                           | A shorter permitting path brings construction, and the demolition of the homes on the lot, forward; on six lots (3615026, 0206002, 0321011, 5525033, 6200010, 6447020) the replacement completes after December 2030, so the net count dips first and rises later                                                                                                                                                                                                                                                                                                          | SF Planning's Housing Inventory counts units demolished in the year demolished, apart from completions, and net units as completions less demolitions (2025 Housing Inventory, Table 2, "Net Change in Number of Units", p. 17) (2) |
| GB (34)                 | Limit of the model: stated limit                     | the revolving fund added to each of the 32 sets of the other presets, net at 2060; `revolving-fund:below-comparison` at 2060-12 and 2066-10                                 | −7 at December 2060, −11 at October 2066, with 2,835 funded homes                                                                                                                                                         | The fund's loans go to market projects that start anyway, so it funds homes and adds none: its 710 funded market starts are each on a lot with an ordinary start under current law, and none is a new start. Four lots (1830013, 3118046, 6940023, 2882010; 2445029A at 2066) are funded days before a 27 November cost step and sized before it, their ordinary start after it                                                                                                                                                                                            | The owner's ruling closing-38 (4)                                                                                                                                                                                                   |
| GN (1)                  | Limit of the model: stated effect, the public bank's | `public-bank:no-effect:2066-10`                                                                                                                                             | +2 (funded +0; 6 lots later, 1 earlier)                                                                                                                                                                                   | The bank's loans sit on top of the City's gap and hardly lower its ask, so it changes almost no award; its money days move award days by days                                                                                                                                                                                                                                                                                                                                                                                                                              | The owner's ruling closing-40: recorded as the size of the bank's effect, deferred with the weak levers (4)                                                                                                                         |
| H1 (84)                 | Limit of the model: stated limit                     | the housing bond, general revenue, federal support or the second state bond added beside general revenue or the housing bond; net, funded and affordable at 2040            | −181 to −846 at December 2040 (worst `money:general-revenue>housing-bond:money-drop:net-2040`)                                                                                                                            | A single project as large as the federal pool can hold: lot 4175028, 1,014 homes, federal ask $449.3 million against arrivals of $308 to $323 million. It is awarded only when an arrival meets a full year's carried remainder; added money lets the City commit to it while the federal pool is short, so it is withheld and the smaller rows behind it spend each arrival. Its completion crosses December 2040 (2040-08-21 to 2041-02-21 in the worst case) and costs its 1,014 homes there, offset by +168 to +833 from rows pulled earlier. The model has no phasing | The owner's ruling closing-40; the record's largest single award, 2018 to 2025, is 421 homes, and sites that large are built in phases (4)                                                                                          |
| H3 (24)                 | Limit of the model: stated limit                     | the housing bond, the public bank or the second state bond beside sets holding general revenue and federal support; net, funded and affordable at 2055                      | −482 to −903 at December 2055 (worst `money:housing-bond+general-revenue+federal-support>public-bank:money-drop:funded-2055`)                                                                                             | As H1: lot 4175028 is withheld at each arrival from January 2035 to December 2048 under the base set (1 of 14 arrivals reaches its ask); with the bank its January 2049 award moves to January 2052 (federal $336.3 million against $449.3 million), and its withheld City money ends the City's commitments for the rest of each serving. 12 of the 24 run through the closing-39 channel (next row)                                                                                                                                                                      | The owner's ruling closing-40 (4)                                                                                                                                                                                                   |
| closing-39 (12 of H3's) | Limit of the model: stated limit                     | the public bank and the second state bond beside housing bond, general revenue and federal support (with or without the revolving fund); net, funded and affordable at 2055 | −903 (public bank) and −571 to −709 (second state bond) with it; 0 and +123 to +261 with the application waiting instead. Under `today-holds` the public bank in its round's −718 homes is wholly it (−1 waiting instead) | The City pays the state's part without waiting for a state arrival: one award in the 64 money subsets, lot 1118005, 108 homes, December 2026, before any state stream has had an arrival, in the 32 subsets without the second state bond (with it, that bond's pool pays the state award). Through the line's order it reshuffles the awards for 20 years, lot 4175028's of 2049 among them                                                                                                                                                                               | The owner's ruling closing-39; MOHCD coordinates "project timelines against the state's funding calendar" (the Analyst's report of 2026-06-05, p. 46), which the model does not wait for (4)                                        |
| H2 (40)                 | Limit of the model: stated effect                    | the housing bond, general revenue or the second state bond beside sets holding federal support; net, funded and affordable at 2040                                          | −6 to −82 at December 2040 (worst −82)                                                                                                                                                                                    | The federal pool short after awards: in February 2033 the added City money lets earlier rows take federal money, leaving $7.1 million against lot 7326013's ask of $34.6 million (78 homes), and it waits about three years (to January 2036); the carried remainder decides whether the ask is there                                                                                                                                                                                                                                                                      | The owner's rule "Accept lumpy-year and line-order effects" (closing-40); the federal award rule's sources, CDLAC Regulations §5010(d) and §5105(h) (4)                                                                             |
| H4 (4)                  | Limit of the model: stated effect                    | the second state bond beside the housing bond and general revenue (with or without the public bank and the revolving fund), net at 2055                                     | −216 at December 2055, with funded +449 to +456                                                                                                                                                                           | The line's order: the bond's money pulls five projects forward from 2032 (3770001, 5596013, 0617004, 0575015, 5101007), which spends the City pot and the federal carry sooner; in July 2048 the City pot is short at lot 4852001, 5314003 waits a year, and four projects (1701007, 5314003 and 3807002 among them) are later (−320); affordable starts that pre-empt larger market starts add −72                                                                                                                                                                        | The owner's rule "Accept lumpy-year and line-order effects" (closing-40) (4)                                                                                                                                                        |

Goal months are sensitive to the line's order at the grain of single projects. On this dataset:
with lot 1118005's December 2026 application waiting instead of taking the closing-39 award, current
law's goal months do not move, but the housing bond's moves from April to March 2051, federal
support's from December to November 2050, round 1's from April to May 2050 and round 3's from
August to June 2046 on `controller-low`, and round 1's from May 2061 to May 2060 and federal
support's from June 2063 to September 2062 on `today-holds` (one counterfactual, not a ruled
alternative). Lot 4175028, at the head of the line for 18 to 204 months depending on the money in
force, delays 40 to 55 other affordable projects (6,700 to 10,400 homes) by 14 to 31 months on
average and costs 300 to 1,150 net homes at the 2040 to 2055 horizons.

## Artifacts fixed

Found on dataset `2026-11-28-f5e0c65e` (178 flags) and fixed before `2026-11-28-ecffeb9a` was built:

| Flag                                      | Mechanism                                                                                                                                                                                                                                                                       | Fixed by (unit)                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The money drops of the state pools' lapse | A pool lost everything unspent on each arrival while awards are made whole, so it could not make the awards its own level is the mean of: 88% of the state credits and 46.8% of all state money lapsed, the City paid that part and fewer homes were funded (ruling closing-37) | `state-streams` (`holdYears` from the record) and `money-limited-engine` (the lapse keeps `holdYears − 1` arrivals; the size rule reads what the pool can hold) |
| GC (1), GD (90), GI (24)                  | A re-make drew the size again at the month's cost step, moving sizes by tens of percent (142 to 242 homes, 424 to 901); about 115 of the 178 flags (ruling closing-38)                                                                                                          | `money-limited-engine`: a re-make keeps its building                                                                                                            |
| GE (6)                                    | A City pool holding less than its part of a gap left the award whole (ruling closing-38)                                                                                                                                                                                        | `money-limited-engine`: the City tier is one pot                                                                                                                |
| GG (6), GH (4)                            | An application the roster turned away was lost for good, so a project's loss hung on a few homes of the count (9,429 and 9,455 waiting against 9,421) (rulings closing-38, money-limited-engine-19)                                                                             | `money-limited-engine`: it applies again from the next month's first day                                                                                        |

## Report lines

On `2026-11-28-ecffeb9a`:

- The plan's effect at December 2045 (current law less its pre-plan run): 1,927 homes, beside the
  Controller's two scenarios, 8,504 to 14,646 units by 2045.
- Each zoning subject's effect at October 2066 as a share of current law's 107,199 net homes: Taller
  near BART and Caltrain +3,681 (3.4%), Taller near Muni Metro +10,587 (9.9%), Taller near bus
  +12,713 (11.9%). Beside them, the outside bounds (landscape survey):
  - Auckland: broad upzoning about doubled construction, about 5% of stock (Greenaway-McGrevy);
  - Urban Institute panel: +0.8% supply over 3 to 9 years against 1 to 2.5% a year for by-right
    (Urban Institute panel against the AEI critique);
  - Houston: 34k townhouses 2007 to 2020, about 0.5% of single-family parcels redeveloped (lot-size
    reform);
  - SB 9: near-zero uptake against 700k "feasible" (Terner, "SB 9 Turns One").
- Each money subject's funded and net homes at October 2066: housing bond +887 funded, +211 net;
  general revenue +4,016, +3,445; revolving fund +2,835, −11; federal support +1,294, +722; public
  bank +0, +2; second state housing bond +808, +235. The longest run: every policy, 83.2 s.
