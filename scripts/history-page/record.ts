/**
 * The committed history into the page file's record part (docs/dev/history-page.md, "The record:
 * what a source supplies"). It reads the history through the readers of
 * `reference/history/read.ts` (served by `historyInputOf`, or a test's hand-made items), the City's
 * Housing Production list from its own evidence, and nothing about the map. `reference/` does not
 * know of this code.
 */
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import type { Claim, DerivedItem, Subject } from '../../reference/lib/claim';
import {
  allClaims,
  readEvidenceManifest,
  type EvidenceManifest
} from '../../reference/lib/evidence';
import { readBucket, type FileEntry } from '../../reference/lib/store';
import {
  projectsDir,
  readProjectsManifest,
  readThingsManifest,
  thingsDir
} from '../../reference/history/store';
import type { ThingSummary } from '../../reference/history/summary';
import type { DayText } from '../../src/lib/history/days';
import {
  HISTORY_FORM,
  type Alteration,
  type CityCount,
  type Demolition,
  type DocumentEvent,
  type HistoryRecord,
  type ImageEvent,
  type LotFacts,
  type NewBuilding,
  type PlanningCase,
  type Project,
  type Thing
} from '../../src/lib/history/file';
import { mainPermitOf } from '../../src/lib/history/phases';
import { isDrawnEvent, panelBucketOf, recordedOf } from './panel';

/** When the City's Housing Production rows begin: the ruler's first day. */
export const RULER_START = '2005-01-01';

/** The readers of the committed history the builder uses, injectable for tests. */
export interface HistoryInput {
  /** Every thing item (`thing#<key>`). */
  thingItems(): Iterable<DerivedItem>;
  thingHistory(s: Subject): ThingSummary | null;
  projectHistory(project: string): DerivedItem | null;
  siteHistory(lot: string): DerivedItem | null;
  /** Every imagery site item (`imagery#<site>`). */
  imagerySites(): DerivedItem[];
  imageryOfThing(s: Subject): DerivedItem[];
  projectOfThing(s: Subject): string | null;
  /** A thing's address as the evidence gives it, for its project's name; null when none. */
  addressOf(key: string): string | null;
  /** A claim of the evidence by id, for the panel's links, titles and quotes; null when not held. */
  claim(id: string): Claim | null;
  /** A source's label (`reference/sources.json`). */
  sourceLabel(source: string): string;
  keys(): { thingsKey: string; projectsKey: string };
  /** 'permit:<number>' to the list's completed netHomes and day. */
  cityCounts(): Map<string, CityCount>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const keyOf = (s: Subject): string => `${s.type}:${s.id}`;
const subjectOf = (key: string): Subject => {
  const at = key.indexOf(':');
  return { type: key.slice(0, at) as Subject['type'], id: key.slice(at + 1) };
};
const lotsOf = (thing: DerivedItem): string[] =>
  (thing.values.lots ?? '').split(',').filter((l) => l !== '');

/** The record's date: the day the City's new-construction permits were retrieved. */
export function recordDateOf(manifest: EvidenceManifest): DayText {
  const day = manifest.inputs.sources.find((s) => s.id === 'datasf-permits-newcon')?.retrievedDay;
  if (!day)
    throw new Error('the evidence manifest gives no retrieval day for datasf-permits-newcon');
  return day;
}

/**
 * The City's Housing Production list by permit, from its own evidence: each 'completed' claim's
 * netHomes and day. A permit the list gives in more than one row (a building completed in stages)
 * takes their homes added and the first day.
 */
export function cityCountsOf(claims: Iterable<Claim>): Map<string, CityCount> {
  const out = new Map<string, CityCount>();
  for (const c of claims) {
    if (c.row.source !== 'datasf-housing-production' || c.event !== 'completed') continue;
    const netHomes = c.figures.netHomes;
    if (typeof netHomes !== 'number' || c.when === null || !('day' in c.when)) continue;
    const key = keyOf(c.about);
    const had = out.get(key);
    out.set(
      key,
      had
        ? { netHomes: had.netHomes + netHomes, day: had.day < c.when.day ? had.day : c.when.day }
        : { netHomes, day: c.when.day }
    );
  }
  return out;
}

/** One thing's history, read once. */
interface Read {
  key: string;
  kind: string;
  lots: string[];
  summary: ThingSummary;
  /** Event name to its item; a certificate and a reported year are kept apart. */
  events: Map<string, DerivedItem>;
}

const eventDay = (item: DerivedItem | undefined): DayText | undefined =>
  item?.when && 'day' in item.when ? item.when.day : undefined;

function readThing(held: ThingSummary): Read {
  const summary = { ...held, events: held.events.filter(isDrawnEvent) };
  const events = new Map<string, DerivedItem>();
  for (const e of summary.events)
    if (e.values.event !== 'certificate' && e.values.event !== 'reported')
      events.set(e.values.event, e);
  return {
    key: keyOf(summary.thing.about),
    kind: summary.thing.values.kind,
    lots: lotsOf(summary.thing),
    summary,
    events
  };
}

/** A figure's value at an event, or null when the history holds none. */
function figureOf(r: Read, event: string, figure: string): number | null {
  const item = r.summary.figures.find(
    (f) => f.values.event === event && f.values.figure === figure
  );
  return item ? item.figures.value : null;
}

/** Drawn as a new building: a building, or an alteration the history says puts one up. */
const isNewBuilding = (r: Read): boolean =>
  r.kind === 'building' ||
  (r.kind === 'alteration' && r.summary.thing.values.newStructure === 'yes');

/**
 * A certificate's day, unless it is before the permit was filed, which cannot be right: then the
 * City's list's day where the list names the permit, else the permit's completed day, else none
 * (ruling of 17 December 2026). A replacement before the filing is no day either.
 */
function certificateDayOf(r: Read, city: CityCount | undefined): (day: DayText) => DayText | null {
  const filed = eventDay(r.events.get('permit-filed'));
  if (!filed) return (day) => day;
  const completed = eventDay(r.events.get('permit-completed'));
  const instead = [city?.day, completed].find((d) => d !== undefined && d >= filed) ?? null;
  return (day) => (day >= filed ? day : instead);
}

/**
 * The day it was delivered: the first certificate, else the completed day; never later than a
 * certificate, and never a certificate day before the permit was filed (`certificateDayOf`).
 */
function deliveredOf(r: Read, city: CityCount | undefined): DayText | undefined {
  const fixed = certificateDayOf(r, city);
  const certificates = r.summary.events
    .filter((e) => e.values.event === 'certificate')
    .map(eventDay);
  const first = [eventDay(r.events.get('first-certificate')), ...certificates]
    .map((d) => (d === undefined ? null : fixed(d)))
    .filter((d): d is DayText => d !== null)
    .sort(cmp)[0];
  return first ?? eventDay(r.events.get('permit-completed'));
}

/** Its completion, for keeping things completed in the year before the ruler. */
function completionOf(r: Read, city?: CityCount): DayText | undefined {
  if (isNewBuilding(r)) return deliveredOf(r, city);
  if (r.kind === 'alteration')
    return (
      eventDay(r.events.get('permit-completed')) ?? eventDay(r.events.get('first-certificate'))
    );
  if (r.kind === 'demolition') return eventDay(r.events.get('permit-completed'));
  return undefined;
}

/** The same day a year before (29 February to 28 February). */
function yearBeforeText(day: DayText): DayText {
  const year = String(Number(day.slice(0, 4)) - 1).padStart(4, '0');
  const rest = day.slice(4) === '-02-29' ? '-02-28' : day.slice(4);
  return year + rest;
}

const DRAWN_KINDS = new Set(['building', 'alteration', 'demolition', 'planning-case']);

/** What the input gives, read once per input. */
interface Context {
  read: (key: string) => Read | null;
  elsewhere: Set<string>;
  /** Permit to its group's thing keys, for each oneBuilding group of a project. */
  groupOf: (r: Read) => string[];
}
const contexts = new WeakMap<HistoryInput, Context>();

function contextOf(input: HistoryInput): Context {
  const had = contexts.get(input);
  if (had) return had;
  const cache = new Map<string, Read | null>();
  const read = (key: string): Read | null => {
    if (!cache.has(key)) {
      const summary = input.thingHistory(subjectOf(key));
      cache.set(key, summary ? readThing(summary) : null);
    }
    return cache.get(key)!;
  };
  const elsewhere = new Set<string>();
  for (const site of input.imagerySites())
    for (const e of JSON.parse(site.values.elsewhere ?? '[]') as { building: string }[])
      elsewhere.add(e.building);
  const groupOf = (r: Read): string[] => {
    const project = input.projectOfThing(subjectOf(r.key));
    const item = project ? input.projectHistory(project) : null;
    const groups = JSON.parse(item?.values.oneBuilding ?? '[]') as { permits: string[] }[];
    const group = groups
      .map((g) => g.permits.map((p) => `permit:${p}`))
      .find((keys) => keys.includes(r.key));
    return group ?? [];
  };
  const ctx = { read, elsewhere, groupOf };
  contexts.set(input, ctx);
  return ctx;
}

/** The dated days of a thing's events (a reported year is no day). */
const daysOf = (r: Read): DayText[] =>
  r.summary.events.map(eventDay).filter((d): d is DayText => d !== undefined);

/** The text after an event name in `firstHeardOf` / `lastHeardOf`: a day or a year. */
const heardText = (value: string | undefined): string => value?.split(' ').at(-1) ?? '';

/**
 * The things the page shows: buildings, demolitions and alterations with today's lots and an event
 * from `from`, and every case with homes applied for and such an event, with or without a building
 * permit (ruling of 17 December 2026). Also the things completed in the 12 months before `from`, so
 * the headline's first 12 months are whole; the other permits of a oneBuilding group a selected
 * permit belongs to; and, on each lot of a selected building or demolition, a building delivered
 * before `from` that no demolition of the lot removed before `from`, so the rules can tell what
 * stood there.
 */
export function selectThings(input: HistoryInput, from: DayText, recordDate: DayText): Subject[] {
  const ctx = contextOf(input);
  const completedFrom = yearBeforeText(from);
  const chosen = new Set<string>();
  for (const thing of input.thingItems()) {
    const kind = thing.values.kind;
    if (!DRAWN_KINDS.has(kind) || lotsOf(thing).length === 0) continue;
    // Every day it has is before the year it could be kept from (a year sorts before its days).
    const last = thing.values.lastHeardOf;
    if (last !== undefined && heardText(last) < completedFrom.slice(0, 4)) continue;
    const r = ctx.read(keyOf(thing.about));
    if (r === null) continue;
    const recent = daysOf(r).some((d) => d >= from && d <= recordDate);
    const completion = completionOf(r, input.cityCounts().get(r.key));
    const completedLate =
      completion !== undefined && completion >= completedFrom && completion < from;
    if (!recent && !completedLate) continue;
    if (
      kind === 'planning-case' &&
      !((figureOf(r, 'application-filed', 'homesAppliedFor') ?? 0) > 0)
    )
      continue;
    chosen.add(r.key);
  }
  // The rest of each oneBuilding group.
  for (const key of [...chosen]) {
    const r = ctx.read(key)!;
    if (r.kind !== 'alteration') continue;
    for (const other of ctx.groupOf(r))
      if (!chosen.has(other) && (ctx.read(other)?.lots.length ?? 0) > 0) chosen.add(other);
  }
  // A building finished before `from` that a selected building or demolition on its lot follows.
  const lots = new Set<string>();
  for (const key of chosen) {
    const r = ctx.read(key)!;
    if (isNewBuilding(r) || r.kind === 'demolition') for (const lot of r.lots) lots.add(lot);
  }
  for (const lot of [...lots].sort(cmp))
    for (const key of standingBefore(input, lot, from))
      if (!chosen.has(key) && (ctx.read(key)?.lots.length ?? 0) > 0) chosen.add(key);
  return [...chosen].sort(cmp).map(subjectOf);
}

/** Buildings on a lot delivered before `from` and not removed by a demolition completed before it. */
function standingBefore(input: HistoryInput, lot: string, from: DayText): string[] {
  const site = input.siteHistory(lot);
  if (!site) return [];
  type Entry = { key: string; kind: string; events: { event: string; when: { day?: string } }[] };
  const order = JSON.parse(site.values.order ?? '[]') as Entry[];
  const dayOf = (e: Entry, event: string) => e.events.find((x) => x.event === event)?.when.day;
  const removed = order
    .filter((e) => e.kind === 'demolition')
    .map((e) => dayOf(e, 'permit-completed'))
    .filter((d): d is string => d !== undefined && d < from);
  return order
    .filter((e) => e.kind === 'building')
    .filter((e) => {
      const delivered = dayOf(e, 'first-certificate') ?? dayOf(e, 'permit-completed');
      return delivered !== undefined && delivered < from && !removed.some((d) => d > delivered);
    })
    .map((e) => e.key);
}

const DOCUMENT_EVENTS: Record<string, DocumentEvent['stated']> = {
  'ground-broken-stated': 'ground-broken',
  'pause-stated': 'paused',
  'resumed-stated': 'resumed'
};
const IMAGE_EVENTS = new Set<string>([
  'old-building-gone',
  'site-cleared',
  'work-seen',
  'structure-seen',
  'work-stopped',
  'work-resumed',
  'finished-seen'
]);

/** A homes figure for the file: the history's value, null when it holds none. */
const homesFigure = (value: number | null): number | null =>
  value === null ? null : Math.max(0, Math.round(value));

/** How far the storeys must exceed the homes for the two to be read as keyed the wrong way round. */
const SWAP_GAP = 10;

function base(r: Read, project: string): Pick<Thing, 'id' | 'project' | 'lots' | 'ended'> {
  const out: Pick<Thing, 'id' | 'project' | 'lots' | 'ended'> = {
    id: r.key,
    project,
    lots: r.lots
  };
  const how = r.summary.thing.values.endedHow;
  if (how) out.ended = { how, day: eventDay(r.events.get('ended')) ?? null };
  return out;
}

function newBuilding(input: HistoryInput, ctx: Context, r: Read, project: string): NewBuilding {
  const filedAs = r.kind === 'building' ? 'building' : 'alteration';
  const city = input.cityCounts().get(r.key);
  const before =
    filedAs === 'alteration' ? homesFigure(figureOf(r, 'permit-issued', 'homesBefore')) : null;
  const after =
    filedAs === 'alteration' ? homesFigure(figureOf(r, 'permit-issued', 'homesAfter')) : null;
  let homesPermitted =
    filedAs === 'building' ? homesFigure(figureOf(r, 'permit-issued', 'homesPermitted')) : null;
  let homes =
    filedAs === 'building'
      ? homesPermitted
      : after === null || after - (before ?? 0) < 0
        ? null
        : after - (before ?? 0);
  let stories = homesFigure(figureOf(r, 'permit-issued', 'stories'));
  // Homes and storeys keyed the wrong way round: the list's net is the permit's storeys, and the
  // permit's homes are fewer by SWAP_GAP or more (rulings of 17 December 2026).
  if (
    city !== undefined &&
    homes !== null &&
    stories !== null &&
    city.netHomes === stories &&
    stories - homes >= SWAP_GAP
  ) {
    [homes, stories] = [stories, homes];
    if (filedAs === 'building') homesPermitted = homes;
  }
  const certificateDay = certificateDayOf(r, city);
  // A certificate the history gives no homes figure is left out, never written as 0 (none today).
  const certificates = r.summary.events
    .filter((e) => e.values.event === 'certificate')
    .flatMap((e) => {
      const figure = r.summary.figures.find(
        (f) => f.values.eventId === e.id && f.values.figure === 'homes'
      );
      const homes = figure ? homesFigure(figure.figures.value) : null;
      const recorded = eventDay(e);
      const day = recorded === undefined ? null : certificateDay(recorded);
      if (homes === null || (recorded !== undefined && day === null)) return [];
      return [{ day, homes }];
    })
    .sort((x, y) => cmp(x.day ?? '', y.day ?? ''));
  const away = ctx.elsewhere.has(r.key);
  const images: ImageEvent[] = [];
  const documents: DocumentEvent[] = [];
  if (!away)
    for (const item of input.imageryOfThing(subjectOf(r.key))) {
      const event = item.values.event;
      const by = recordedOf(item.rawWhen ?? '');
      if (by === null) continue;
      if (event in DOCUMENT_EVENTS) documents.push({ stated: DOCUMENT_EVENTS[event], by });
      else if (IMAGE_EVENTS.has(event)) {
        const image: ImageEvent = {
          event: event as ImageEvent['event'],
          after: item.values.after ? recordedOf(item.values.after) : null,
          by
        };
        if (item.values.noWorkSeenBefore === 'true') image.noWorkSeenBefore = true;
        images.push(image);
      }
    }
  const imageRead =
    !away &&
    input.imagerySites().some((s) => (s.values.buildings ?? '').split(',').includes(r.key));
  const out: NewBuilding = {
    ...base(r, project),
    kind: 'building',
    filedAs,
    homes,
    stories,
    certificates,
    images,
    documents,
    imageRead,
    homesPermitted
  };
  const days: [keyof NewBuilding, string][] = [
    ['filed', 'permit-filed'],
    ['issued', 'permit-issued'],
    ['authorised', 'authorised'],
    ['workBegan', 'work-began'],
    ['finalCertificate', 'final-certificate']
  ];
  for (const [field, event] of days) {
    const day = eventDay(r.events.get(event));
    if (day) (out as unknown as Record<string, unknown>)[field] = day;
  }
  const delivered = deliveredOf(r, city);
  if (delivered) out.delivered = delivered;
  const group = ctx.groupOf(r).filter((k) => k !== r.key);
  if (group.length > 0) out.oneBuilding = group;
  if (city) out.city = city;
  if (filedAs === 'alteration') {
    out.before = before;
    out.after = after;
  }
  return out;
}

/** An alteration as an alteration: its homes before and after, completed and issued days. */
function ordinaryAlteration(r: Read, project: string, city: CityCount | undefined): Alteration {
  const out: Alteration = {
    ...base(r, project),
    kind: 'alteration',
    before: homesFigure(figureOf(r, 'permit-issued', 'homesBefore')),
    after: homesFigure(figureOf(r, 'permit-issued', 'homesAfter'))
  };
  const completed =
    eventDay(r.events.get('permit-completed')) ?? eventDay(r.events.get('first-certificate'));
  if (completed) out.completed = completed;
  const issued = eventDay(r.events.get('permit-issued'));
  if (issued) out.issued = issued;
  if (city) out.city = city;
  return out;
}

/** One thing of the record; null for a thing the page does not draw or with no lot today. */
export function toThing(input: HistoryInput, s: Subject): Thing | null {
  const ctx = contextOf(input);
  const r = ctx.read(keyOf(s));
  if (r === null || r.lots.length === 0 || !DRAWN_KINDS.has(r.kind)) return null;
  const project = input.projectOfThing(s) ?? r.key;
  const city = input.cityCounts().get(r.key);
  if (isNewBuilding(r) || ctx.groupOf(r).length > 0) return newBuilding(input, ctx, r, project);
  if (r.kind === 'alteration') return ordinaryAlteration(r, project, city);
  if (r.kind === 'demolition') {
    const out: Demolition = {
      ...base(r, project),
      kind: 'demolition',
      homesRemoved: homesFigure(figureOf(r, 'permit-completed', 'homesRemoved'))
    };
    const issued = eventDay(r.events.get('permit-issued'));
    if (issued) out.issued = issued;
    const completed = eventDay(r.events.get('permit-completed'));
    if (completed) out.completed = completed;
    if (city) out.city = city;
    return out;
  }
  const homesAppliedFor = homesFigure(figureOf(r, 'application-filed', 'homesAppliedFor'));
  if (homesAppliedFor === null || homesAppliedFor <= 0) return null;
  const out: PlanningCase = {
    ...base(r, project),
    kind: 'case',
    homesAppliedFor,
    events: [...new Set(daysOf(r))].sort(cmp)
  };
  const filed = eventDay(r.events.get('application-filed'));
  if (filed) out.filed = filed;
  const approved = eventDay(r.events.get('entitlement-approved'));
  if (approved) out.approved = approved;
  return out;
}

const KIND_ORDER: Record<Thing['kind'], number> = {
  building: 0,
  demolition: 1,
  alteration: 2,
  case: 3
};

/** A street type as the City's permits write it, by any form the sources use. */
const STREET_TYPES: Record<string, string> = {
  ST: 'St',
  STREET: 'St',
  AV: 'Av',
  AVE: 'Av',
  AVENUE: 'Av',
  BL: 'Blvd',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WY: 'Wy',
  WAY: 'Wy',
  DR: 'Dr',
  DRIVE: 'Dr',
  TR: 'Tr',
  TER: 'Tr',
  TERRACE: 'Tr',
  RD: 'Rd',
  ROAD: 'Rd',
  PL: 'Pl',
  PLACE: 'Pl',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  CR: 'Cr',
  CIR: 'Cr',
  CIRCLE: 'Cr',
  HY: 'Hy',
  HWY: 'Hy',
  HIGHWAY: 'Hy',
  PZ: 'Pz',
  PLAZA: 'Pz',
  AL: 'Al',
  ALY: 'Al',
  ALLEY: 'Al',
  PK: 'Pk'
};

/** The name a project goes by when no address is recorded for it or its lots. */
export const NO_ADDRESS = 'Address not recorded';

/**
 * An address in the one format the panel's title and Find an address use: no city, State or ZIP;
 * no zero-padded ordinals ("7th", never "07th"); plain case as the City's permits write it, with
 * their street types ("St", "Av", "Blvd"); a range kept, one of a single number written once. The
 * city goes only after a comma or at the end ("San Francisco Golf Club Rd" is a street). Null for
 * an address with no street: no word of two letters ("0 V", "1210"), or the placeholder "Situs To
 * Be Assigned". A street type followed by "of" names the street ("Avenue of the Palms"); a Mc name
 * takes its capitals whatever the source's case ("McAllister St"); words with a digit, as units
 * are, stay as written (ruling R75).
 */
export function projectNameOf(address: string): string | null {
  if (/\bSITUS\s+TO\s+BE\s+ASSIGNED\b/i.test(address)) return null;
  let text = address
    .trim()
    .replace(/\s+941\d{2}(-?\d{4})?$/, '')
    .replace(/,?\s*\bCA\b\s*$/i, '')
    .replace(/(,\s*|\s+)SAN FRANCISCO\s*$/i, '')
    .replace(/,\s*SAN FRANCISCO\b.*$/i, '')
    .replace(/\b0+(\d+(?:st|nd|rd|th))\b/gi, '$1')
    .replace(/^(\d+[A-Z]?)\s*-\s*\1\b/i, '$1')
    .trim();
  const shouting = !/[a-z]/.test(text);
  const words = text.split(/\s+/);
  const typeAt = words.findLastIndex(
    (w, i) =>
      i > 0 && STREET_TYPES[w.toUpperCase()] !== undefined && words[i + 1]?.toUpperCase() !== 'OF'
  );
  const ofAt = words.findIndex((w, i) => i > 1 && w.toUpperCase() === 'OF');
  text = words
    .map((w, i) => {
      if (i === typeAt) return STREET_TYPES[w.toUpperCase()];
      if (ofAt > 0 && (i === ofAt || (i === ofAt + 1 && w.toUpperCase() === 'THE')))
        return w.toLowerCase();
      if (/^mc[a-z]{2,}$/i.test(w))
        return 'Mc' + w.charAt(2).toUpperCase() + w.slice(3).toLowerCase();
      if (!shouting) return w;
      if (/^\d+(st|nd|rd|th)$/i.test(w)) return w.toLowerCase();
      if (/^\d/.test(w)) return w;
      return w.charAt(0) + w.slice(1).toLowerCase();
    })
    .join(' ');
  return /[A-Za-z]{2}/.test(text) ? text : null;
}

/**
 * Each lot's address, from the things of the drawn kinds on it in the whole record (not only the
 * file's): the first by key that has one with a street.
 */
function lotAddressesOf(input: HistoryInput): Map<string, string> {
  const out = new Map<string, string>();
  const things = [...input.thingItems()].sort((a, b) => cmp(keyOf(a.about), keyOf(b.about)));
  for (const thing of things) {
    const lots = lotsOf(thing);
    if (!DRAWN_KINDS.has(thing.values.kind) || lots.length === 0) continue;
    const address = input.addressOf(keyOf(thing.about));
    if (address && projectNameOf(address))
      for (const lot of lots) if (!out.has(lot)) out.set(lot, address);
  }
  return out;
}

/**
 * A project's name: its things' first address (buildings, then demolitions, alterations, cases),
 * else its lots' (`lotAddressesOf`), else NO_ADDRESS; in the one format (`projectNameOf`).
 */
function nameOf(
  input: HistoryInput,
  id: string,
  things: Thing[],
  lotAddresses: () => Map<string, string>
): string {
  const ordered = [...things].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || cmp(a.id, b.id)
  );
  const named = (address: string | null | undefined) => (address ? projectNameOf(address) : null);
  for (const t of ordered) {
    const name = named(input.addressOf(t.id));
    if (name) return name;
  }
  const own = named(input.addressOf(id));
  if (own) return own;
  // An id that carries an address ("building:590Minnesota") keeps it before the lot's (R75).
  for (const t of ordered) {
    const carried = /^[a-z]+:(\d+)([A-Z][A-Za-z]+)$/.exec(t.id);
    if (carried) return named(`${carried[1]} ${carried[2].replace(/(?<=[a-z])(?=[A-Z])/g, ' ')}`)!;
  }
  for (const t of ordered)
    for (const lot of t.lots) {
      const name = named(lotAddresses().get(lot));
      if (name) return name;
    }
  return NO_ADDRESS;
}

/**
 * Each lot's clearing seen in images, from the imagery sites: the first old-building-gone and the
 * first site-cleared of the whole site (an event that names no building), on each of the site's
 * lots the record holds, except a lot a building standing elsewhere is on (it takes none of its
 * site's lot events).
 */
function lotFactsOf(input: HistoryInput, ctx: Context, recordLots: Set<string>): LotFacts[] {
  const facts = new Map<string, LotFacts>();
  for (const site of input.imagerySites()) {
    const away = new Set(
      (JSON.parse(site.values.elsewhere ?? '[]') as { building: string }[]).flatMap(
        (e) => ctx.read(e.building)?.lots ?? []
      )
    );
    const when = new Map(
      (JSON.parse(site.values.order ?? '[]') as { claim: string; when: string | null }[]).map(
        (o) => [o.claim, o.when]
      )
    );
    const events = JSON.parse(site.values.events ?? '[]') as {
      event: string;
      by: string;
      buildings: string[] | null;
    }[];
    for (const e of events) {
      if (e.buildings !== null) continue;
      const field =
        e.event === 'old-building-gone'
          ? 'oldBuildingGone'
          : e.event === 'site-cleared'
            ? 'cleared'
            : null;
      const by = field ? recordedOf(when.get(e.by) ?? '') : null;
      if (field === null || by === null) continue;
      for (const lot of (site.values.lots ?? '').split(',')) {
        if (!recordLots.has(lot) || away.has(lot)) continue;
        const f = facts.get(lot) ?? { lot };
        if (f[field] === undefined) f[field] = by;
        facts.set(lot, f);
      }
    }
  }
  return [...facts.values()].sort((a, b) => cmp(a.lot, b.lot));
}

/**
 * One building across projects (ruling of 17 December 2026): an alteration drawn new that shares a
 * lot with, and gives the same homes as, a building drawn new in another project is that building.
 * Joins carry through each other and through each project's own groups. Every permit of a joined
 * building goes to its main permit's project (`mainPermitOf`: the new-construction permit, else the
 * earliest filed) and names the others as its group; a project left with nothing is dropped. A
 * project named after a permit that left it, still holding other things, keeps no id of a thing
 * elsewhere: its things go with the permit where they share its lots, else it takes the id of its
 * first remaining thing; where that is already a project's id, the build refuses, naming both.
 */
function joinTwins(byProject: Map<string, Thing[]>): void {
  const buildings = [...byProject.values()]
    .flat()
    .filter((t): t is NewBuilding => t.kind === 'building');
  const parent = new Map(buildings.map((b) => [b.id, b.id]));
  const root = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  const join = (a: string, b: string) => {
    const [x, y] = [root(a), root(b)];
    if (x !== y) parent.set(x < y ? y : x, x < y ? x : y);
  };
  for (const b of buildings) for (const other of b.oneBuilding ?? []) join(b.id, other);
  const onLot = new Map<string, NewBuilding[]>();
  for (const b of buildings)
    for (const lot of b.lots) onLot.set(lot, [...(onLot.get(lot) ?? []), b]);
  for (const a of buildings) {
    if (a.filedAs !== 'alteration' || a.homes === null) continue;
    for (const lot of a.lots)
      for (const b of onLot.get(lot)!)
        if (b.project !== a.project && b.homes === a.homes) join(a.id, b.id);
  }
  const groups = new Map<string, NewBuilding[]>();
  for (const b of buildings) groups.set(root(b.id), [...(groups.get(root(b.id)) ?? []), b]);
  for (const group of groups.values()) {
    if (new Set(group.map((b) => b.project)).size < 2) continue;
    const target = mainPermitOf(group).project;
    for (const b of group) {
      if (b.project !== target) {
        const source = b.project;
        const from = byProject.get(source)!;
        from.splice(from.indexOf(b), 1);
        byProject.get(target)!.push(b);
        b.project = target;
        if (from.length === 0) byProject.delete(source);
        else if (source === b.id) {
          byProject.delete(source);
          const lots = new Set(b.lots);
          if (from.every((t) => t.lots.some((lot) => lots.has(lot)))) {
            for (const t of from) t.project = target;
            byProject.get(target)!.push(...from);
          } else {
            const renamed = [...from].sort((x, y) => cmp(x.id, y.id))[0].id;
            if (byProject.has(renamed))
              throw new Error(
                `history record: project ${source} would be renamed ${renamed}, already a project's id`
              );
            for (const t of from) t.project = renamed;
            byProject.set(renamed, from);
          }
        }
      }
      b.oneBuilding = group
        .map((g) => g.id)
        .filter((id) => id !== b.id)
        .sort(cmp);
    }
  }
}

/**
 * Which alterations drawn new are buildings (ruling of 17 December 2026, round 2): a group of them
 * with no new-construction permit, delivered on or before the City's list's last completion day,
 * and none of whose permits the list names, is ordinary alterations: filed as alterations, not
 * drawn, not counted (835 Market St's addition, 255 Fremont St's signs). One not delivered, or
 * delivered after that day, is a building: a list of completions cannot name it yet.
 */
function ordinaryAlterations(input: HistoryInput, ctx: Context, byProject: Map<string, Thing[]>) {
  const listDays = [...input.cityCounts().values()].map((c) => c.day).sort(cmp);
  const lastListDay = listDays.at(-1);
  if (lastListDay === undefined) return;
  for (const [project, things] of byProject) {
    const done = new Set<string>();
    for (const t of things) {
      if (t.kind !== 'building' || done.has(t.id)) continue;
      const ids = new Set([t.id, ...(t.oneBuilding ?? [])]);
      const group = things.filter((b): b is NewBuilding => b.kind === 'building' && ids.has(b.id));
      for (const b of group) done.add(b.id);
      if (group.some((b) => b.filedAs === 'building' || b.city)) continue;
      const delivered =
        mainPermitOf(group).delivered ??
        group
          .map((b) => b.delivered)
          .filter((d) => d !== undefined)
          .sort(cmp)[0];
      if (delivered === undefined || delivered > lastListDay) continue;
      for (const b of group)
        things[things.indexOf(b)] = ordinaryAlteration(ctx.read(b.id)!, project, undefined);
    }
  }
}

/**
 * Refuses a record where a project's id is the id of a thing in another project (a press on the
 * page would reach the wrong project), or where a thing is in two projects; names both ids.
 */
export function checkProjectIds(projects: Project[]): void {
  const projectOf = new Map<string, string>();
  for (const p of projects)
    for (const t of p.things) {
      const had = projectOf.get(t.id);
      if (had !== undefined)
        throw new Error(`history record: ${t.id} is in two projects, ${had} and ${p.id}`);
      projectOf.set(t.id, p.id);
    }
  for (const p of projects) {
    const holder = projectOf.get(p.id);
    if (holder !== undefined && holder !== p.id)
      throw new Error(`history record: project ${p.id} is the id of a thing in project ${holder}`);
  }
}

/** The record part: every selected thing in its project, projects by id, and the lots' facts. */
export function buildRecord(input: HistoryInput, recordDate: DayText): HistoryRecord {
  const ctx = contextOf(input);
  const byProject = new Map<string, Thing[]>();
  for (const s of selectThings(input, RULER_START, recordDate)) {
    const t = toThing(input, s);
    if (t === null) continue;
    const list = byProject.get(t.project) ?? [];
    list.push(t);
    byProject.set(t.project, list);
  }
  // A oneBuilding name points only at buildings of the project the record holds.
  for (const things of byProject.values()) {
    const held = new Set(things.filter((t) => t.kind === 'building').map((t) => t.id));
    for (const t of things)
      if (t.kind === 'building' && t.oneBuilding) {
        const kept = t.oneBuilding.filter((id) => held.has(id));
        if (kept.length > 0) t.oneBuilding = kept;
        else delete t.oneBuilding;
      }
  }
  joinTwins(byProject);
  ordinaryAlterations(input, ctx, byProject);
  let lotAddresses: Map<string, string> | null = null;
  const projects: Project[] = [...byProject]
    .sort(([a], [b]) => cmp(a, b))
    .map(([id, things]) => ({
      id,
      name: nameOf(input, id, things, () => (lotAddresses ??= lotAddressesOf(input))),
      bucket: panelBucketOf(id),
      things: things.sort((a, b) => cmp(a.id, b.id))
    }));
  checkProjectIds(projects);
  const recordLots = new Set(projects.flatMap((p) => p.things.flatMap((t) => t.lots)));
  return {
    form: HISTORY_FORM,
    recordDate,
    rulerStart: RULER_START,
    source: input.keys(),
    projects,
    lots: lotFactsOf(input, ctx, recordLots)
  };
}

// The committed history as an input.

/** Every item of a folder's buckets, read once. */
function folderItems(dir: string, files: FileEntry[]): DerivedItem[] {
  return files.flatMap((f) => readBucket(dir, f) as DerivedItem[]);
}

const PLANNING_ADDRESS_SOURCES = ['datasf-planning-projects', 'datasf-planning-records'];
const PERMIT_ADDRESS_SOURCES = [
  'datasf-permits-newcon',
  'datasf-permits-named',
  'datasf-permits-demolition',
  'datasf-permits-unit-change',
  'datasf-permits-cited'
];
/** Sources whose claims carry links, titles or quotes the panel shows. */
const PANEL_CLAIM_SOURCES = [
  'hand-imagery',
  'hand-site-documents',
  'hand-outside-permits',
  'hand-partner-checks'
];

/**
 * Addresses by thing key, as the grouping reads them (`reference/group/things.ts`): a Planning
 * source's address (the smallest claim id), else a permit row's street address (the primary row
 * first, then the smallest claim id).
 */
function addressesOf(dataDir: string): Map<string, string> {
  const planning = new Map<string, { id: string; text: string }>();
  const permit = new Map<string, { id: string; primary: boolean; text: string }>();
  for (const c of allClaims(dataDir, {
    sources: [...PLANNING_ADDRESS_SOURCES, ...PERMIT_ADDRESS_SOURCES]
  })) {
    const key = keyOf(c.about);
    const v = c.values;
    if (v.address && PLANNING_ADDRESS_SOURCES.includes(c.row.source)) {
      const had = planning.get(key);
      if (!had || c.id < had.id) planning.set(key, { id: c.id, text: v.address });
    }
    if (v.streetName || v.streetNumber) {
      const text = [v.streetNumber, v.streetName, v.streetSuffix].filter(Boolean).join(' ');
      const row = { id: c.id, primary: v.primaryAddress === 'Y', text };
      const had = permit.get(key);
      if (!had || (row.primary && !had.primary) || (row.primary === had.primary && row.id < had.id))
        permit.set(key, row);
    }
  }
  const out = new Map<string, string>();
  for (const [key, row] of permit) out.set(key, row.text);
  for (const [key, row] of planning) out.set(key, row.text);
  return out;
}

/**
 * The committed history under `dataDir` (reference/data) as an input. It reads the buckets the
 * history manifests name, each once, and finds items by subject as `reference/history/read.ts`
 * does (that module scans a bucket for each item it is asked for, which over every thing is too
 * slow); the City's list and the panel's claims come from the evidence.
 */
export function historyInputOf(
  dataDir: string,
  repoRoot = join(dataDir, '..', '..')
): HistoryInput {
  const things = readThingsManifest(dataDir);
  const projects = readProjectsManifest(dataDir);
  const folder = (f: keyof typeof things.files) =>
    folderItems(join(thingsDir(dataDir), f), things.files[f] ?? []);
  const bySubject = (items: DerivedItem[]) => {
    const out = new Map<string, DerivedItem[]>();
    for (const i of items) {
      const k = keyOf(i.about);
      const list = out.get(k);
      if (list) list.push(i);
      else out.set(k, [i]);
    }
    return out;
  };
  const thingItems = folder('things');
  const thingById = new Map(thingItems.map((i) => [i.id, i]));
  const events = bySubject(folder('events'));
  const figures = bySubject(folder('figures'));
  const sites = new Map(folder('sites').map((i) => [i.id, i]));
  const imagerySites = folder('imagery-sites');
  const imageryEvents = bySubject(folder('imagery-events'));
  const projectItems = new Map(
    folderItems(join(projectsDir(dataDir), 'projects'), projects.files.projects).map((i) => [
      i.id,
      i
    ])
  );
  const members = new Map(
    folderItems(join(projectsDir(dataDir), 'members'), projects.files.members).map((i) => [
      i.id,
      i.link?.id ?? null
    ])
  );
  const labels = new Map(
    (
      JSON.parse(readFileSync(join(repoRoot, 'reference', 'sources.json'), 'utf8')) as {
        sources: { id: string; label: string }[];
      }
    ).sources.map((s) => [s.id, s.label])
  );
  let addresses: Map<string, string> | null = null;
  let claims: Map<string, Claim> | null = null;
  let city: Map<string, CityCount> | null = null;
  return {
    thingItems: () => thingItems,
    thingHistory: (s) => {
      const thing = thingById.get(`thing#${keyOf(s)}`);
      if (!thing) return null;
      return { thing, events: events.get(keyOf(s)) ?? [], figures: figures.get(keyOf(s)) ?? [] };
    },
    projectHistory: (project) => projectItems.get(`history#${project}`) ?? null,
    siteHistory: (lot) => sites.get(`site#${lot}`) ?? null,
    imagerySites: () => imagerySites,
    imageryOfThing: (s) =>
      [...(imageryEvents.get(keyOf(s)) ?? [])].sort(
        (a, b) => cmp(a.rawWhen ?? '', b.rawWhen ?? '') || cmp(a.id, b.id)
      ),
    projectOfThing: (s) => members.get(`history-member#${keyOf(s)}`) ?? null,
    addressOf: (key) => (addresses ??= addressesOf(dataDir)).get(key) ?? null,
    claim: (id) =>
      (claims ??= new Map(
        [...allClaims(dataDir, { sources: PANEL_CLAIM_SOURCES })].map((c) => [c.id, c])
      )).get(id) ?? null,
    sourceLabel: (source) => labels.get(source) ?? source,
    keys: () => ({ thingsKey: things.key, projectsKey: projects.key }),
    cityCounts: () =>
      (city ??= cityCountsOf(allClaims(dataDir, { sources: ['datasf-housing-production'] })))
  };
}

/** The record's date of the committed evidence under `dataDir`. */
export const committedRecordDate = (dataDir: string): DayText =>
  recordDateOf(readEvidenceManifest(dataDir));
