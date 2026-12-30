import type { Claim, DerivedItem, When } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import { traceImagery } from './imagery-trace';
import type { LeftOut } from './figures';
import { ofFloorArea, traceProjectSpace } from './space-trace';
import type { ThingSummary } from './summary';
import {
  matches,
  type EventRow,
  type FigureRow,
  type HistoryRules,
  type UnusedReason
} from './rules';
import { yearOf } from './support';
import { unexplainedKind, WHY, type Unexplained, type UnexplainedKind } from './unexplained';

export { unexplainedKind, WHY, type Unexplained, type UnexplainedKind } from './unexplained';

export interface TraceResult {
  things: number;
  items: number;
  claims: number;
  /** Claims some event, figure or stated value of the thing uses. */
  used: number;
  unused: Record<UnusedReason, number>;
  unexplained: Unexplained[];
  unexplainedByKind: Record<UnexplainedKind, number>;
  itemsByRule: Record<string, number>;
  /** (claim, figure) pairs left out as not homes. */
  leftOutFigures: number;
}

const UNUSED_PREFIX = 'unused.';
const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));
const sameWhen = (a: When | null, b: When | null): boolean =>
  a === null || b === null ? a === b : whenText(a) === whenText(b) && 'day' in a === 'day' in b;

/** An object's entries in key order, as text: two objects of the same entries give the same. */
const canonical = (o: object): string =>
  JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** The `claimed` list of an item: a list of objects, or null when absent or not one. */
function claimedList(item: DerivedItem): Record<string, unknown>[] | null {
  const text = item.values.claimed;
  if (text === undefined) return null;
  try {
    const list = JSON.parse(text) as unknown;
    return Array.isArray(list) && list.every((e) => typeof e === 'object' && e !== null)
      ? (list as Record<string, unknown>[])
      : null;
  } catch {
    return null;
  }
}

interface ThingTrace {
  unexplained: Unexplained[];
  claims: number;
  used: number;
  unused: Map<string, number>;
}

interface Tables {
  events: Map<string, EventRow>;
  figures: Map<string, FigureRow>;
}
const tablesOf = new WeakMap<HistoryRules, Tables>();
/** The rows of the events and figures tables, by `<kind>/<event>` and `<kind>/<event>/<figure>`. */
function tables(rules: HistoryRules): Tables {
  let t = tablesOf.get(rules);
  if (!t) {
    t = {
      events: new Map(rules.events.rows.map((r) => [`${r.kind}/${r.event}`, r])),
      figures: new Map(rules.figures.rows.map((r) => [`${r.kind}/${r.event}/${r.figure}`, r]))
    };
    tablesOf.set(rules, t);
  }
  return t;
}

/** Whether the claim speaks to the events row, as the events table reads it (inspections on site). */
function speaksTo(row: EventRow, c: HeldClaim, rules: HistoryRules): boolean {
  if (!row.speaks.some((m) => matches(m, c))) return false;
  if (!row.onSite) return true;
  return (
    rules.inspections.codes[c.values.code ?? '']?.onSite === true &&
    rules.inspections.visitResults.includes(c.values.result ?? '')
  );
}

/** The index of the first speaker of the events row that reads the claim, or -1. */
const rankIn = (row: EventRow, c: HeldClaim): number => row.speaks.findIndex((m) => matches(m, c));

/**
 * Whether the claim, read first by a fallback speaker of the row, stands aside: another plausible
 * claim of the thing with a day or a year speaks to the row through a speaker ranked before it
 * that is no fallback. Re-read from the table and the claims, never from the resolver.
 */
function standsAside(row: EventRow, c: HeldClaim, t: ThingClaims, rules: HistoryRules): boolean {
  const rank = rankIn(row, c);
  if (rank < 0 || row.speaks[rank].fallback !== true) return false;
  return t.claims.some((other) => {
    if (other.implausible || other.when === null || !speaksTo(row, other, rules)) return false;
    const otherRank = rankIn(row, other);
    return otherRank < rank && row.speaks[otherRank].fallback !== true;
  });
}

function traceOne(t: ThingClaims, items: DerivedItem[], rules: HistoryRules): ThingTrace {
  const out: Unexplained[] = [];
  const fault = (item: string | null, claim: string | null, why: string): void => {
    out.push({ thing: t.key, item, claim, why });
  };
  const byId = new Map(t.claims.map((c) => [c.id, c]));
  const reasons = new Set<string>(rules.unused.reasons.map((r) => r.id));
  const thingItem = items.find((i) => i.event === 'history-thing') ?? null;
  const unused = new Map<string, number>();
  if (!thingItem) {
    // Nothing lists the claims, so each would be reported too; the missing item is the fault.
    fault(null, null, WHY.noThingItem);
    return { unexplained: out, claims: t.claims.length, used: 0, unused };
  }
  const own: DerivedItem = thingItem;
  const kind = own.values.kind;
  const { events: eventRows, figures: figureRows } = tables(rules);

  const listedBy = new Map<string, string[]>();
  for (const [name, text] of Object.entries(own.values)) {
    if (!name.startsWith(UNUSED_PREFIX)) continue;
    const reason = name.slice(UNUSED_PREFIX.length);
    const ids = JSON.parse(text) as string[];
    if (!reasons.has(reason)) for (const id of ids) fault(own.id, id, WHY.reasonUnknown);
    else unused.set(reason, (unused.get(reason) ?? 0) + ids.length);
    for (const id of ids) {
      if (!byId.has(id)) fault(own.id, id, WHY.listedUnknown);
      listedBy.set(id, [...(listedBy.get(id) ?? []), reason]);
    }
  }

  const eventById = new Map(items.filter((i) => i.event === 'history-event').map((i) => [i.id, i]));
  const usedByItems = new Set<string>();
  /** The claims in the from of any event item of a row, by the row's rule id. */
  const fromByRow = new Map<string, Set<string>>();
  for (const item of items) {
    const isEvent = item.event === 'history-event';
    const isFigure = item.event === 'history-figure';
    if (ofFloorArea(item)) {
      // `traceSpace` reads these again; here they only account for the claims they use.
      for (const id of item.from) if (byId.has(id)) usedByItems.add(id);
      continue;
    }
    for (const id of item.from) if (!byId.has(id)) fault(item.id, id, WHY.fromUnknown);
    if (!isEvent && !isFigure) continue;
    for (const id of item.from) usedByItems.add(id);
    if (isEvent) {
      const set = fromByRow.get(item.rule.id) ?? new Set<string>();
      for (const id of item.from) set.add(id);
      fromByRow.set(item.rule.id, set);
    }
    // What each claim of the from says, re-read from the claim: an event's day or year (neither
    // for an undated claim), a figure's value under the name the figures row reads it by.
    const claimed = claimedList(item);
    if (claimed === null || claimed.length !== item.from.length)
      fault(item.id, null, WHY.claimedDiffers);
    else {
      const figureRow = isFigure
        ? figureRows.get(item.rule.id.slice('history/figures/'.length))
        : undefined;
      item.from.forEach((id, i) => {
        const c = byId.get(id);
        if (!c) return;
        let expected: object;
        if (isEvent) expected = { claim: id, ...(c.when ?? {}) };
        else {
          const speaker = figureRow?.speaks.find((m) => matches(m, c));
          expected = { claim: id, value: speaker ? c.figures[speaker.figure] : null };
        }
        if (canonical(claimed[i]) !== canonical(expected))
          fault(
            item.id,
            typeof claimed[i].claim === 'string' ? claimed[i].claim : id,
            WHY.claimedDiffers
          );
      });
    }
    const picked = item.values.picked;
    const claim = byId.get(picked);
    if (!claim) {
      fault(item.id, picked ?? null, WHY.pickedNotClaim);
      continue;
    }
    if (!item.from.includes(picked)) fault(item.id, picked, WHY.pickedNotInFrom);
    if (isEvent) {
      if (!sameWhen(item.when, claim.when)) fault(item.id, picked, WHY.dayNotPicked);
      const row = eventRows.get(`${kind}/${item.values.event}`);
      if (row && !row.each && !row.groupBy)
        for (const c of t.claims) {
          if (c.implausible || !speaksTo(row, c, rules)) continue;
          const aside = standsAside(row, c, t, rules);
          if (aside && item.from.includes(c.id)) fault(item.id, c.id, WHY.fallbackInFrom);
          else if (!aside && !item.from.includes(c.id))
            if (!listedBy.get(c.id)?.includes('before-coverage'))
              fault(item.id, c.id, WHY.speakerNotInFrom);
        }
      // A day picked from a fallback speaker says it stands in; no other event but the ended
      // event, whose how is the status, says anything.
      if (row && !row.how) {
        const rank = rankIn(row, claim);
        const standsIn = rank >= 0 && row.speaks[rank].fallback === true;
        const how = standsIn ? `${row.speaks[rank].event} day standing in` : undefined;
        if (item.values.how !== how) fault(item.id, picked, WHY.standInHow);
      }
    } else {
      // The rule id reads history/figures/<kind>/<event>/<figure>; the speaker that reads the
      // picked claim gives the figure under its own name.
      const row = figureRows.get(item.rule.id.slice('history/figures/'.length));
      const speaker = row?.speaks.find((m) => matches(m, claim));
      if (!speaker || claim.figures[speaker.figure] !== item.figures.value)
        fault(item.id, picked, WHY.valueNotPicked);
      const eventId = item.values.eventId;
      const event = eventId === undefined ? undefined : eventById.get(eventId);
      const expected: When | null =
        eventId !== undefined
          ? (event?.when ?? null)
          : item.values.event === 'reported' && claim.when
            ? { year: yearOf(claim.when) }
            : null;
      if (eventId !== undefined && !event) fault(item.id, eventId, WHY.fromUnknown);
      else if (!sameWhen(item.when, expected)) fault(item.id, picked, WHY.figureWhenNotEvent);
    }
  }
  // A row of one event per certificate or year: its claims are in some event of the row.
  for (const [ruleId, set] of fromByRow) {
    const row = eventRows.get(ruleId.slice('history/events/'.length));
    if (!row || (!row.each && !row.groupBy)) continue;
    for (const c of t.claims)
      if (!c.implausible && c.when && speaksTo(row, c, rules) && !set.has(c.id))
        if (!listedBy.get(c.id)?.includes('before-coverage'))
          fault(null, c.id, WHY.speakerNotInFrom);
  }
  // A claim listed before coverage speaks to an on-site row of a thing whose first issued (else
  // filed) day is before the day the inspections' record begins.
  const coverageDay = (names: string[]): string | null => {
    const days = rules.events.rows
      .filter((r) => r.kind === kind && names.includes(r.event))
      .flatMap((r) => t.claims.filter((c) => !c.implausible && speaksTo(r, c, rules)))
      .flatMap((c) => (c.when && 'day' in c.when ? [c.when.day] : []))
      .sort();
    return days[0] ?? null;
  };
  let began: string | null | undefined;
  for (const [id, why] of listedBy) {
    const c = byId.get(id);
    if (!c || !why.includes('before-coverage')) continue;
    began ??= coverageDay(['permit-issued', 'authorised']) ?? coverageDay(['permit-filed']);
    const onSite = rules.events.rows.some(
      (r) => r.kind === kind && r.onSite && speaksTo(r, c, rules)
    );
    if (c.implausible || !onSite || began === null || began >= rules.inspections.coverageFrom)
      fault(own.id, id, WHY.coverageUnfounded);
  }
  // A claim listed as a fallback not needed stands aside at some row of the thing's kind.
  for (const [id, why] of listedBy) {
    const c = byId.get(id);
    if (!c || !why.includes('fallback-not-needed')) continue;
    const aside = rules.events.rows.some(
      (r) => r.kind === kind && !c.implausible && standsAside(r, c, t, rules)
    );
    if (!aside) fault(own.id, id, WHY.fallbackUnfounded);
  }
  // A claim listed as speaking to no event matches no row of the thing's kind.
  for (const [id, why] of listedBy) {
    const c = byId.get(id);
    if (!c || !why.includes('speaks-to-no-event')) continue;
    const eventRow = rules.events.rows.find((r) => r.kind === kind && speaksTo(r, c, rules));
    const figureRow = rules.figures.rows.find(
      (r) =>
        r.kind === kind && r.speaks.some((m) => matches(m, c) && c.figures[m.figure] !== undefined)
    );
    if (eventRow || figureRow) fault(own.id, id, WHY.listedButSpeaks);
  }

  // The thing item's from is provenance: it counts as use only for a claim not listed unused.
  const stated = new Set<string>(own.from);
  let used = 0;
  for (const c of t.claims) {
    const listed = listedBy.get(c.id);
    const byItem = usedByItems.has(c.id);
    if (listed && listed.length > 1) fault(own.id, c.id, WHY.listedTwice);
    if (byItem && listed) fault(own.id, c.id, WHY.both);
    else if (!byItem && !listed && !stated.has(c.id)) fault(null, c.id, WHY.neither);
    if (!listed && (byItem || stated.has(c.id))) used++;
  }
  return { unexplained: out, claims: t.claims.length, used, unused };
}

/**
 * One thing: each event item's day equals its picked claim's and the pick is in its from; each
 * figure item's value is a figure of its picked claim; every id in a from is a claim of the thing;
 * every claim is used (in an event or figure from, or in the thing item's from and not listed) or
 * in exactly one unused list, never both; every unused reason is in the closed list. Reads the
 * items and the held claims, never the resolver.
 */
export function traceThing(
  t: ThingClaims,
  items: DerivedItem[],
  rules: HistoryRules
): Unexplained[] {
  return traceOne(t, items, rules).unexplained;
}

const subjectText = (item: DerivedItem): string => `${item.about.type}:${item.about.id}`;

const sumOf = (parts: number[]): number | null =>
  parts.length === 0 ? null : parts.reduce((x, y) => x + y, 0);
const firstFigure = (s: ThingSummary, name: string, event?: string): DerivedItem | undefined =>
  s.figures.find(
    (f) => f.values.figure === name && (event === undefined || f.values.event === event)
  );
const valueOf = (f: DerivedItem | undefined): number[] => (f ? [f.figures.value] : []);

/**
 * The homes of a building's certificates: for each `certificate` event the building has, the
 * homes figure that names it by `eventId`; summed over the events, each event once; and the
 * homes figure of certificates no event dates (no `eventId`), which are real units and count
 * too, though in no year. The first and final certificate events are views of these, never
 * added. When no certificate carries a homes figure, the first certificate's homes figure if the
 * claim it picked is the State's row: the State's report is another way of measuring, read for
 * delivered homes only where the City's certificates give none, never added to them.
 */
function deliveredOf(s: ThingSummary): number[] {
  const homesByEvent = new Map<string, number>();
  const undated: number[] = [];
  for (const f of s.figures)
    if (f.values.figure === 'homes' && f.values.event === 'certificate') {
      if (f.values.eventId) homesByEvent.set(f.values.eventId, f.figures.value);
      else undated.push(f.figures.value);
    }
  const own = s.events
    .filter((e) => e.values.event === 'certificate' && homesByEvent.has(e.id))
    .map((e) => homesByEvent.get(e.id)!);
  if (own.length + undated.length > 0) return [...own, ...undated];
  return s.figures
    .filter(
      (f) =>
        f.values.figure === 'homes' &&
        f.values.event === 'first-certificate' &&
        f.values.picked?.startsWith('hcd-apr-table-a2#')
    )
    .slice(0, 1)
    .map((f) => f.figures.value);
}

/** What each homes line of a project must be, summed again from the member figure items. */
function expectedLines(members: ThingSummary[]): Map<string, number> {
  const of = (...kinds: string[]) => members.filter((s) => kinds.includes(s.thing.values.kind));
  const lines: [string, number | null][] = [
    [
      'homesEntitled',
      sumOf(of('planning-case').flatMap((s) => valueOf(firstFigure(s, 'homesEntitled'))))
    ],
    [
      'homesPermitted',
      sumOf(of('building').flatMap((s) => valueOf(firstFigure(s, 'homesPermitted'))))
    ],
    ['homesDelivered', sumOf(of('building').flatMap(deliveredOf))],
    [
      'homesAltered',
      sumOf(
        of('alteration').flatMap((s) => {
          const before = firstFigure(s, 'homesBefore');
          const after = firstFigure(s, 'homesAfter');
          return before && after ? [after.figures.value - before.figures.value] : [];
        })
      )
    ],
    [
      'homesRemoved',
      sumOf(of('demolition').flatMap((s) => valueOf(firstFigure(s, 'homesRemoved'))))
    ],
    [
      'netHomesCompletedHousingProduction',
      sumOf(
        of('building', 'alteration').flatMap((s) =>
          valueOf(firstFigure(s, 'netHomesHousingProduction'))
        )
      )
    ]
  ];
  const out = new Map(lines.filter((l): l is [string, number] => l[1] !== null));
  const entitled = out.get('homesEntitled');
  const permitted = out.get('homesPermitted');
  if (entitled !== undefined && permitted !== undefined)
    out.set('entitledLessPermitted', entitled - permitted);
  return out;
}

/**
 * A project item: its from names thing items that exist; its first and last heard of each equal
 * a resolved day of a member it names (`<by>` is a member: `thing#<by>` is in its from); every
 * homes line equals the sum of the member figure items it reads, is present exactly when one is
 * behind it, and names no line the table does not; its floor area is its cases'
 * (`traceProjectSpace`).
 */
export function traceProject(
  item: DerivedItem,
  things: ReadonlyMap<string, ThingSummary>
): Unexplained[] {
  const out: Unexplained[] = [];
  const thing = subjectText(item);
  const members: ThingSummary[] = [];
  const memberKeys = new Set<string>();
  for (const id of item.from) {
    const key = id.startsWith('thing#') ? id.slice('thing#'.length) : null;
    const member = key === null ? undefined : things.get(key);
    if (key === null || member?.thing.id !== id)
      out.push({ thing, item: item.id, claim: id, why: WHY.fromUnknown });
    else {
      members.push(member);
      memberKeys.add(key);
    }
  }
  for (const name of ['firstHeardOf', 'lastHeardOf']) {
    const text = item.values[name];
    if (text === undefined) continue;
    const space = text.lastIndexOf(' ');
    const event = text.slice(0, space);
    const day = text.slice(space + 1);
    const by = item.values[`${name}By`] ?? '';
    const member = memberKeys.has(by) ? things.get(by) : undefined;
    const found = member?.events.some(
      (e) => e.values.event === event && e.when !== null && whenText(e.when) === day
    );
    if (!found) out.push({ thing, item: item.id, claim: null, why: WHY.heardNotMember });
  }
  const expected = expectedLines(members);
  for (const [name, value] of Object.entries(item.figures)) {
    const want = expected.get(name);
    if (want === undefined)
      out.push({ thing, item: item.id, claim: name, why: WHY.lineNoMemberFigure });
    else if (want !== value)
      out.push({ thing, item: item.id, claim: name, why: WHY.lineValueDiffers });
  }
  for (const name of expected.keys())
    if (item.figures[name] === undefined)
      out.push({ thing, item: item.id, claim: name, why: WHY.lineAbsent });
  if (item.values.oneBuilding !== expectedOneBuilding(members))
    out.push({ thing, item: item.id, claim: 'oneBuilding', why: WHY.oneBuildingDiffers });
  out.push(...traceProjectSpace(item, thing, members));
  return out;
}

/**
 * A project's buildings put up by alterations, re-read from the members: the members drawn as a
 * new structure, gathered into buildings by growing each from one member through every member of
 * the same homes that shares a lot with one already in it. Its lot is the smallest lot of all its
 * members' lists, else the smallest in two of them, else (a single permit) its smallest. Entries
 * by lot then homes, permits sorted. Undefined when there are none.
 */
function expectedOneBuilding(members: ThingSummary[]): string | undefined {
  const left = members
    .filter((s) => s.thing.values.newStructure === 'yes')
    .map((s) => ({
      permit: s.thing.about.id,
      lots: new Set((s.thing.values.lots ?? '').split(',').filter((l) => l !== '')),
      homes:
        (firstFigure(s, 'homesAfter')?.figures.value ?? 0) -
        (firstFigure(s, 'homesBefore')?.figures.value ?? 0)
    }));
  if (left.length === 0) return undefined;
  const list: { lot: string; homes: number; permits: string[] }[] = [];
  while (left.length > 0) {
    const building = [left.shift()!];
    for (let grew = true; grew;) {
      grew = false;
      for (let i = left.length - 1; i >= 0; i--) {
        const m = left[i];
        const touches = building.some(
          (b) => b.homes === m.homes && [...m.lots].some((l) => b.lots.has(l))
        );
        if (touches) {
          building.push(m);
          left.splice(i, 1);
          grew = true;
        }
      }
    }
    const count = new Map<string, number>();
    for (const b of building) for (const l of b.lots) count.set(l, (count.get(l) ?? 0) + 1);
    const lots = [...count.keys()].sort();
    const lot =
      lots.find((l) => count.get(l) === building.length) ??
      lots.find((l) => count.get(l)! >= 2) ??
      lots[0] ??
      '';
    list.push({ lot, homes: building[0].homes, permits: building.map((b) => b.permit).sort() });
  }
  list.sort((a, b) => (a.lot < b.lot ? -1 : a.lot > b.lot ? 1 : a.homes - b.homes));
  return JSON.stringify(list);
}

/** A day before a year of the same year, as one line of text. */
const placeKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-12-31z`);

/**
 * Where the thing stands in its lot's order, re-read from its own event items: a demolition by its
 * permit-completed day; a building by its work-began day, else its authorised day; else, either,
 * by its earliest event of any name. Null when it has no dated event.
 */
function placeOf(s: ThingSummary | undefined): string | null {
  if (!s) return null;
  const earliest = (names: string[] | null): string | null =>
    s.events
      .filter((e) => e.when !== null && (names === null || names.includes(e.values.event)))
      .map((e) => placeKey(e.when!))
      .sort()[0] ?? null;
  const steps: string[][] =
    s.thing.values.kind === 'demolition'
      ? [['permit-completed']]
      : s.thing.values.kind === 'building'
        ? [['work-began'], ['authorised']]
        : [];
  for (const names of steps) {
    const found = earliest(names);
    if (found !== null) return found;
  }
  return earliest(null);
}

/**
 * A site item: each event its order names exists as an event item of that id, with the same event
 * name, day and support, and is in the from, as is each thing item the order names. Its things
 * follow what happened on the lot, re-read from each thing's event items (`placeOf`): ties by key,
 * a thing with no dated event last. The first thing out of that order is named.
 */
export function traceSite(
  item: DerivedItem,
  events: ReadonlyMap<string, DerivedItem>,
  things: ReadonlyMap<string, ThingSummary>
): Unexplained[] {
  const out: Unexplained[] = [];
  const thing = subjectText(item);
  const inFrom = new Set(item.from);
  const order = JSON.parse(item.values.order ?? '[]') as {
    key: string;
    events: { id: string; event: string; when: When; support: string }[];
  }[];
  for (const t of order) {
    if (!inFrom.has(`thing#${t.key}`))
      out.push({ thing, item: item.id, claim: `thing#${t.key}`, why: WHY.siteNotInFrom });
    for (const e of t.events) {
      if (!inFrom.has(e.id))
        out.push({ thing, item: item.id, claim: e.id, why: WHY.siteNotInFrom });
      const held = events.get(e.id);
      if (!held) out.push({ thing, item: item.id, claim: e.id, why: WHY.siteEventMissing });
      else if (
        held.values.event !== e.event ||
        held.values.support !== e.support ||
        !sameWhen(held.when, e.when)
      )
        out.push({ thing, item: item.id, claim: e.id, why: WHY.siteEventDiffers });
    }
  }
  const placed = order.map((t) => ({ key: t.key, place: placeOf(things.get(t.key)) }));
  const outOfOrder = placed.findIndex((b, i) => {
    if (i === 0) return false;
    const a = placed[i - 1];
    if (a.place === b.place) return a.key > b.key;
    if (a.place === null) return true;
    if (b.place === null) return false;
    return a.place > b.place;
  });
  if (outOfOrder > 0)
    out.push({
      thing,
      item: item.id,
      claim: `thing#${placed[outOfOrder].key}`,
      why: WHY.siteOutOfOrder
    });
  return out;
}

/** 'yes' when a chance is at or above the bar, in millionths; 'no' with no bar. */
const drawnAt = (chance: number, bar: number | null): 'yes' | 'no' =>
  bar !== null && Math.round(chance * 1e6) >= Math.round(bar * 1e6) ? 'yes' : 'no';

/**
 * A thing item's newStructure: with an answer, its chance is the answer's, as written, and with
 * none it has no chance. A hand-read yes or no is its newStructure, by `hand-read`; else, with an
 * answer, the chance at the bar, by `bar`; with neither, it carries no newStructure.
 */
function traceNewStructure(
  key: string,
  item: DerivedItem,
  o: NewStructureTrace | undefined
): Unexplained[] {
  const answer = o?.answers.get(key);
  const hand = o?.hand?.get(key);
  const { newStructure, newStructureChance, newStructureBy } = item.values;
  const chanceSound = answer
    ? newStructureChance === String(answer.figures.newStructure)
    : newStructureChance === undefined;
  const decidedSound =
    hand === 'yes' || hand === 'no'
      ? newStructure === hand && newStructureBy === 'hand-read'
      : answer
        ? newStructure === drawnAt(answer.figures.newStructure, o!.bar) && newStructureBy === 'bar'
        : newStructure === undefined && newStructureBy === undefined;
  return chanceSound && decidedSound
    ? []
    : [{ thing: key, item: item.id, claim: null, why: WHY.newStructureDiffers }];
}

/**
 * The stored answer of each asked alteration that has one, by thing key, the bar, and the hand
 * reading of each asked alteration that has one.
 */
interface NewStructureTrace {
  answers: ReadonlyMap<string, DerivedItem>;
  bar: number | null;
  hand?: ReadonlyMap<string, 'yes' | 'no' | 'unsure'>;
}

/**
 * The whole record. `things` yields each thing with its items; every row is kept until the end,
 * since the project and site traces read the member items and the event items; `upper` is the items above the things (sites, projects, members), whose from must name
 * a claim or an item that exists and must not lead back to the item itself. `imagery` is the
 * imagery claims with the site and image event items made of them, traced by `traceImagery`;
 * its items are counted, its claims are not among the things'. `space` is what `traceSpace` found
 * and the items it read that no row of `things` holds, which are counted. Reads only.
 */
export function traceRecord(o: {
  things: Iterable<{ t: ThingClaims; items: DerivedItem[] }>;
  upper: DerivedItem[];
  rules: HistoryRules;
  leftOutFigures?: LeftOut;
  newStructure?: NewStructureTrace;
  imagery?: { claims: Claim[]; siteItems: DerivedItem[]; eventItems: DerivedItem[] };
  space?: { items: DerivedItem[]; unexplained: Unexplained[] };
}): TraceResult {
  const { rules } = o;
  const unexplained: Unexplained[] = [];
  const unused = Object.fromEntries(rules.unused.reasons.map((r) => [r.id, 0])) as Record<
    UnusedReason,
    number
  >;
  const itemsByRule: Record<string, number> = {};
  const claimIds = new Set<string>();
  const itemIds = new Set<string>();
  let things = 0;
  let items = 0;
  let claims = 0;
  let used = 0;
  const count = (item: DerivedItem): void => {
    itemsByRule[item.rule.id] = (itemsByRule[item.rule.id] ?? 0) + 1;
    itemIds.add(item.id);
    items++;
  };
  const kept: { t: ThingClaims; items: DerivedItem[] }[] = [];
  for (const row of o.things) {
    const { t, items: its } = row;
    kept.push(row);
    things++;
    const r = traceOne(t, its, rules);
    unexplained.push(...r.unexplained);
    claims += r.claims;
    used += r.used;
    for (const [reason, n] of r.unused) unused[reason as UnusedReason] += n;
    for (const c of t.claims) claimIds.add(c.id);
    for (const item of its) count(item);
    const own = its.find((i) => i.event === 'history-thing');
    if (own) unexplained.push(...traceNewStructure(t.key, own, o.newStructure));
  }

  const summaryOf = new Map<string, ThingSummary>();
  const eventItems = new Map<string, DerivedItem>();
  for (const { t, items: its } of kept) {
    const thingItem = its.find((i) => i.event === 'history-thing');
    if (!thingItem) continue;
    const events = its.filter((i) => i.event === 'history-event');
    for (const e of events) eventItems.set(e.id, e);
    summaryOf.set(t.key, {
      thing: thingItem,
      events,
      figures: its.filter((i) => i.event === 'history-figure')
    });
  }
  for (const item of o.upper) {
    if (item.event === 'history-project') unexplained.push(...traceProject(item, summaryOf));
    if (item.event === 'history-site') unexplained.push(...traceSite(item, eventItems, summaryOf));
  }
  const upperFrom = new Map<string, string[]>();
  for (const item of o.upper) {
    count(item);
    upperFrom.set(item.id, item.from);
  }
  for (const item of o.upper)
    for (const id of item.from)
      if (!claimIds.has(id) && !itemIds.has(id))
        unexplained.push({
          thing: subjectText(item),
          item: item.id,
          claim: id,
          why: WHY.fromUnknown
        });
  // A cycle among the upper items: depth-first, a back edge to an item still open.
  const state = new Map<string, 1 | 2>();
  const aboutOf = new Map(o.upper.map((i) => [i.id, subjectText(i)]));
  for (const start of upperFrom.keys()) {
    if (state.has(start)) continue;
    const stack: { id: string; next: number }[] = [{ id: start, next: 0 }];
    state.set(start, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const from = upperFrom.get(top.id)!;
      if (top.next >= from.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const id = from[top.next++];
      if (!upperFrom.has(id)) continue;
      const seen = state.get(id);
      if (seen === 1)
        unexplained.push({ thing: aboutOf.get(id)!, item: id, claim: null, why: WHY.cycle });
      else if (seen === undefined) {
        state.set(id, 1);
        stack.push({ id, next: 0 });
      }
    }
  }

  if (o.imagery) {
    unexplained.push(...traceImagery(o.imagery));
    for (const item of [...o.imagery.siteItems, ...o.imagery.eventItems]) count(item);
  }

  if (o.space) {
    unexplained.push(...o.space.unexplained);
    for (const item of o.space.items) count(item);
  }

  if (unexplained.length === 0) {
    const listed = Object.values(unused).reduce((x, y) => x + y, 0);
    if (used + listed !== claims)
      throw new Error(`the trace counts ${used} used and ${listed} unused of ${claims} claims`);
  }
  const unexplainedByKind = Object.fromEntries(
    (Object.keys(WHY) as UnexplainedKind[]).map((k) => [k, 0])
  ) as Record<UnexplainedKind, number>;
  for (const u of unexplained) unexplainedByKind[unexplainedKind(u.why)]++;
  let leftOutFigures = 0;
  for (const figures of o.leftOutFigures?.values() ?? []) leftOutFigures += figures.size;
  return {
    things,
    items,
    claims,
    used,
    unused,
    unexplained,
    unexplainedByKind,
    itemsByRule,
    leftOutFigures
  };
}
