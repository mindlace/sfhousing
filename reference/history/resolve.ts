import type { DerivedItem, Subject, When } from '../lib/claim';
import { resolveEvents, type EventsResult, type ResolvedEvent } from './events';
import { resolveFigures, type FiguresResult, type LeftOut, type ResolvedFigure } from './figures';
import { historyKindOf, type ThingClaims } from './gather';
import type { LotOf } from './lot-hows';
import type { HistoryRules } from './rules';
import { thingEntry, type ThingEntry } from './thing';

export interface ThingHistory {
  entry: ThingEntry;
  events: ResolvedEvent[];
  figures: ResolvedFigure[];
}

const emptyEvents: EventsResult = { events: [], used: new Set(), unused: new Map() };
const emptyFigures: FiguresResult = {
  figures: [],
  used: new Set(),
  notHomes: new Set(),
  leftOutFigures: []
};

/** One thing, whole: its kind, events, figures and entry. `leftOut` holds, by claim id, the figures left out as not homes. */
export function resolveThing(
  t: ThingClaims,
  rules: HistoryRules,
  lots: ReadonlyMap<string, LotOf>,
  leftOut: LeftOut
): ThingHistory {
  const kind = historyKindOf(t);
  const eventsResult = kind === 'unresolved' ? emptyEvents : resolveEvents(t, kind, rules);
  const figures =
    kind === 'unresolved'
      ? emptyFigures
      : resolveFigures(t, kind, rules, eventsResult.events, leftOut);
  const entry = thingEntry({
    t,
    kind,
    rules,
    events: eventsResult.events,
    figures,
    eventsResult,
    lots
  });
  return { entry, events: eventsResult.events, figures: figures.figures };
}

const THING_RULE = { id: 'history/thing', version: 1 } as const;
const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));

type Item = Omit<DerivedItem, 'origin' | 'rawWhen' | 'implausible' | 'link'>;
/** An item in the claim form, with nothing that only a source's claim has. */
export const derived = (item: Item): DerivedItem => ({
  ...item,
  origin: 'derived',
  rawWhen: null,
  implausible: null,
  link: null
});

/** A resolved event as an item. */
export const eventItem = (e: ResolvedEvent, about: Subject): DerivedItem =>
  derived({
    id: e.id,
    about,
    event: 'history-event',
    when: e.when,
    figures: {},
    values: {
      event: e.event,
      support: e.support,
      measures: e.measures.join(','),
      picked: e.picked,
      claimed: JSON.stringify(e.claimed),
      ...(e.how ? { how: e.how } : {})
    },
    rule: e.rule,
    from: e.from
  });

/** The derived items of one thing: its events, figures and thing item, in the claim form. */
export function thingItems(h: ThingHistory, rules: HistoryRules): DerivedItem[] {
  const { entry } = h;
  const about = entry.subject;
  const items: DerivedItem[] = [];
  for (const e of h.events) items.push(eventItem(e, about));
  for (const f of h.figures)
    items.push(
      derived({
        id: f.id,
        about,
        event: 'history-figure',
        when: f.when,
        figures: { value: f.value },
        values: {
          event: f.event,
          figure: f.figure,
          support: f.support,
          measures: f.measures.join(','),
          picked: f.picked,
          claimed: JSON.stringify(f.claimed),
          ...(f.eventId ? { eventId: f.eventId } : {})
        },
        rule: f.rule,
        from: f.from
      })
    );
  const values: Record<string, string> = {
    kind: entry.kind,
    state: entry.state,
    ...(entry.endedHow ? { endedHow: entry.endedHow } : {}),
    ...(entry.contradicted ? { contradicted: entry.contradicted } : {}),
    lots: entry.lots.join(','),
    ...(entry.unmatchedLots.length > 0 ? { unmatchedLots: entry.unmatchedLots.join(',') } : {}),
    ...(entry.firstHeardOf
      ? { firstHeardOf: `${entry.firstHeardOf.event} ${whenText(entry.firstHeardOf.when)}` }
      : {}),
    ...(entry.lastHeardOf
      ? { lastHeardOf: `${entry.lastHeardOf.event} ${whenText(entry.lastHeardOf.when)}` }
      : {}),
    ...entry.values
  };
  for (const { id } of rules.unused.reasons) {
    const ids = entry.unused.get(id);
    if (ids) values[`unused.${id}`] = JSON.stringify(ids);
  }
  items.push(
    derived({
      id: `thing#${entry.key}`,
      about,
      event: 'history-thing',
      when: null,
      figures: {},
      values,
      rule: THING_RULE,
      from: entry.from
    })
  );
  return items;
}
