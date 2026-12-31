import { isWholeDay, monthsBetween } from '../lib/days';
import {
  endingOf,
  eventOf,
  finishedOf,
  hasHomes,
  type CannotSay,
  type EventName,
  type Family,
  type FamilyModule,
  type MeasureContext,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { firstOutcome, shareReached, type Spell } from './incidence';
import { claimedEnd, claimedStart, ranged, reading, watchedUntil, type Claim } from './ranges';

/** The buildings a family of lines is about, and how it names them. */
export interface Whose {
  /** What its ids begin with. */
  prefix: string;
  family: Family;
  /** In a title: 'buildings'. */
  of: string;
  /** Whether a building is one of them. */
  counts: (thing: Thing) => boolean;
  /** What its lines need beside what each step does. */
  needs: CannotSay[];
}

const MONTHS = [6, 12, 24, 36, 60];
/** The steps of a building, in the order it takes them. */
const ORDER: EventName[] = [
  'permit-filed',
  'issued',
  'authorised',
  'work-began',
  'certificate',
  'completed'
];

interface Wait {
  id: string;
  from: EventName;
  /** 'finished': the certificate, else the permit's completion. */
  to: EventName | 'finished';
  /** The title after the words that say whose waits they are. */
  says: string;
  /** The first year a wait may start in. */
  since?: number;
  needs: CannotSay[];
}

/** The step the last wait ends at. */
type LastStep = 'certificate' | 'finished';

const FIRST_WAITS: Wait[] = [
  {
    id: 'filed-to-issued',
    from: 'permit-filed',
    to: 'issued',
    says: 'filed for a permit that had it issued, by months since',
    needs: ['event:permit-filed', 'event:issued']
  },
  {
    id: 'authorised-to-work-began',
    from: 'authorised',
    to: 'work-began',
    says: 'authorised that had begun work, by months since',
    since: 2015,
    needs: ['event:work-began']
  }
];

const lastWait = (to: LastStep): Wait => ({
  id: `work-began-to-${to}`,
  from: 'work-began',
  to,
  says: `with work begun that ${to === 'finished' ? 'were finished' : 'had a certificate'}, by months since`,
  since: 2015,
  needs: ['event:work-began']
});

/**
 * A building's wait, read with each of the claimed days. Null when it cannot be measured: a day
 * known only to its year, a step dated before its start, or a later step recorded without this one.
 */
function spellsOf(
  thing: Thing,
  wait: Wait,
  context: MeasureContext,
  watched: string
): Record<Claim, Spell> | null {
  const start = eventOf(thing, wait.from);
  if (!start || !isWholeDay(start.when)) return null;
  if (start.when < context.from || start.when > context.until) return null;
  if (wait.since && start.when < `${wait.since}-01-01`) return null;

  const { to } = wait;
  const reached = to === 'finished' ? finishedOf(thing) : eventOf(thing, to);
  const later = to === 'finished' ? [] : ORDER.slice(ORDER.indexOf(to) + 1);
  if (!reached && later.some((name) => eventOf(thing, name))) return null;

  const ended = endingOf(thing);
  const own = firstOutcome(reached?.when ?? null, ended?.when ?? null);
  if (own && (own.how === 'unknown' || !isWholeDay(own.when) || own.when < start.when)) return null;
  if (!own && watched < start.when) return null;

  const read = (claim: Claim): Spell => {
    const wholeDay = (event: typeof reached) =>
      event && isWholeDay(event.when) ? claimedEnd(event, claim) : null;
    // Both days are whole, so their order is always known.
    const outcome = firstOutcome(wholeDay(reached), wholeDay(ended));
    const months = monthsBetween(claimedStart(start, claim), outcome?.when ?? watched);
    const how = outcome && outcome.how !== 'unknown' ? outcome.how : 'unfinished';
    return { months: Math.max(0, months), how };
  };
  return { recorded: read('recorded'), longest: read('longest'), shortest: read('shortest') };
}

function readWait(whose: Whose, history: ReplayedHistory, wait: Wait, context: MeasureContext) {
  const spells = history.projects
    .flatMap((p) => p.things)
    .flatMap((thing) => {
      if (thing.kind !== 'building' || !whose.counts(thing)) return [];
      return spellsOf(thing, wait, context, watchedUntil(thing, history)) ?? [];
    });
  const read = (claim: Claim) => {
    const shares = shareReached(
      spells.map((s) => s[claim]),
      MONTHS
    );
    return MONTHS.map((month, i) =>
      reading(whose.prefix + wait.id, String(month), shares[i], spells.length)
    );
  };
  return ranged(read('recorded'), [read('longest'), read('shortest')]);
}

/** How long these buildings take from one step to the next, the last of them `last`. */
export function timeFamily(whose: Whose, last: LastStep = 'certificate'): FamilyModule {
  const waits = [...FIRST_WAITS, lastWait(last)];
  return {
    lines: waits.map(({ id, says, needs }) => ({
      id: whose.prefix + id,
      family: whose.family,
      title: `Share of ${whose.of} ${says}`,
      yearly: false,
      manyRecords: true,
      needs: [...whose.needs, ...needs, 'building-lives']
    })),
    read(history, context) {
      return waits.flatMap((wait) => readWait(whose, history, wait, context));
    }
  };
}

/** How long buildings with homes take from one step to the next. */
export const time: FamilyModule = timeFamily({
  prefix: 'time/',
  family: 'time',
  of: 'buildings',
  counts: hasHomes,
  needs: []
});
