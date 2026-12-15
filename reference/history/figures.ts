import type { Measure, When } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import type { HistoryEvent, HistoryKind } from './kinds';
import type { ResolvedEvent } from './events';
import { matches, type FigureRow, type HistoryRules } from './rules';
import { yearOf, type Support } from './support';

export interface ResolvedFigure {
  /** `figure#<event id after #>:<figure>` */
  id: string;
  thing: string;
  event: HistoryEvent;
  /** The event's id when it is resolved; null when the figure's event is absent. */
  eventId: string | null;
  figure: string;
  value: number;
  /** The event's when; for a reported figure, its year; null when the event is absent. */
  when: When | null;
  picked: string;
  support: Support;
  /** Sorted, once each. */
  measures: Measure[];
  /** Every claim that gives the figure, picked first, then by id. */
  from: string[];
  /** For each claim in `from`, in its order, the value it gives the figure. */
  claimed: { claim: string; value: number }[];
  /** history/figures/<kind>/<event>/<figure> */
  rule: { id: string; version: number };
}
/** By claim id, the claim's figure names left out as not homes. */
export type LeftOut = ReadonlyMap<string, ReadonlySet<string>>;
export interface FiguresResult {
  figures: ResolvedFigure[];
  /** Claims that give a figure (in some from). */
  used: Set<string>;
  /** Claims whose figure was left out as not homes (and gave no other figure). */
  notHomes: Set<string>;
  /** Every (claim, figure) left out as not homes, carried figures included, sorted. */
  leftOutFigures: { claim: string; figure: string }[];
}

interface Candidate {
  claim: HeldClaim;
  rank: number;
  value: number;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Figures have no tolerance (spec, sec-support): any two different values at one event conflict,
 * equal values from two ways of measuring corroborate, one way of measuring is single.
 */
function supportOfValues(candidates: Candidate[]): Support {
  if (new Set(candidates.map((c) => c.value)).size > 1) return 'conflicting';
  return new Set(candidates.map((c) => c.claim.measure)).size >= 2 ? 'corroborated' : 'single';
}
const byPreference = (a: Candidate, b: Candidate): number =>
  a.rank - b.rank || cmp(a.claim.id, b.claim.id);
const fromOf = (sorted: Candidate[]): string[] => [
  sorted[0].claim.id,
  ...sorted
    .slice(1)
    .map((c) => c.claim.id)
    .sort(cmp)
];
const measuresOf = (candidates: Candidate[]): Measure[] =>
  [...new Set(candidates.map((c) => c.claim.measure))].sort(cmp);

/** Resolves each figure of each row of the thing's kind at its event, by the figures table. */
export function resolveFigures(
  t: ThingClaims,
  kind: HistoryKind,
  rules: HistoryRules,
  events: ResolvedEvent[],
  leftOut: LeftOut
): FiguresResult {
  const figures: ResolvedFigure[] = [];
  const used = new Set<string>();
  const leftOutSeen = new Set<string>();
  const plausible = t.claims.filter((c) => !c.implausible);
  // A left-out figure is not given by its claim, and nor are the figures the table says it
  // carries: those that break it down on the same claim.
  const carries = rules.notHomes.carries;
  const isLeftOut = (claimId: string, figure: string): boolean => {
    const names = leftOut.get(claimId);
    if (!names) return false;
    return names.has(figure) || [...names].some((n) => carries[n]?.includes(figure));
  };
  const candidatesOf = (row: FigureRow): Candidate[] => {
    const out: Candidate[] = [];
    for (const claim of plausible) {
      const rank = row.speaks.findIndex((m) => matches(m, claim));
      if (rank < 0) continue;
      const value = claim.figures[row.speaks[rank].figure];
      if (value === undefined) continue;
      if (isLeftOut(claim.id, row.speaks[rank].figure)) {
        leftOutSeen.add(claim.id);
        continue;
      }
      out.push({ claim, rank, value });
    }
    return out;
  };

  const write = (
    row: FigureRow,
    event: ResolvedEvent | null,
    eventKey: string,
    when: When | null,
    group: Candidate[]
  ): void => {
    if (group.length === 0) return;
    const sorted = [...group].sort(byPreference);
    const from = fromOf(sorted);
    const valueOf = new Map(group.map((c) => [c.claim.id, c.value]));
    for (const id of from) used.add(id);
    figures.push({
      id: `figure#${eventKey}:${row.figure}`,
      thing: t.key,
      event: row.event,
      eventId: event?.id ?? null,
      figure: row.figure,
      value: sorted[0].value,
      when,
      picked: sorted[0].claim.id,
      support: supportOfValues(group),
      measures: measuresOf(group),
      from,
      claimed: from.map((claim) => ({ claim, value: valueOf.get(claim)! })),
      rule: {
        id: `history/figures/${kind}/${row.event}/${row.figure}`,
        version: rules.figures.version
      }
    });
  };

  for (const row of rules.figures.rows) {
    if (row.kind !== kind) continue;
    const candidates = candidatesOf(row);
    if (row.event === 'reported') {
      const years = new Map<number, Candidate[]>();
      for (const c of candidates) {
        if (!c.claim.when) continue;
        const year = yearOf(c.claim.when);
        years.set(year, [...(years.get(year) ?? []), c]);
      }
      for (const [year, group] of [...years].sort((x, y) => x[0] - y[0])) {
        const id = `event#${t.key}:reported:${year}`;
        const event = events.find((e) => e.id === id) ?? null;
        write(row, event, id.slice('event#'.length), event?.when ?? { year }, group);
      }
      continue;
    }
    const base = `event#${t.key}:${row.event}`;
    const ofRow = events.filter((e) => e.thing === t.key && e.event === row.event);
    const eventRow = rules.events.rows.find((r) => r.kind === kind && r.event === row.event);
    const single = ofRow.find((e) => e.id === base);
    if (single) {
      // A claim that itself dates the event gives its figure to the event it dates, by its day.
      const datesEvent = (c: HeldClaim): boolean =>
        eventRow?.speaks.some((m) => matches(m, c)) ?? false;
      const sameWhen = (c: HeldClaim): boolean =>
        JSON.stringify(c.when) === JSON.stringify(single.when);
      write(
        row,
        single,
        base.slice('event#'.length),
        single.when,
        candidates.filter((c) => !datesEvent(c.claim) || sameWhen(c.claim))
      );
      continue;
    }
    // One event per certificate: a claim goes to the events it speaks to; the rest to no event.
    const placed = new Set<string>();
    for (const event of ofRow) {
      const group = candidates.filter((c) => event.from.includes(c.claim.id));
      for (const c of group) placed.add(c.claim.id);
      write(row, event, event.id.slice('event#'.length), event.when, group);
    }
    write(
      row,
      null,
      base.slice('event#'.length),
      null,
      candidates.filter((c) => !placed.has(c.claim.id))
    );
  }

  const notHomes = new Set([...leftOutSeen].filter((id) => !used.has(id)));
  const leftOutFigures: FiguresResult['leftOutFigures'] = [];
  for (const claim of plausible)
    for (const figure of Object.keys(claim.figures))
      // A figure of 0 is dropped with its carrier but never counted as left out.
      if (claim.figures[figure] !== 0 && isLeftOut(claim.id, figure))
        leftOutFigures.push({ claim: claim.id, figure });
  leftOutFigures.sort((x, y) => cmp(x.claim, y.claim) || cmp(x.figure, y.figure));
  return { figures, used, notHomes, leftOutFigures };
}
