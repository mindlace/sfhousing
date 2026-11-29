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

## Verdicts

On dataset <!-- closing-figure: dataset version on the final dataset -->, one row a flag:

| Flag | Subject | Effect (homes) | Mechanism | Evidence (tier) |
| ---- | ------- | -------------- | --------- | --------------- |

<!-- closing-figure: verdict rows, one per flag on the final dataset -->

## Artifacts fixed

| Flag | Mechanism | Fixed by (unit) |
| ---- | --------- | --------------- |

<!-- closing-figure: artifact rows, one per artifact fixed on the final dataset -->

## Report lines

- The plan's effect at December 2045 (current law less its pre-plan run) beside the Controller's
  two scenarios, 8,504 to 14,646 units by 2045:
  <!-- closing-figure: plan effect Dec 2045 on the final dataset -->.
- Each zoning subject's effect at each horizon as a share of current law's net homes, beside the
  outside bounds (landscape survey):
  - Auckland: broad upzoning about doubled construction, about 5% of stock (Greenaway-McGrevy);
  - Urban Institute panel: +0.8% supply over 3 to 9 years against 1 to 2.5% a year for by-right
    (Urban Institute panel against the AEI critique);
  - Houston: 34k townhouses 2007 to 2020, about 0.5% of single-family parcels redeveloped (lot-size
    reform);
  - SB 9: near-zero uptake against 700k "feasible" (Terner, "SB 9 Turns One").

  <!-- closing-figure: zoning subjects beside the outside bounds on the final dataset -->

- Each money subject's funded and net homes at each horizon, and the longest run.
