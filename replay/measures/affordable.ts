import {
  figureOf,
  hasHomes,
  homesOf,
  type FamilyModule,
  type Project,
  type Thing
} from '../lib/form';
import { irregularityLines, irregularityReadings } from './irregularity';
import { stepLines, stepReadings } from './pace';
import { yearsOf } from './ranges';

const halfAffordable = (thing: Thing): boolean => {
  const homes = homesOf(thing);
  const affordableHomes = figureOf(thing, 'affordable-homes');
  return hasHomes(thing) && affordableHomes !== null && affordableHomes * 2 >= homes!;
};

/**
 * The ids of the project's buildings that are at least half affordable, by their own figures or
 * because a Planning case of the project is so by its own.
 */
export function mostlyAffordable(project: Project): Set<string> {
  const byCase = project.things.some((t) => t.kind === 'planning-case' && halfAffordable(t));
  return new Set(
    project.things
      .filter((t) => t.kind === 'building' && (byCase || halfAffordable(t)))
      .map((t) => t.id)
  );
}

/** The two groups of buildings, with what their homes and irregularity lines' ids begin with. */
export const AFFORDABLE_GROUPS = (
  [
    ['mostly', ', buildings at least half affordable'],
    ['rest', ', the other buildings']
  ] as const
).map(([id, whose]) => ({
  id,
  whose,
  homes: `affordable/${id}-`,
  irregularity: `affordable/${id}-irregularity-`
}));
const STEPS = ['authorised', 'completed'] as const;

export const affordable: FamilyModule = {
  // A building can be affordable by a Planning case alone, so every line needs those too. Without
  // the affordable homes every building would be one of the rest.
  lines: AFFORDABLE_GROUPS.flatMap(({ whose, homes, irregularity }) => [
    ...STEPS.flatMap((step) => stepLines('affordable', homes, step, whose)),
    ...irregularityLines('affordable', irregularity, whose)
  ]).map((line) => ({ ...line, needs: [...line.needs, 'affordable-homes', 'kind:planning-case'] })),
  read(history, context) {
    const things = { mostly: [] as Thing[], rest: [] as Thing[] };
    for (const project of history.projects) {
      const counts = mostlyAffordable(project);
      for (const thing of project.things)
        if (thing.kind === 'building') things[counts.has(thing.id) ? 'mostly' : 'rest'].push(thing);
    }
    const years = yearsOf(context);
    return AFFORDABLE_GROUPS.flatMap(({ id, homes, irregularity }) => [
      ...STEPS.flatMap((step) => stepReadings(homes, step, things[id], years)),
      ...irregularityReadings(irregularity, things[id], years)
    ]);
  }
};
