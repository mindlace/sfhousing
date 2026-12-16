import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject, When } from '../lib/claim';
import type { EventsResult, ResolvedEvent } from './events';
import type { FiguresResult } from './figures';
import type { HeldClaim, ThingClaims } from './gather';
import type { HistoryEvent, HistoryKind } from './kinds';
import type { LotOf } from './lot-hows';
import { atOrAbove } from './new-structure';
import {
  UNUSED_REASONS,
  matches,
  type EventRow,
  type HistoryRules,
  type UnusedReason
} from './rules';

export type ThingState = 'open' | 'ended' | 'delivered';
export interface ThingEntry {
  key: string;
  subject: Subject;
  kind: HistoryKind;
  /** Today's, sorted, once each. */
  lots: string[];
  /** As written. */
  unmatchedLots: string[];
  state: ThingState;
  endedHow: string | null;
  /** The contradictions row id. */
  contradicted: string | null;
  firstHeardOf: { event: string; when: When } | null;
  lastHeardOf: { event: string; when: When } | null;
  /** Values the claims state: permittedBy, route (sb35, ab2162, housingSustainabilityDist), tenure. */
  values: Record<string, string>;
  /** Claim ids, sorted. */
  unused: Map<UnusedReason, string[]>;
  /**
   * Provenance for the thing item, not use: the claims it rests on (its lot links, the claims of
   * its values, a stated ending with no day); when there are none, a claim an event or figure
   * uses, else the first claim. A claim here may also be listed unused (an unresolved thing's).
   * Whether a claim is used is read from the events, the figures and `unused`, never from this.
   */
  from: string[];
}

/** The values a claim may state about the thing itself. */
const STATED_VALUES = ['permittedBy', 'sb35', 'ab2162', 'housingSustainabilityDist', 'tenure'];
/** Events that state a delivery: a certificate or the permit's completed day. */
const DELIVERY_EVENTS: readonly HistoryEvent[] = [
  'certificate',
  'first-certificate',
  'final-certificate',
  'permit-completed'
];
/** A Planning case's own events that end it; a case that is only closed is not ended. */
const CASE_ENDINGS: readonly HistoryEvent[] = ['withdrawn', 'cancelled', 'disapproved'];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Orders days and years on one line; a day sorts before a year of the same year. */
const orderKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-12-31z`);

function heardOf(events: ResolvedEvent[]): {
  first: ThingEntry['firstHeardOf'];
  last: ThingEntry['lastHeardOf'];
} {
  if (events.length === 0) return { first: null, last: null };
  const sorted = [...events].sort(
    (a, b) => cmp(orderKey(a.when), orderKey(b.when)) || cmp(a.id, b.id)
  );
  const pick = (e: ResolvedEvent) => ({ event: e.event, when: e.when });
  return { first: pick(sorted[0]), last: pick(sorted[sorted.length - 1]) };
}

/** The thing's own state: how it ended (a stated ending only), whether it was delivered, whether the two disagree. */
function stateOf(
  kind: HistoryKind,
  rules: HistoryRules,
  events: ResolvedEvent[],
  undated: string | null
): { state: ThingState; endedHow: string | null; contradicted: string | null } {
  let endedHow: string | null = null;
  if (kind === 'planning-case') {
    const endings = events
      .filter((e) => CASE_ENDINGS.includes(e.event))
      .sort((a, b) => cmp(orderKey(b.when), orderKey(a.when)) || cmp(a.event, b.event));
    endedHow = endings[0]?.event ?? null;
  } else {
    endedHow = events.find((e) => e.event === 'ended')?.how ?? null;
  }
  endedHow ??= undated;
  const delivered = events.some((e) => DELIVERY_EVENTS.includes(e.event));
  if (endedHow === null)
    return { state: delivered ? 'delivered' : 'open', endedHow, contradicted: null };
  const row = rules.contradictions.rows.find(
    (r) =>
      r.endings.includes(endedHow!) &&
      r.against.some((name) => events.some((e) => e.event === name))
  );
  if (row) return { state: row.wins, endedHow, contradicted: row.id };
  return { state: 'ended', endedHow, contradicted: null };
}

/**
 * A stated ending that no event carries because it states no day: a claim of the same source and
 * of the values an ending row of the table reads (its event and field are not read, since a status
 * with no day is a different claim of the same source). The first ending row, then the claim id,
 * decides; the event stays absent.
 */
function undatedEnding(
  kind: HistoryKind,
  rules: HistoryRules,
  claims: HeldClaim[]
): { how: string; claim: string } | null {
  const rows = rules.events.rows.filter(
    (r: EventRow) =>
      r.kind === kind &&
      (r.event === 'ended' || (kind === 'planning-case' && CASE_ENDINGS.includes(r.event)))
  );
  for (const row of rows)
    for (const c of claims) {
      if (c.when || c.implausible) continue;
      const stated = row.speaks.some(
        (m) => m.source === c.source && matches({ ...m, event: c.event, field: c.field }, c)
      );
      if (!stated) continue;
      const how = row.event === 'ended' ? (row.how ? c.values[row.how] : undefined) : row.event;
      if (how) return { how, claim: c.id };
    }
  return null;
}

export function thingEntry(o: {
  t: ThingClaims;
  kind: HistoryKind;
  rules: HistoryRules;
  events: ResolvedEvent[];
  figures: FiguresResult;
  eventsResult: EventsResult;
  lots: ReadonlyMap<string, LotOf>;
}): ThingEntry {
  const { t, kind, rules, events, figures, eventsResult, lots } = o;
  const unresolved = kind === 'unresolved';

  // The claims the item rests on: its lot links and the claims that state its values.
  const lotIds = new Set<string>();
  const basis = new Set<string>();
  const stated = new Map<string, Set<string>>();
  if (!unresolved)
    for (const c of t.claims) {
      if (c.event === 'link' && c.link?.type === 'lot') {
        lotIds.add(c.link.id);
        basis.add(c.id);
      }
      for (const name of STATED_VALUES) {
        const v = c.values[name];
        if (!v) continue;
        stated.set(name, (stated.get(name) ?? new Set()).add(v));
        basis.add(c.id);
      }
    }
  const datedEnding = events.some(
    (e) => e.event === 'ended' || (kind === 'planning-case' && CASE_ENDINGS.includes(e.event))
  );
  const undated = unresolved || datedEnding ? null : undatedEnding(kind, rules, t.claims);
  if (undated) basis.add(undated.claim);
  const today = new Set<string>();
  const unmatched = new Set<string>();
  for (const id of lotIds) {
    const m = lots.get(id);
    if (!m)
      throw new CannotRun(
        `lot ${id} of ${t.key} is not in the lots mapping: run npx tsx reference/cli.ts lots`
      );
    if (m.how === 'unmatched') unmatched.add(id);
    else today.add(m.current);
  }
  const values: Record<string, string> = {};
  for (const name of STATED_VALUES) {
    const v = stated.get(name);
    if (v) values[name] = [...v].sort(cmp).join(',');
  }

  // Used anywhere is used; the rest are listed once, by the first reason that holds.
  const used = new Set<string>([...eventsResult.used, ...figures.used, ...basis]);
  const unused = new Map<UnusedReason, string[]>();
  for (const c of t.claims) {
    if (used.has(c.id) && !unresolved) continue;
    const reason: UnusedReason = unresolved
      ? 'not-a-thing-resolved'
      : (eventsResult.unused.get(c.id) ??
        (figures.notHomes.has(c.id)
          ? 'not-homes'
          : c.implausible
            ? c.implausible.endsWith('/placeholder')
              ? 'placeholder'
              : 'cannot-be-right'
            : 'speaks-to-no-event'));
    unused.set(reason, [...(unused.get(reason) ?? []), c.id]);
  }
  for (const ids of unused.values()) ids.sort(cmp);

  const listed = new Set([...unused.values()].flat());
  const from =
    basis.size > 0
      ? [...basis].sort(cmp)
      : [t.claims.find((c) => used.has(c.id) && !listed.has(c.id))?.id ?? t.claims[0]?.id].filter(
          (id): id is string => id !== undefined
        );

  const { first, last } = heardOf(events);
  return {
    key: t.key,
    subject: t.subject,
    kind,
    lots: [...today].sort(cmp),
    unmatchedLots: [...unmatched].sort(cmp),
    ...stateOf(kind, rules, events, undated?.how ?? null),
    firstHeardOf: first,
    lastHeardOf: last,
    values,
    unused: new Map(UNUSED_REASONS.filter((r) => unused.has(r)).map((r) => [r, unused.get(r)!])),
    from
  };
}

/** 'yes' when the chance is at or above the bar, compared in millionths; 'no' while it is null. */
export function newStructureOf(chance: number, bar: number | null): 'yes' | 'no' {
  return bar !== null && atOrAbove(chance, bar) ? 'yes' : 'no';
}

/** What decided an asked alteration's newStructure: its hand reading, or the chance at the bar. */
export type NewStructureBy = 'hand-read' | 'bar';

/**
 * An asked alteration's thing item: `newStructureChance`, Jev's chance as written, where there is
 * an answer; `newStructure`, a hand-read yes or no where there is one (unsure does not count),
 * else the chance at the table's bar; and `newStructureBy`, which of the two decided it. With
 * neither an answer nor a hand-read yes or no it gets none: absent is not "no".
 */
export function markNewStructure(
  item: DerivedItem,
  chance: number | null,
  bar: number | null,
  handRead?: 'yes' | 'no' | 'unsure'
): void {
  if (chance !== null) item.values.newStructureChance = String(chance);
  let by: NewStructureBy;
  if (handRead === 'yes' || handRead === 'no') {
    item.values.newStructure = handRead;
    by = 'hand-read';
  } else if (chance !== null) {
    item.values.newStructure = newStructureOf(chance, bar);
    by = 'bar';
  } else return;
  item.values.newStructureBy = by;
}
