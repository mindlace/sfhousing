import {
  eventOf,
  figureOf,
  finishedOf,
  homesOf,
  type CannotSay,
  type DatedEvent,
  type Family,
  type FamilyModule,
  type Line,
  type Reading,
  type Thing,
  type ThingKind
} from '../lib/form';
import { yearlyFlow, yearsOf, type Item } from './ranges';

export type Step = 'filed' | 'authorised' | 'work-began' | 'completed' | 'demolished' | 'added';

interface StepRule {
  kind: ThingKind;
  event(thing: Thing): DatedEvent | null;
  homes(thing: Thing): number | null;
  titles: { homes: string; buildings: string };
  /** The first year the record can say it for. */
  since?: number;
  needs?: CannotSay[];
}

/**
 * The homes an alteration adds or takes away, dated by its finish. Null without the figure or a
 * finish.
 */
export function netHomesOf(thing: Thing): { event: DatedEvent; homes: number } | null {
  const homes = figureOf(thing, 'net-homes');
  const event = finishedOf(thing);
  return homes === null || !event ? null : { event, homes };
}

const STEPS: Record<Step, StepRule> = {
  filed: {
    kind: 'building',
    event: (t) => eventOf(t, 'permit-filed'),
    homes: homesOf,
    titles: { homes: 'Homes filed for a permit', buildings: 'Buildings filed for a permit' },
    needs: ['event:permit-filed']
  },
  authorised: {
    kind: 'building',
    event: (t) => eventOf(t, 'authorised'),
    homes: homesOf,
    titles: { homes: 'Homes authorised', buildings: 'Buildings authorised' }
  },
  'work-began': {
    kind: 'building',
    event: (t) => eventOf(t, 'work-began'),
    homes: homesOf,
    titles: { homes: 'Homes with work begun', buildings: 'Buildings with work begun' },
    since: 2015,
    needs: ['event:work-began']
  },
  completed: {
    kind: 'building',
    event: finishedOf,
    homes: homesOf,
    titles: { homes: 'Homes completed', buildings: 'Buildings completed' }
  },
  demolished: {
    kind: 'demolition',
    event: finishedOf,
    homes: (t) => figureOf(t, 'homes-removed'),
    titles: { homes: 'Homes demolished', buildings: 'Buildings with homes demolished' },
    needs: ['kind:demolition']
  },
  added: {
    kind: 'alteration',
    event: (t) => netHomesOf(t)?.event ?? null,
    homes: (t) => netHomesOf(t)?.homes ?? null,
    titles: { homes: 'Homes added by alteration', buildings: 'Alterations that added homes' },
    // An alteration's net figure comes from the City's Housing Production file alone, which begins
    // in 2005. Earlier years hold alterations with no figure, so their count is not known.
    since: 2005,
    needs: ['kind:alteration']
  }
};

/**
 * The things among these that took the step, those with homes above 0 only: once worth their homes
 * and once worth 1.
 */
export function stepItems(things: Thing[], step: Step): { homes: Item[]; buildings: Item[] } {
  const rule = STEPS[step];
  const homes: Item[] = [];
  const buildings: Item[] = [];
  for (const thing of things) {
    if (thing.kind !== rule.kind) continue;
    const event = rule.event(thing);
    const count = rule.homes(thing);
    if (!event || count === null || count <= 0) continue;
    homes.push({ event, amount: count });
    buildings.push({ event, amount: 1 });
  }
  return { homes, buildings };
}

/** The two yearly lines of a step, homes and buildings, ids `<prefix><homes|buildings>-<step>`. */
export function stepLines(family: Family, prefix: string, step: Step, whose: string): Line[] {
  const { titles, needs = [] } = STEPS[step];
  return (['homes', 'buildings'] as const).map((what) => ({
    id: `${prefix}${what}-${step}`,
    family,
    title: `${titles[what]}${whose}, by year`,
    yearly: true,
    manyRecords: false,
    needs
  }));
}

export function stepReadings(
  prefix: string,
  step: Step,
  things: Thing[],
  years: number[]
): Reading[] {
  const { since = 0 } = STEPS[step];
  const measured = years.filter((year) => year >= since);
  const items = stepItems(things, step);
  return (['homes', 'buildings'] as const).flatMap((what) =>
    yearlyFlow(`${prefix}${what}-${step}`, measured, items[what])
  );
}

const ORDER = Object.keys(STEPS) as Step[];

export const pace: FamilyModule = {
  lines: ORDER.flatMap((step) => stepLines('pace', 'pace/', step, '')),
  read(history, context) {
    const things = history.projects.flatMap((p) => p.things);
    const years = yearsOf(context);
    return ORDER.flatMap((step) => stepReadings('pace/', step, things, years));
  }
};
