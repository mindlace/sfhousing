import { isWholeDay, monthsBetween } from '../lib/days';
import {
  endingOf,
  eventOf,
  hasHomes,
  type CannotSay,
  type EventName,
  type FamilyModule,
  type Line,
  type MeasureContext,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { firstOutcome, shareReached, type Spell } from './incidence';
import { claimedEnd, claimedStart, ranged, reading, watchedUntil, type Claim } from './ranges';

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
  to: EventName;
  title: string;
  /** The first year a wait may start in. */
  since?: number;
  needs?: CannotSay[];
}

const WAITS: Wait[] = [
  {
    id: 'time/filed-to-issued',
    from: 'permit-filed',
    to: 'issued',
    title: 'Share of buildings filed for a permit that had it issued, by months since',
    needs: ['event:permit-filed', 'event:issued']
  },
  {
    id: 'time/authorised-to-work-began',
    from: 'authorised',
    to: 'work-began',
    title: 'Share of buildings authorised that had begun work, by months since',
    since: 2015,
    needs: ['event:work-began']
  },
  {
    id: 'time/work-began-to-certificate',
    from: 'work-began',
    to: 'certificate',
    title: 'Share of buildings with work begun that had a certificate, by months since',
    since: 2015,
    needs: ['event:work-began']
  }
];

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

  const reached = eventOf(thing, wait.to);
  const later = ORDER.slice(ORDER.indexOf(wait.to) + 1);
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

function readWait(history: ReplayedHistory, wait: Wait, context: MeasureContext) {
  const spells = history.projects
    .flatMap((p) => p.things)
    .flatMap((thing) => {
      if (thing.kind !== 'building' || !hasHomes(thing)) return [];
      return spellsOf(thing, wait, context, watchedUntil(thing, history)) ?? [];
    });
  const read = (claim: Claim) => {
    const shares = shareReached(
      spells.map((s) => s[claim]),
      MONTHS
    );
    return MONTHS.map((month, i) => reading(wait.id, String(month), shares[i], spells.length));
  };
  return ranged(read('recorded'), [read('longest'), read('shortest')]);
}

const lines: Line[] = WAITS.map(({ id, title, needs = [] }) => ({
  id,
  family: 'time',
  title,
  yearly: false,
  manyRecords: true,
  needs: [...needs, 'building-lives']
}));

/** How long buildings with homes take from one step to the next. */
export const time: FamilyModule = {
  lines,
  read(history, context) {
    return WAITS.flatMap((wait) => readWait(history, wait, context));
  }
};
