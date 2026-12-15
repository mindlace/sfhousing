import type { Measure, When } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import type { HistoryEvent, HistoryKind } from './kinds';
import { matches, type EventRow, type HistoryRules, type UnusedReason } from './rules';
import { supportOf, type Candidate, type Support } from './support';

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
  /** history/events/<kind>/<event> */
  rule: { id: string; version: number };
  /** The ended event only: the status the picked claim states. */
  how: string | null;
}
export interface EventsResult {
  events: ResolvedEvent[];
  /** Claims that speak to an event (in some from). */
  used: Set<string>;
  /** Claims set aside with a reason by this step: placeholder, cannot-be-right, before-coverage. */
  unused: Map<string, UnusedReason>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const whenKey = (w: When): string => ('day' in w ? w.day : String(w.year));
const yearOf = (w: When): number => ('year' in w ? w.year : Number(w.day.slice(0, 4)));
/** Orders days and years on one line; a day sorts before a year of the same year. */
const orderKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-01-01b`);

function setAsideReason(claim: HeldClaim): UnusedReason {
  return claim.implausible?.endsWith('/placeholder') ? 'placeholder' : 'cannot-be-right';
}

interface Speaker {
  claim: HeldClaim;
  /** The index of the first of the row's matches that reads the claim. */
  rank: number;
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
    out.push({ claim, rank });
  }
  return out;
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
  const candidates: Candidate[] = group
    .filter((s) => s.claim.when)
    .map((s) => ({ id: s.claim.id, when: s.claim.when!, measure: s.claim.measure }));
  const from = [
    picked.claim.id,
    ...group
      .map((s) => s.claim.id)
      .filter((claimId) => claimId !== picked.claim.id)
      .sort(cmp)
  ];
  return {
    id,
    thing,
    event: row.event,
    when: picked.claim.when!,
    picked: picked.claim.id,
    support: supportOf(candidates),
    measures: [...new Set(candidates.map((c) => c.measure))].sort(cmp),
    from,
    rule: { id: `history/events/${kind}/${row.event}`, version: rules.events.version },
    how: row.how ? (picked.claim.values[row.how] ?? null) : null
  };
}

/** The earliest issued or authorised day of the thing's claims, else its earliest filed day. */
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
    const speaking = speakers(row, plausible, rules);
    if (row.onSite && coverage !== null && coverage < rules.inspections.coverageFrom) {
      for (const s of speaking) unused.set(s.claim.id, 'before-coverage');
      continue;
    }
    const base = `event#${t.key}:${row.event}`;
    const made: ResolvedEvent[] = [];
    if (row.each || row.groupBy) {
      const groups = new Map<string, Speaker[]>();
      for (const s of speaking) {
        const w = s.claim.when;
        if (!w) continue;
        const key = row.groupBy
          ? String(yearOf(w))
          : `${whenKey(w)}${s.claim.values.documentType ? `:${s.claim.values.documentType}` : ''}`;
        groups.set(key, [...(groups.get(key) ?? []), s]);
      }
      for (const [key, group] of groups) {
        const event = build(t.key, kind, row, rules, `${base}:${key}`, group);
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
