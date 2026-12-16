import type { Claim, DerivedItem } from '../lib/claim';
import { WHY, type Unexplained } from './trace';

/**
 * The imagery trace: every site item and image event item back to the readings and documents
 * they name. It re-derives what it checks from the claims and shares no code with the rules that
 * made the items (`imagery.ts`, `imagery-items.ts`). Reads only.
 */

const READING = 'image-reading';
const DOCUMENT = 'site-document';
const CHECK = 'site-check';

/** An event as a site item lists it. */
interface Listed {
  event: string;
  by: string;
  after: string | null;
  buildings: string[] | null;
}

const STRUCTURE = ['structure-unfinished', 'finished-building'];
/** What the later image must show, by event; a stated event's document states its own. */
const SHOWS: Record<string, (ground: string, work: string) => boolean> = {
  'old-building-gone': (ground) => ground !== 'old-building',
  'site-cleared': (ground) => ground === 'bare',
  'work-seen': (ground, work) => work === 'seen' || ground === 'structure-unfinished',
  'structure-seen': (ground) => STRUCTURE.includes(ground),
  'finished-seen': (ground) => ground === 'finished-building',
  'work-stopped': (ground, work) =>
    (work === 'not-seen' || ground === 'overgrown') && ground !== 'finished-building',
  'work-resumed': (ground, work) => work === 'seen' || STRUCTURE.includes(ground)
};
const STATES: Record<string, string> = {
  'ground-broken-stated': 'ground-broken',
  'pause-stated': 'paused',
  'resumed-stated': 'resumed'
};

const subjectText = (item: DerivedItem): string => `${item.about.type}:${item.about.id}`;
const listOf = (text: string | undefined): string[] =>
  text === undefined || text === '' ? [] : text.split(',');

function listedEvents(site: DerivedItem): Listed[] {
  try {
    const list = JSON.parse(site.values.events ?? '[]') as unknown;
    return Array.isArray(list) ? (list as Listed[]) : [];
  } catch {
    return [];
  }
}

/**
 * Whether `after` is before `by`: by their dates as written; equal dates only when the two are
 * readings of one day by two different sources.
 */
function inOrder(after: Claim, by: Claim): boolean {
  const a = after.rawWhen ?? '';
  const b = by.rawWhen ?? '';
  if (a < b) return true;
  if (a > b) return false;
  return (
    a.length === 10 &&
    after.event === READING &&
    by.event === READING &&
    after.values.source !== by.values.source
  );
}

/**
 * Each fault of the imagery items against their claims: a reading or document in no site item
 * or in two, and a check in two; a range end that is not a reading (or for a stated event a
 * document) of the site, or an event item whose days are not its ends'; an earlier end not
 * before the later; a later image that does not show what its event says; an event item that its
 * site item does not list, or for a building neither the event nor (for the site's) the site
 * names.
 */
export function traceImagery(o: {
  claims: Claim[];
  siteItems: DerivedItem[];
  eventItems: DerivedItem[];
}): Unexplained[] {
  const out: Unexplained[] = [];
  const claims = new Map(o.claims.map((c) => [c.id, c]));
  const placed = new Map<string, number>();
  for (const site of o.siteItems)
    for (const id of new Set(site.from)) {
      placed.set(id, (placed.get(id) ?? 0) + 1);
      if (!claims.has(id))
        out.push({ thing: subjectText(site), item: site.id, claim: id, why: WHY.fromUnknown });
    }
  for (const c of o.claims) {
    const n = placed.get(c.id) ?? 0;
    const once = c.event === CHECK ? n <= 1 : n === 1;
    if (!once)
      out.push({
        thing: `${c.about.type}:${c.about.id}`,
        item: null,
        claim: c.id,
        why: WHY.imageryReadingUnplaced
      });
  }

  const sites = new Map(o.siteItems.map((s) => [s.about.id, s]));
  const listed = new Map<string, Listed[]>();
  for (const site of o.siteItems) {
    const events = listedEvents(site);
    listed.set(site.about.id, events);
    const own = new Set(site.from);
    const fault = (claim: string | null, why: string) =>
      out.push({ thing: subjectText(site), item: site.id, claim, why });
    for (const e of events) {
      const stated = e.event in STATES;
      const kind = stated ? DOCUMENT : READING;
      const by = own.has(e.by) ? claims.get(e.by) : undefined;
      if (!by || by.event !== kind || by.rawWhen === null) {
        fault(e.by, WHY.imageryEndNotReading);
        continue;
      }
      if (e.after !== null) {
        const after = own.has(e.after) ? claims.get(e.after) : undefined;
        if (stated || !after || after.event !== READING || after.rawWhen === null) {
          fault(e.after, WHY.imageryEndNotReading);
          continue;
        }
        if (!inOrder(after, by)) fault(e.after, WHY.imageryEndsOutOfOrder);
      }
      const shows = stated
        ? by.values.stated === STATES[e.event]
        : (SHOWS[e.event]?.(by.values.ground, by.values.work) ?? false);
      if (!shows) fault(e.by, WHY.imageryByDisagrees);
    }
  }

  for (const item of o.eventItems) {
    const fault = (claim: string | null, why: string) =>
      out.push({ thing: subjectText(item), item: item.id, claim, why });
    const [byId, afterId = null] = item.from;
    const site = sites.get(item.values.site);
    const building = subjectText(item);
    const event = (listed.get(item.values.site) ?? []).find(
      (e) => e.event === item.values.event && e.by === byId && e.after === afterId
    );
    const owned =
      event !== undefined &&
      (event.buildings === null
        ? listOf(site?.values.buildings).includes(building)
        : event.buildings.includes(building));
    if (!site || !owned) {
      fault(byId ?? null, WHY.imageryEventUnlisted);
      continue;
    }
    const by = claims.get(byId);
    if (!by || item.rawWhen !== by.rawWhen || JSON.stringify(item.when) !== JSON.stringify(by.when))
      fault(byId, WHY.imageryEndNotReading);
    const after = afterId === null ? null : claims.get(afterId);
    const afterDay = after === null ? undefined : (after?.rawWhen ?? '');
    if (item.values.after !== afterDay) fault(afterId, WHY.imageryEndNotReading);
  }
  return out;
}
