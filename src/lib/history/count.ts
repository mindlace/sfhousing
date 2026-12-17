/**
 * Homes counted, and the headline series (docs/dev/history-page.md, "How homes are counted"). The
 * headline, the panel and the builder's year table read these functions, so each rule counts in
 * one place. Starts, stalls, completions and oneBuilding groups are Task 6's (`planHistory`);
 * nothing here works them out again. Pure: no clock, no IO.
 */
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import { OPEN_DAY } from '$lib/timelapse/time';
import { dayOfText, type Day } from './days';
import type { Demolition, HistoryFile, NewBuilding } from './file';
import { planHistory, type HistoryPlan } from './lots';
import {
  endOf,
  mainPermitOf,
  mergeOneBuilding,
  oneBuildingGroup,
  type BuildingPlan
} from './phases';

export interface HeadlineAt {
  completed: number;
  removed: number;
  underWay: number;
  stalled: number;
}

/** A change in homes on a day; `homes` is never 0. */
export interface Change {
  thing: string;
  day: Day;
  homes: number;
}

/** Homes under way or stalled over [from, to); `to` OPEN_DAY while it lasts. */
export interface Span {
  thing: string;
  from: Day;
  to: Day;
  homes: number;
}

/** Every home counted: completed and removed by day, positive; under way and stalled by span. */
export interface Counted {
  completed: Change[];
  removed: Change[];
  underWay: Span[];
  stalled: Span[];
}

const total = (changes: { homes: number }[]) => changes.reduce((sum, c) => sum + c.homes, 0);

/**
 * Alterations by the City's Housing Production list: only those it names, at its net homes, on its
 * day; net 0 is dropped. An alteration that is itself the new building is a building thing, so it
 * is never here.
 */
export function alterationChanges(f: HistoryFile): Change[] {
  const out: Change[] = [];
  for (const p of f.record.projects)
    for (const t of p.things) {
      if (t.kind !== 'alteration' || !t.city || t.city.netHomes === 0) continue;
      // Defensive: a permit a building's group names is that building.
      if (p.things.some((b) => b.kind === 'building' && b.oneBuilding?.includes(t.id))) continue;
      out.push({ thing: t.id, day: dayOfText(t.city.day), homes: t.city.netHomes });
    }
  return out;
}

/** A homes figure above 0, else null: 0 or less is no figure, so the next source is asked. */
const figure = (homes: number | null | undefined): number | null =>
  homes !== null && homes !== undefined && homes > 0 ? homes : null;

/**
 * A delivered building's homes by day. Its certificates on their own days (an undated one on the
 * delivery day). Where they carry fewer than the City's net homes, the rest on the final
 * certificate's day, else the last certificate's (of any kind). Where none carries homes: the
 * City's net homes, else its permitted homes (ruling of 17 December 2026: the list before the
 * permit), else, filed as an alteration, its homes after less before, on the delivery day; a figure
 * of 0 or less passes to the next. Undelivered (finished on images only included): none.
 */
export function buildingHomes(b: NewBuilding): { day: Day; homes: number }[] {
  if (!b.delivered) return [];
  const delivered = dayOfText(b.delivered);
  const dayOf = (c: { day: string | null }) => (c.day ? dayOfText(c.day) : delivered);
  const certified = b.certificates
    .filter((c) => c.homes > 0)
    .map((c) => ({ day: dayOf(c), homes: c.homes }))
    .sort((x, y) => x.day - y.day);
  if (certified.length > 0) {
    const short = (b.city?.netHomes ?? 0) - total(certified);
    if (short <= 0) return certified;
    const last = b.finalCertificate
      ? dayOfText(b.finalCertificate)
      : Math.max(...b.certificates.map(dayOf));
    return [...certified, { day: last, homes: short }];
  }
  const afterLessBefore =
    b.filedAs === 'alteration' && b.after !== undefined && b.after !== null
      ? b.after - (b.before ?? 0)
      : null;
  const fallback = figure(b.city?.netHomes) ?? figure(b.homesPermitted) ?? figure(afterLessBefore);
  return fallback !== null ? [{ day: delivered, homes: fallback }] : [];
}

/**
 * A oneBuilding group's homes, counted once: each permit counts the whole building, so the main
 * permit's homes count (`mainPermitOf`, ruling of 17 December 2026); where it gives none, the
 * permit whose homes add to the most, the earliest first on a tie.
 */
export function groupHomes(group: NewBuilding[]): Change[] {
  const main = mainPermitOf(group);
  const own = buildingHomes(main).map((h) => ({ thing: main.id, ...h }));
  if (own.length > 0) return own;
  let best: Change[] = [];
  for (const b of group) {
    const homes = buildingHomes(b).map((h) => ({ thing: b.id, ...h }));
    const more = total(homes) - total(best);
    const earlier = homes.length > 0 && (best.length === 0 || homes[0].day < best[0].day);
    if (more > 0 || (more === 0 && earlier)) best = homes;
  }
  return best;
}

/** Homes before delivery, for under way and stalled: permitted, else the building's homes. */
export function homesBeforeDelivery(b: NewBuilding): number | null {
  return figure(b.homesPermitted) ?? figure(b.homes);
}

/** A demolition's homes removed: its own figure, else the City's loss; null when neither. */
export function demolitionHomes(d: Demolition): number | null {
  return figure(d.homesRemoved) ?? figure(d.city ? -d.city.netHomes : null);
}

/** [from, to) less the stalls. */
function lessStalls(from: Day, to: Day, stalls: { from: Day; to: Day }[]): [Day, Day][] {
  const out: [Day, Day][] = [];
  let open = from;
  for (const s of [...stalls].sort((x, y) => x.from - y.from)) {
    if (s.from > open) out.push([open, Math.min(s.from, to)]);
    open = Math.max(open, s.to);
  }
  if (open < to) out.push([open, to]);
  return out.filter(([a, z]) => z > a);
}

/**
 * One building's homes under way and stalled, from its plan. Before its completion: its homes
 * before delivery (only when known), under way from its start until its completion (delivered or
 * finished-seen), the day it leaves its lot (`drawnUntil`) or its dated stated ending, less its
 * stalls; stalled over its stalls. From its delivery: each counted home still to come stays under
 * way until its own day, so every home is in one figure from the start to its count.
 */
function spansOf(
  plan: BuildingPlan,
  building: NewBuilding,
  before: number | null,
  counted: Change[]
) {
  const underWay: Span[] = [];
  const stalled: Span[] = [];
  const span = (from: Day, to: Day, homes: number): Span => ({ thing: plan.id, from, to, homes });
  const delivered = counted.length > 0 ? plan.completed : null;
  if (before !== null && plan.start !== null) {
    const end = endOf(building);
    const stop = Math.min(
      plan.completed ?? OPEN_DAY,
      plan.drawnUntil,
      end.kind === 2 ? end.day : OPEN_DAY
    );
    for (const [a, z] of lessStalls(plan.start.day, stop, plan.stalled))
      underWay.push(span(a, z, before));
    for (const s of plan.stalled) if (s.to > s.from) stalled.push(span(s.from, s.to, before));
  }
  if (delivered !== null)
    for (const c of counted)
      for (const [a, z] of lessStalls(delivered, c.day, plan.stalled))
        underWay.push(span(a, z, c.homes));
  return { underWay, stalled };
}

/** Every home the history counts, from the file and its plan (`planHistory`). */
export function homesCounted(f: HistoryFile, plan: HistoryPlan = planHistory(f)): Counted {
  const counted: Counted = { completed: [], removed: [], underWay: [], stalled: [] };
  const things = new Map(f.record.projects.map((p) => [p.id, p.things]));
  for (const p of plan.buildings) {
    const projectThings = things.get(p.project)!;
    const kept = projectThings.find((t): t is NewBuilding => t.id === p.id)!;
    const group = oneBuildingGroup(kept, projectThings);
    // Known only from alterations: counted only where the City's list names one of its permits;
    // else drawn and not counted (ruling of 17 December 2026).
    if (group.every((b) => b.filedAs === 'alteration') && !group.some((b) => b.city)) continue;
    const homes = groupHomes(group);
    counted.completed.push(...homes);
    const before = Math.max(0, ...group.map((b) => homesBeforeDelivery(b) ?? 0));
    const spans = spansOf(p, mergeOneBuilding(group, p.id), figure(before), homes);
    counted.underWay.push(...spans.underWay);
    counted.stalled.push(...spans.stalled);
  }
  for (const c of alterationChanges(f))
    (c.homes > 0 ? counted.completed : counted.removed).push({ ...c, homes: Math.abs(c.homes) });
  for (const p of f.record.projects)
    for (const t of p.things) {
      if (t.kind !== 'demolition' || !t.completed) continue;
      const homes = demolitionHomes(t);
      if (homes !== null) counted.removed.push({ thing: t.id, day: dayOfText(t.completed), homes });
    }
  return counted;
}

/**
 * The same day a year before; 29 February's is 28 February. The 12 months to a day run from the
 * day after it to the day itself.
 */
export function yearBefore(day: Day): Day {
  const { y, m, d } = utcParts(day);
  return dayFromUtc(y - 1, m, m === 2 && d === 29 ? 28 : d);
}

/** Sorted days with prefix sums: the sum of values on days up to a day, by binary search. */
class Running {
  private readonly days: Day[];
  private readonly sums: number[];

  constructor(entries: { day: Day; value: number }[]) {
    const sorted = [...entries].sort((x, y) => x.day - y.day);
    this.days = sorted.map((e) => e.day);
    this.sums = [];
    let sum = 0;
    for (const e of sorted) this.sums.push((sum += e.value));
  }

  /** The sum of values on days at or before `day`. */
  upTo(day: Day): number {
    let lo = 0;
    let hi = this.days.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.days[mid] <= day) lo = mid + 1;
      else hi = mid;
    }
    return lo === 0 ? 0 : this.sums[lo - 1];
  }
}

const changesOf = (changes: Change[]) =>
  new Running(changes.map((c) => ({ day: c.day, value: c.homes })));
const stepsOf = (spans: Span[]) =>
  new Running(
    spans.flatMap((s) => [
      { day: s.from, value: s.homes },
      ...(s.to < OPEN_DAY ? [{ day: s.to, value: -s.homes }] : [])
    ])
  );

/** The headline's four figures at any day, each found in O(log n). */
export class Headline {
  private readonly completed: Running;
  private readonly removed: Running;
  private readonly underWay: Running;
  private readonly stalled: Running;

  constructor(f: HistoryFile, plan: HistoryPlan = planHistory(f)) {
    const counted = homesCounted(f, plan);
    this.completed = changesOf(counted.completed);
    this.removed = changesOf(counted.removed);
    this.underWay = stepsOf(counted.underWay);
    this.stalled = stepsOf(counted.stalled);
  }

  /** Completed and removed in the 12 months to `day`, the day included; the rest on `day`. */
  at(day: Day): HeadlineAt {
    const before = yearBefore(day);
    return {
      completed: this.completed.upTo(day) - this.completed.upTo(before),
      removed: this.removed.upTo(day) - this.removed.upTo(before),
      underWay: this.underWay.upTo(day),
      stalled: this.stalled.upTo(day)
    };
  }
}
