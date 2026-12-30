/**
 * Hand-made history items for the builder's tests, in the shapes `reference/history/` writes them
 * (thing, event, figure, image event, imagery site and project items), and an input that serves
 * them as the readers do.
 */
import type { Claim, DerivedItem, Subject } from '../../reference/lib/claim';
import type { CityCount } from '../../src/lib/history/file';
import type { HistoryInput } from './record';

type Kind =
  'building' | 'alteration' | 'demolition' | 'planning-case' | 'space-alteration' | 'unresolved';

const derived = (
  o: Pick<DerivedItem, 'id' | 'about' | 'event' | 'values'> & Partial<DerivedItem>
): DerivedItem => ({
  figures: {},
  from: [],
  implausible: null,
  link: null,
  origin: 'derived',
  rawWhen: null,
  rule: { id: 'test', version: 1 },
  when: null,
  ...o
});

export const subjectOf = (key: string): Subject => {
  const at = key.indexOf(':');
  return { type: key.slice(0, at) as Subject['type'], id: key.slice(at + 1) };
};

const whenOf = (text: string): DerivedItem['when'] =>
  text.length === 4 ? { year: Number(text) } : { day: text };

/** A thing item: `thing#<key>`. */
export function thingItem(key: string, kind: Kind, values: Record<string, string> = {}) {
  return derived({
    id: `thing#${key}`,
    about: subjectOf(key),
    event: 'history-thing',
    values: { kind, lots: '', state: 'open', ...values }
  });
}

/** An event item; `when` is a day or a year. A certificate takes its day and a document type. */
export function eventItem(
  key: string,
  event: string,
  when: string,
  o: { support?: string; from?: string[]; id?: string } = {}
) {
  return derived({
    id: o.id ?? `event#${key}:${event}`,
    about: subjectOf(key),
    event: 'history-event',
    when: whenOf(when),
    from: o.from ?? [`datasf-permits-newcon#${subjectOf(key).id}:${event}`],
    values: { event, support: o.support ?? 'single' }
  });
}

/** A figure item at an event (its id `event#<key>:<event>` unless given). */
export function figureItem(
  key: string,
  event: string,
  figure: string,
  value: number,
  eventId = `event#${key}:${event}`
) {
  return derived({
    id: `figure#${eventId.slice('event#'.length)}:${figure}`,
    about: subjectOf(key),
    event: 'history-figure',
    figures: { value },
    values: { event, eventId, figure, support: 'single' }
  });
}

/** An image or document event (`imagery-event#...`); `by` and `after` as the readings wrote them. */
export function imageEvent(
  key: string,
  event: string,
  by: string,
  o: { after?: string; site?: string; noWorkSeenBefore?: true; from?: string[] } = {}
) {
  const values: Record<string, string> = { event, site: o.site ?? 'S1' };
  if (o.after) values.after = o.after;
  if (o.noWorkSeenBefore) values.noWorkSeenBefore = 'true';
  return derived({
    id: `imagery-event#${key}:${event}:${by}`,
    about: subjectOf(key),
    event: 'history-event',
    when: { year: Number(by.slice(0, 4)) },
    rawWhen: by,
    from: o.from ?? [`hand-imagery#${o.site ?? 'S1'}:reading`],
    values
  });
}

/** An imagery site item: its lots, buildings, those elsewhere, readings and site events. */
export function imagerySite(o: {
  site: string;
  lots: string[];
  buildings: string[];
  elsewhere?: string[];
  readings?: { claim: string; when: string }[];
  events?: { event: string; by: string; after: string | null; buildings: string[] | null }[];
}) {
  return derived({
    id: `imagery#${o.site}`,
    about: { type: 'lot', id: o.site },
    event: 'history-imagery',
    values: {
      lots: o.lots.join(','),
      buildings: o.buildings.join(','),
      elsewhere: JSON.stringify((o.elsewhere ?? []).map((b) => ({ building: b, why: 'test' }))),
      order: JSON.stringify(
        (o.readings ?? []).map((r) => ({ claim: r.claim, when: r.when, source: 'naip' }))
      ),
      events: JSON.stringify(o.events ?? [])
    }
  });
}

/** A project item, with its oneBuilding groups (permit numbers) when given. */
export function projectItem(
  project: string,
  o: { oneBuilding?: { lot: string; homes: number; permits: string[] }[] } = {}
) {
  const values: Record<string, string> = { mark: 'settled', state: 'open' };
  if (o.oneBuilding) values.oneBuilding = JSON.stringify(o.oneBuilding);
  return derived({
    id: `history#${project}`,
    about: { type: 'project', id: project },
    event: 'history-project',
    values
  });
}

/** A site item: its things in order, each with its delivery or completion day. */
export function siteItem(
  lot: string,
  order: { key: string; kind: 'building' | 'demolition'; events: Record<string, string> }[]
) {
  return derived({
    id: `site#${lot}`,
    about: { type: 'lot', id: lot },
    event: 'history-site',
    values: {
      order: JSON.stringify(
        order.map((o) => ({
          key: o.key,
          kind: o.kind,
          events: Object.entries(o.events).map(([event, day]) => ({
            id: `event#${o.key}:${event}`,
            event,
            when: { day },
            support: 'single'
          }))
        }))
      )
    }
  });
}

/** A claim of the evidence, as the panel and the City's list read it. */
export function claimOf(
  source: string,
  id: string,
  o: Partial<Pick<Claim, 'about' | 'event' | 'when' | 'figures' | 'values'>> = {}
): Claim {
  return {
    id: `${source}#${id}`,
    about: o.about ?? { type: 'permit', id },
    event: o.event ?? 'completed',
    when: o.when ?? null,
    rawWhen: null,
    implausible: null,
    figures: o.figures ?? {},
    values: o.values ?? {},
    link: null,
    origin: 'source',
    row: { source, key: id, n: 0 },
    field: null,
    measure: 'permit-desk'
  } as Claim;
}

export interface TestHistory {
  items: DerivedItem[];
  /** Thing key to project id; a thing not named is its own project. */
  members?: Record<string, string>;
  addresses?: Record<string, string>;
  claims?: Claim[];
  city?: Map<string, CityCount>;
}

/** An input over the items, read as `reference/history/read.ts` reads the committed history. */
export function testInput(h: TestHistory): HistoryInput {
  const byId = new Map(h.items.map((i) => [i.id, i]));
  const keyOf = (s: Subject) => `${s.type}:${s.id}`;
  const about = (i: DerivedItem) => `${i.about.type}:${i.about.id}`;
  const claims = new Map((h.claims ?? []).map((c) => [c.id, c]));
  return {
    thingItems: () => h.items.filter((i) => i.event === 'history-thing'),
    thingHistory: (s) => {
      const thing = byId.get(`thing#${keyOf(s)}`);
      if (!thing) return null;
      const mine = (prefix: string) =>
        h.items.filter((i) => i.id.startsWith(prefix) && about(i) === keyOf(s));
      return { thing, events: mine('event#'), figures: mine('figure#') };
    },
    projectHistory: (project) => byId.get(`history#${project}`) ?? null,
    siteHistory: (lot) => byId.get(`site#${lot}`) ?? null,
    imagerySites: () => h.items.filter((i) => i.event === 'history-imagery'),
    imageryOfThing: (s) =>
      h.items.filter((i) => i.id.startsWith('imagery-event#') && about(i) === keyOf(s)),
    projectOfThing: (s) =>
      byId.has(`thing#${keyOf(s)}`) ? (h.members?.[keyOf(s)] ?? keyOf(s)) : null,
    addressOf: (key) => h.addresses?.[key] ?? null,
    claim: (id) => claims.get(id) ?? null,
    sourceLabel: (source) => `Label of ${source}`,
    keys: () => ({ thingsKey: 'things-key', projectsKey: 'projects-key' }),
    cityCounts: () => h.city ?? new Map()
  };
}
