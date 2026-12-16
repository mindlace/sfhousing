import type { Claim, DerivedItem } from '../lib/claim';
import { WHY, type Unexplained } from './unexplained';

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
  noWorkSeenBefore?: boolean;
}

const STRUCTURE = ['structure-unfinished', 'finished-building'];
/** A satellite pass never sees work under way. */
const seesWork = (source: string): boolean => source !== 'sentinel-2';
/** What the later image must show, by event; a stated event's document states its own. */
const SHOWS: Record<string, (ground: string, work: string, source: string) => boolean> = {
  'old-building-gone': (ground) => ground !== 'old-building',
  'site-cleared': (ground) => ground === 'bare',
  'work-seen': (ground, work) => work === 'seen' || ground === 'structure-unfinished',
  'structure-seen': (ground) => STRUCTURE.includes(ground),
  'finished-seen': (ground) => ground === 'finished-building',
  'work-stopped': (ground, work, source) =>
    seesWork(source) &&
    work === 'not-seen' &&
    ground !== 'old-building' &&
    ground !== 'finished-building',
  'work-resumed': (ground, work) => work === 'seen' || STRUCTURE.includes(ground)
};
const STATES: Record<string, string> = {
  'ground-broken-stated': 'ground-broken',
  'pause-stated': 'paused',
  'resumed-stated': 'resumed'
};

/** A building as a site item names it: a bare permit number is a permit. */
const permitKey = (name: string): string => (name.includes(':') ? name : `permit:${name}`);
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

/** A range needs two dates: `after`'s date as written is strictly before `by`'s. */
const inOrder = (after: Claim, by: Claim): boolean => (after.rawWhen ?? '') < (by.rawWhen ?? '');

/**
 * Each fault of the imagery items against their claims: a reading or document not in exactly
 * its own site's item, a check in two, or in none though a site item's lots hold one of its; a
 * range end that is not a reading (or for a stated event a
 * document) of the site, or an event item whose days are not its ends'; an earlier end not
 * before the later; a later image that does not show what its event says; an event item that its
 * site item does not list (its from exactly the event's later and earlier end), for a building
 * neither the event nor (for the site's) the site names, for one the site says stands elsewhere,
 * or with the id of another; a stop marked noWorkSeenBefore though a reading of the site about
 * its buildings, by its later image's date, shows work or a structure, or unmarked though none
 * does, and an event item whose mark is not its event's; and a
 * structure or finish seen that names buildings with no event item for one of them.
 */
export function traceImagery(o: {
  claims: Claim[];
  siteItems: DerivedItem[];
  eventItems: DerivedItem[];
}): Unexplained[] {
  const out: Unexplained[] = [];
  const claims = new Map(o.claims.map((c) => [c.id, c]));
  const placed = new Map<string, string[]>();
  for (const site of o.siteItems)
    for (const id of new Set(site.from)) {
      placed.set(id, [...(placed.get(id) ?? []), site.about.id]);
      if (!claims.has(id))
        out.push({ thing: subjectText(site), item: site.id, claim: id, why: WHY.fromUnknown });
    }
  const siteLots = o.siteItems.flatMap((s) => listOf(s.values.lots));
  for (const c of o.claims) {
    const held = placed.get(c.id) ?? [];
    const once =
      c.event === CHECK
        ? held.length === 1 ||
          (held.length === 0 && !listOf(c.values.lots).some((lot) => siteLots.includes(lot)))
        : held.length === 1 && held[0] === c.values.site;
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
    const away = new Set(
      (JSON.parse(site.values.elsewhere ?? '[]') as { building: string }[]).map((e) => e.building)
    );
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
        : (SHOWS[e.event]?.(by.values.ground, by.values.work, by.values.source) ?? false);
      if (!shows) fault(e.by, WHY.imageryByDisagrees);
      if (e.event === 'work-stopped') {
        // Exactly when no reading of the site about the stop's buildings, by its later image's
        // date, shows work or a structure is it marked; a name that stands elsewhere is no one's.
        const shown = [...own].some((id) => {
          const r = claims.get(id);
          if (!r || r.event !== READING || r.rawWhen === null) return false;
          const named = listOf(r.values.buildings);
          const names = named.map(permitKey).filter((b) => !away.has(b));
          const about =
            named.length === 0 ||
            (names.length > 0 &&
              (e.buildings === null || names.some((b) => e.buildings?.includes(b))));
          const work =
            (seesWork(r.values.source) && r.values.work === 'seen') ||
            STRUCTURE.includes(r.values.ground);
          return about && work && r.rawWhen <= (by.rawWhen as string);
        });
        if ((e.noWorkSeenBefore === true) === shown) fault(e.by, WHY.imageryStopFlagDiffers);
      }
    }
  }

  const ids = new Set<string>();
  const itemOf = new Set<string>();
  for (const item of o.eventItems) {
    const fault = (claim: string | null, why: string) =>
      out.push({ thing: subjectText(item), item: item.id, claim, why });
    const [byId, afterId = null] = item.from;
    const site = sites.get(item.values.site);
    const building = subjectText(item);
    // Events of one kind and range may be listed once per building: any that owns it will do.
    const owner = (listed.get(item.values.site) ?? []).find(
      (e) =>
        e.event === item.values.event &&
        e.by === byId &&
        e.after === afterId &&
        item.from.length === (afterId === null ? 1 : 2) &&
        (e.buildings === null
          ? listOf(site?.values.buildings).includes(building)
          : e.buildings.includes(building))
    );
    const owned = owner !== undefined;
    const fresh = !ids.has(item.id);
    ids.add(item.id);
    // A building that stands elsewhere has no event from the site's images.
    const away = (JSON.parse(site?.values.elsewhere ?? '[]') as { building: string }[]).some(
      (e) => e.building === building
    );
    if (!site || !owned || !fresh || away) {
      fault(byId ?? null, WHY.imageryEventUnlisted);
      continue;
    }
    const by = claims.get(byId);
    if (!by || item.rawWhen !== by.rawWhen || JSON.stringify(item.when) !== JSON.stringify(by.when))
      fault(byId, WHY.imageryEndNotReading);
    const after = afterId === null ? null : claims.get(afterId);
    const afterDay = after === null ? undefined : (after?.rawWhen ?? '');
    if (item.values.after !== afterDay) fault(afterId, WHY.imageryEndNotReading);
    if ((item.values.noWorkSeenBefore === 'true') !== (owner?.noWorkSeenBefore === true))
      fault(byId, WHY.imageryStopFlagDiffers);
    itemOf.add(JSON.stringify([item.values.site, item.values.event, byId, afterId, building]));
  }
  // A structure or finish seen goes to every building it names.
  for (const site of o.siteItems)
    for (const e of listed.get(site.about.id) ?? [])
      if ((e.event === 'structure-seen' || e.event === 'finished-seen') && e.buildings !== null)
        for (const building of e.buildings)
          if (!itemOf.has(JSON.stringify([site.about.id, e.event, e.by, e.after, building])))
            out.push({
              thing: subjectText(site),
              item: site.id,
              claim: e.by,
              why: WHY.imageryEventUnlisted
            });
  return out;
}
