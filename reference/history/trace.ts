import type { DerivedItem, When } from '../lib/claim';
import type { ThingClaims } from './gather';
import type { LeftOut } from './figures';
import type { ThingSummary } from './projects';
import type { HistoryRules, UnusedReason } from './rules';

/** One thing or item the trace cannot account for. `item` and `claim` are null when none applies. */
export interface Unexplained {
  thing: string;
  item: string | null;
  claim: string | null;
  why: string;
}

/** Each kind of fault and the words it is reported in; a kind is counted by its name here. */
export const WHY = {
  dayNotPicked: "the day is not the picked claim's",
  valueNotPicked: "the value is not a figure of the picked claim's",
  pickedNotInFrom: 'the picked claim is not in the from',
  pickedNotClaim: 'the picked claim is not a claim of the thing',
  fromUnknown: 'a from names an id that is neither a claim nor an item',
  neither: 'the claim is neither used nor listed unused',
  both: 'the claim is both used and listed unused',
  listedTwice: 'the claim is listed unused under two reasons',
  listedUnknown: 'a list of unused claims names an id that is not a claim of the thing',
  reasonUnknown: 'an unused reason is not in the closed list',
  noThingItem: 'the thing has no thing item',
  heardNotMember: "a heard of is no member's resolved day",
  cycle: 'the froms lead back to the item'
} as const;
export type UnexplainedKind = keyof typeof WHY;

const KIND_OF_WHY = new Map<string, UnexplainedKind>(
  (Object.keys(WHY) as UnexplainedKind[]).map((k) => [WHY[k], k])
);
/** The kind of fault a report line is, by its words. */
export function unexplainedKind(why: string): UnexplainedKind {
  const kind = KIND_OF_WHY.get(why);
  if (!kind) throw new Error(`not a reason the trace gives: ${why}`);
  return kind;
}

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

interface ThingTrace {
  unexplained: Unexplained[];
  claims: number;
  used: number;
  unused: Map<string, number>;
}

function traceOne(t: ThingClaims, items: DerivedItem[], rules: HistoryRules): ThingTrace {
  const out: Unexplained[] = [];
  const fault = (item: string | null, claim: string | null, why: string): void => {
    out.push({ thing: t.key, item, claim, why });
  };
  const byId = new Map(t.claims.map((c) => [c.id, c]));
  const reasons = new Set<string>(rules.unused.reasons.map((r) => r.id));
  const usedByItems = new Set<string>();
  let thingItem: DerivedItem | null = null;

  for (const item of items) {
    const isEvent = item.event === 'history-event';
    const isFigure = item.event === 'history-figure';
    if (item.event === 'history-thing') thingItem = item;
    for (const id of item.from) if (!byId.has(id)) fault(item.id, id, WHY.fromUnknown);
    if (!isEvent && !isFigure) continue;
    for (const id of item.from) usedByItems.add(id);
    const picked = item.values.picked;
    const claim = byId.get(picked);
    if (!claim) {
      fault(item.id, picked ?? null, WHY.pickedNotClaim);
      continue;
    }
    if (!item.from.includes(picked)) fault(item.id, picked, WHY.pickedNotInFrom);
    if (isEvent && !sameWhen(item.when, claim.when)) fault(item.id, picked, WHY.dayNotPicked);
    if (isFigure && !Object.values(claim.figures).includes(item.figures.value))
      fault(item.id, picked, WHY.valueNotPicked);
  }

  const listedBy = new Map<string, string[]>();
  const unused = new Map<string, number>();
  if (!thingItem) {
    // Nothing lists the claims, so each would be reported too; the missing item is the fault.
    fault(null, null, WHY.noThingItem);
    return { unexplained: out, claims: t.claims.length, used: 0, unused };
  }
  const own: DerivedItem = thingItem;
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

/**
 * A project item: its first and last heard of each equal a resolved day of the member it names;
 * its from names thing items that exist.
 */
export function traceProject(
  item: DerivedItem,
  things: ReadonlyMap<string, ThingSummary>
): Unexplained[] {
  const out: Unexplained[] = [];
  const thing = subjectText(item);
  for (const id of item.from) {
    const key = id.startsWith('thing#') ? id.slice('thing#'.length) : null;
    if (key === null || things.get(key)?.thing.id !== id)
      out.push({ thing, item: item.id, claim: id, why: WHY.fromUnknown });
  }
  for (const name of ['firstHeardOf', 'lastHeardOf']) {
    const text = item.values[name];
    if (text === undefined) continue;
    const space = text.lastIndexOf(' ');
    const event = text.slice(0, space);
    const day = text.slice(space + 1);
    const member = things.get(item.values[`${name}By`] ?? '');
    const found = member?.events.some(
      (e) => e.values.event === event && e.when !== null && whenText(e.when) === day
    );
    if (!found) out.push({ thing, item: item.id, claim: null, why: WHY.heardNotMember });
  }
  return out;
}

/**
 * The whole record. `things` yields each thing with its items (a generator keeps one thing in
 * memory); `upper` is the items above the things (sites, projects, members), whose from must name
 * a claim or an item that exists and must not lead back to the item itself. Reads only.
 */
export function traceRecord(o: {
  things: Iterable<{ t: ThingClaims; items: DerivedItem[] }>;
  upper: DerivedItem[];
  rules: HistoryRules;
  leftOutFigures?: LeftOut;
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
  for (const { t, items: its } of o.things) {
    things++;
    const r = traceOne(t, its, rules);
    unexplained.push(...r.unexplained);
    claims += r.claims;
    used += r.used;
    for (const [reason, n] of r.unused) unused[reason as UnusedReason] += n;
    for (const c of t.claims) claimIds.add(c.id);
    for (const item of its) count(item);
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
