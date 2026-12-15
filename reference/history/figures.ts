import type { Measure, When } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import type { HistoryEvent, HistoryKind } from './kinds';
import type { ResolvedEvent } from './events';
import { matches, type FigureRow, type HistoryRules } from './rules';
import { supportOf, type Support } from './support';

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
  /** history/figures/<kind>/<event>/<figure> */
  rule: { id: string; version: number };
}
export interface FiguresResult {
  figures: ResolvedFigure[];
  /** Claims that give a figure (in some from). */
  used: Set<string>;
  /** Claims whose figure was left out as not homes (and gave no other figure). */
  notHomes: Set<string>;
  /**
   * One reported event per year of the State's yearly figures on the thing, for the thing item
   * to write: id `event#<key>:reported:<year>`, when `{ year }`, from the year's claims, rule
   * `history/reported`. Years ascending.
   */
  reported: ResolvedEvent[];
}

interface Candidate {
  claim: HeldClaim;
  rank: number;
  value: number;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const yearOf = (w: When): number => ('year' in w ? w.year : Number(w.day.slice(0, 4)));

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
  leftOut: ReadonlySet<string>
): FiguresResult {
  const figures: ResolvedFigure[] = [];
  const used = new Set<string>();
  const leftOutSeen = new Set<string>();
  const homesFigures = new Set(rules.notHomes.homesFigures);
  const reportedClaims = new Map<number, Candidate[]>();
  const plausible = t.claims.filter((c) => !c.implausible);

  const candidatesOf = (row: FigureRow): Candidate[] => {
    const out: Candidate[] = [];
    for (const claim of plausible) {
      const rank = row.speaks.findIndex((m) => matches(m, claim));
      if (rank < 0) continue;
      const value = claim.figures[row.speaks[rank].figure];
      if (value === undefined) continue;
      if (leftOut.has(claim.id) && homesFigures.has(row.speaks[rank].figure)) {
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
        reportedClaims.set(year, [...(reportedClaims.get(year) ?? []), c]);
      }
      for (const [year, group] of years) {
        const id = `event#${t.key}:reported:${year}`;
        write(row, { id } as ResolvedEvent, id.slice('event#'.length), { year }, group);
      }
      continue;
    }
    const base = `event#${t.key}:${row.event}`;
    const ofRow = events.filter((e) => e.thing === t.key && e.event === row.event);
    const single = ofRow.find((e) => e.id === base);
    if (single) {
      write(row, single, base.slice('event#'.length), single.when, candidates);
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

  const reported: ResolvedEvent[] = [...reportedClaims.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, group]) => {
      const sorted = [...group].sort(byPreference);
      return {
        id: `event#${t.key}:reported:${year}`,
        thing: t.key,
        event: 'reported' as const,
        when: { year },
        picked: sorted[0].claim.id,
        support: supportOf(
          group.map((c) => ({ id: c.claim.id, when: { year }, measure: c.claim.measure }))
        ),
        measures: measuresOf(group),
        from: [...new Set(fromOf(sorted))],
        rule: { id: 'history/reported', version: rules.figures.version },
        how: null
      };
    });

  const notHomes = new Set([...leftOutSeen].filter((id) => !used.has(id)));
  return { figures, used, notHomes, reported };
}
