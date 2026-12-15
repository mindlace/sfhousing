import type { Measure, When } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import type { HistoryEvent, HistoryKind } from './kinds';
import { matches, type EventRow, type HistoryRules, type UnusedReason } from './rules';
import { supportOf, yearOf, type Candidate, type Support } from './support';

export interface ResolvedEvent {
  /** `event#<key>:<event>`; a certificate adds its day and document, a reported year its year. */
  id: string;
  thing: string;
  event: HistoryEvent;
  when: When;
  picked: string;
  support: Support;
  /** Sorted, once each. */
  measures: Measure[];
  /** Every speaking claim, picked first, then by id. */
  from: string[];
  /** For each claim in `from`, in its order, the day or year it claims; neither when it has none. */
  claimed: ClaimedWhen[];
  /** history/events/<kind>/<event> */
  rule: { id: string; version: number };
  /**
   * The ended event: the status the picked claim states. An event picked from a fallback speaker:
   * `<the speaker's claim event> day standing in` (the issued day standing in at authorised).
   */
  how: string | null;
}
/** What one claim of an event's from says: its day or year, or neither. */
export type ClaimedWhen = { claim: string; day?: string; year?: number };
export const claimedWhen = (id: string, w: When | null): ClaimedWhen =>
  w === null ? { claim: id } : 'day' in w ? { claim: id, day: w.day } : { claim: id, year: w.year };

export interface EventsResult {
  events: ResolvedEvent[];
  /** Claims that speak to an event (in some from); a claim in the froms of two events is here once. */
  used: Set<string>;
  /**
   * Claims set aside with a reason by this step: placeholder, cannot-be-right, before-coverage,
   * fallback-not-needed. A claim set aside by one row may be used by another (the issued day set
   * aside at authorised speaks to permit issued); a claim used anywhere is used.
   */
  unused: Map<string, UnusedReason>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const whenKey = (w: When): string => ('day' in w ? w.day : String(w.year));
/** Orders days and years on one line; a day sorts before a year of the same year. */
const orderKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-12-31z`);

const figuresKey = (c: HeldClaim): string =>
  JSON.stringify(Object.entries(c.figures).sort(([a], [b]) => cmp(a, b)));

function setAsideReason(claim: HeldClaim): UnusedReason {
  return claim.implausible?.endsWith('/placeholder') ? 'placeholder' : 'cannot-be-right';
}

interface Speaker {
  claim: HeldClaim;
  /** The index of the first of the row's matches that reads the claim. */
  rank: number;
  /** Whether that match is a fallback speaker. */
  fallback: boolean;
}

function speakers(row: EventRow, claims: HeldClaim[], rules: HistoryRules): Speaker[] {
  const out: Speaker[] = [];
  for (const claim of claims) {
    const rank = row.speaks.findIndex((m) => matches(m, claim));
    if (rank < 0) continue;
    if (row.onSite) {
      const code = rules.inspections.codes[claim.values.code ?? ''];
      if (!code?.onSite) continue;
      if (!rules.inspections.visitResults.includes(claim.values.result ?? '')) continue;
    }
    out.push({ claim, rank, fallback: row.speaks[rank].fallback === true });
  }
  return out;
}

/**
 * The plausible speaking claims split in two: a fallback speaker's claim stands aside when a
 * speaker ranked before it that is not a fallback reads a dated claim (a day or a year). A
 * speaker after the fallbacks (the State's permit day) never makes them stand aside.
 */
function standAside(speaking: Speaker[]): { speaking: Speaker[]; aside: Speaker[] } {
  const dated = speaking.filter((s) => !s.fallback && s.claim.when).map((s) => s.rank);
  const first = dated.length > 0 ? Math.min(...dated) : Infinity;
  const aside = (s: Speaker): boolean => s.fallback && first < s.rank;
  return { speaking: speaking.filter((s) => !aside(s)), aside: speaking.filter(aside) };
}

function pickFrom(row: EventRow, group: Speaker[]): Speaker {
  const dated = group.filter((s) => s.claim.when);
  const order = (a: Speaker, b: Speaker): number => {
    const byWhen = cmp(orderKey(a.claim.when!), orderKey(b.claim.when!));
    if (row.pick === 'earliest') return byWhen || a.rank - b.rank || cmp(a.claim.id, b.claim.id);
    return a.rank - b.rank || byWhen || cmp(a.claim.id, b.claim.id);
  };
  return [...dated].sort(order)[0];
}

/**
 * The claims support is computed over. On a preference row, every dated speaking claim. On an
 * earliest row (work began, the first certificate), each source's own earliest plausible day is
 * that source's claim of the event: a later inspection or certificate of the same source is not a
 * rival claim, only a later step. Every speaking claim stays in `from` either way.
 */
function candidatesOf(row: EventRow, group: Speaker[]): Candidate[] {
  const dated = group.filter((s) => s.claim.when);
  const chosen = new Map<string, Speaker>();
  for (const s of dated) {
    const key = row.pick === 'earliest' ? s.claim.source : s.claim.id;
    const held = chosen.get(key);
    const order = held ? cmp(orderKey(s.claim.when!), orderKey(held.claim.when!)) : -1;
    if (order < 0 || (order === 0 && s.claim.id < held!.claim.id)) chosen.set(key, s);
  }
  return [...chosen.values()].map((s) => ({
    id: s.claim.id,
    when: s.claim.when!,
    measure: s.claim.measure
  }));
}

function build(
  thing: string,
  kind: HistoryKind,
  row: EventRow,
  rules: HistoryRules,
  id: string,
  group: Speaker[]
): ResolvedEvent | null {
  const picked = pickFrom(row, group);
  if (!picked) return null;
  const candidates = candidatesOf(row, group);
  const from = [
    picked.claim.id,
    ...group
      .map((s) => s.claim.id)
      .filter((claimId) => claimId !== picked.claim.id)
      .sort(cmp)
  ];
  const whenOf = new Map(group.map((s) => [s.claim.id, s.claim.when]));
  return {
    id,
    thing,
    event: row.event,
    when: picked.claim.when!,
    picked: picked.claim.id,
    support: supportOf(candidates),
    measures: [...new Set(candidates.map((c) => c.measure))].sort(cmp),
    from,
    claimed: from.map((claimId) => claimedWhen(claimId, whenOf.get(claimId) ?? null)),
    rule: { id: `history/events/${kind}/${row.event}`, version: rules.events.version },
    how: row.how
      ? (picked.claim.values[row.how] ?? null)
      : picked.fallback
        ? `${row.speaks[picked.rank].event} day standing in`
        : null
  };
}

/**
 * The earliest issued or authorised day of the thing's claims, else its earliest filed day; null
 * when it has none of the three, and work began then resolves normally (nothing says the
 * inspections start before the permit's life).
 */
function coverageDay(
  kind: HistoryKind,
  rules: HistoryRules,
  plausible: HeldClaim[]
): string | null {
  const days = (events: HistoryEvent[]): string[] =>
    rules.events.rows
      .filter((r) => r.kind === kind && events.includes(r.event))
      .flatMap((r) => speakers(r, plausible, rules))
      .flatMap((s) => (s.claim.when && 'day' in s.claim.when ? [s.claim.when.day] : []))
      .sort(cmp);
  return days(['permit-issued', 'authorised'])[0] ?? days(['permit-filed'])[0] ?? null;
}

/** Resolves each event of each row of the thing's kind, by the committed events table. */
export function resolveEvents(
  t: ThingClaims,
  kind: HistoryKind,
  rules: HistoryRules
): EventsResult {
  const events: ResolvedEvent[] = [];
  const used = new Set<string>();
  const unused = new Map<string, UnusedReason>();
  const plausible = t.claims.filter((c) => !c.implausible);
  const coverage = coverageDay(kind, rules, plausible);

  for (const row of rules.events.rows) {
    if (row.kind !== kind) continue;
    for (const s of speakers(row, t.claims, rules))
      if (s.claim.implausible) unused.set(s.claim.id, setAsideReason(s.claim));
    const all = speakers(row, plausible, rules);
    if (row.onSite && coverage !== null && coverage < rules.inspections.coverageFrom) {
      for (const s of all) unused.set(s.claim.id, 'before-coverage');
      continue;
    }
    const { speaking, aside } = standAside(all);
    for (const s of aside)
      if (!unused.has(s.claim.id)) unused.set(s.claim.id, 'fallback-not-needed');
    const base = `event#${t.key}:${row.event}`;
    const made: ResolvedEvent[] = [];
    if (row.each || row.groupBy) {
      // A year groups by year. A certificate is the same one only when its day, document type and
      // figures are all equal; any other repeat is its own event, numbered by content order.
      const groups = new Map<string, Speaker[]>();
      for (const s of speaking) {
        const w = s.claim.when;
        if (!w) continue;
        const key = row.groupBy
          ? String(yearOf(w))
          : `${whenKey(w)}${s.claim.values.documentType ? `:${s.claim.values.documentType}` : ''}\u0000${figuresKey(s.claim)}`;
        groups.set(key, [...(groups.get(key) ?? []), s]);
      }
      const seen = new Map<string, number>();
      for (const key of [...groups.keys()].sort(cmp)) {
        const label = key.split('\u0000')[0];
        const n = seen.get(label) ?? 0;
        seen.set(label, n + 1);
        const id = `${base}:${label}${n ? `#${n + 1}` : ''}`;
        const event = build(t.key, kind, row, rules, id, groups.get(key)!);
        if (event) made.push(event);
      }
      made.sort((a, b) => cmp(orderKey(a.when), orderKey(b.when)) || cmp(a.id, b.id));
    } else {
      const event = build(t.key, kind, row, rules, base, speaking);
      if (event) made.push(event);
    }
    for (const event of made) {
      events.push(event);
      for (const id of event.from) used.add(id);
    }
  }
  return { events, used, unused };
}
