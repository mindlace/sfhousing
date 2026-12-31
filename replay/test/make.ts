import { WINDOW } from '../lib/days';
import type {
  DatedEvent,
  EventName,
  Figure,
  MeasureContext,
  Reading,
  ReplayedHistory,
  Thing,
  When
} from '../lib/form';

let made = 0;

/** A day, or a list whose first is the day and the rest are `also`. */
export type Days = When | [When, ...When[]];
export type NamedEvents = Partial<Record<EventName, Days>>;

export function eventAt(name: EventName, days: Days): DatedEvent {
  const [when, ...also] = typeof days === 'string' ? [days] : days;
  return { name, when, also };
}

export function eventsAt(named: NamedEvents): DatedEvent[] {
  return (Object.entries(named) as [EventName, Days][])
    .map(([name, days]) => eventAt(name, days))
    .sort((a, b) => (a.when < b.when ? -1 : a.when > b.when ? 1 : 0));
}

/** A building for a test. `events` names each event's day; `homes` is dated at the first event. */
export function building(
  o: {
    id?: string;
    homes?: number | null;
    lots?: string[];
    events: NamedEvents;
  } & Partial<Omit<Thing, 'events'>>
): Thing {
  const { homes, events: named, figures = [], ...rest } = o;
  const events = eventsAt(named);
  const given: Figure[] =
    homes === undefined || homes === null
      ? []
      : [{ name: 'homes', value: homes, when: events[0]?.when ?? null }];
  made += 1;
  return {
    id: `permit:${made}`,
    kind: 'building',
    lots: [],
    site: null,
    ...rest,
    events,
    figures: [...given, ...figures]
  };
}

/** A history of these things, one project a thing, over the window replayed. */
export function historyOf(things: Thing[], over: Partial<ReplayedHistory> = {}): ReplayedHistory {
  return {
    ...WINDOW,
    projects: things.map((thing) => ({ id: thing.id, things: [thing] })),
    cannotSay: [],
    ...over
  };
}

/** The reading of one cell of one line. */
export function cellOf(readings: Reading[], line: string, cell: string): Reading | undefined {
  return readings.find((r) => r.line === line && r.cell === cell);
}

/** What a measure is asked over, when the test does not care: the window replayed. */
export const CONTEXT: MeasureContext = { ...WINDOW, blocks: 0 };
