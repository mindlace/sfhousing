/**
 * The looks of a lot, from the record (docs/dev/history-page.md, "The rules"): what stood before,
 * the demolition's tape, the cleared lot, a stalled site, an alteration's tag, the marks seen from
 * afar, and when the lot's surveyed (tile) building is hidden. One look at a time: a new building's
 * start ends the outline, the tape and the cleared look, whatever day the demolition gives. Pure:
 * no clock, no IO, no map code beyond the named types.
 */
import { LOT_LOOK, type HideEntry, type LotLookKind } from '$lib/map/types';
import { OPEN_DAY } from '$lib/timelapse/time';
import { dayOfText, knownFrom, type Day, type DayText } from './days';
import type { Demolition, HistoryFile, LotFacts, NewBuilding, Project, Thing } from './file';
import {
  MARK_HOLD_DAYS,
  TAG_DAYS,
  buildingsOf,
  completionOf,
  ownFirstDay,
  planBuilding,
  planningWindows,
  sharesLot,
  startOf,
  tileHandOver,
  type BuildingPlan
} from './phases';
import { COMPLETE_HOLD_DAYS } from '$lib/map/timelapse/constants';

/** The ruler's first day, 1 January 2005; what stood before shows from here. */
export const RULER_START_DAY = dayOfText('2005-01-01');

export interface LotContext {
  lot: string;
  /** The lot's tile roof in metres; null with no tile building. */
  tileTopM: number | null;
  tileSurveyDay: Day;
  /** Every thing on the lot, in the file's order. */
  things: Thing[];
  facts: LotFacts | undefined;
  /** Some building on the lot shares it with a standing building. */
  shared: boolean;
  /** The lot's clearing: the first image of it, else the last demolition's completed day. */
  clearedOn: Day | null;
}

export interface LotLook {
  kind: LotLookKind;
  from: Day;
  to: Day;
  /** On a mark: the look it stands for (before, demolition, cleared, slab or stalled floors). */
  markOf?: LotLookKind;
  /** The project a press on it opens. */
  project: string;
  /** Stalled floors and the unbuilt outline: the floors built. */
  floors?: number;
  /** A tag: the homes gained or lost, never 0. */
  homes?: number;
}

export interface LotPlan {
  hide: HideEntry[];
  looks: LotLook[];
  panelNote?: 'not-recorded' | 'stood-not-recorded' | 'next-not-recorded' | 'shared';
}

const dayOf = (text: DayText | null | undefined): Day | null => (text ? dayOfText(text) : null);

/** Days the record's images say the lot was cleared: its own facts and its buildings' images. */
function clearingImageDays(things: Thing[], facts: LotFacts | undefined): Day[] {
  const days: Day[] = [];
  if (facts?.cleared) days.push(knownFrom(facts.cleared));
  if (facts?.oldBuildingGone) days.push(knownFrom(facts.oldBuildingGone));
  for (const t of things)
    if (t.kind === 'building')
      for (const e of t.images)
        if (e.event === 'old-building-gone' || e.event === 'site-cleared')
          days.push(knownFrom(e.by));
  return days;
}

/** The first image of the lot's clearing, else the last demolition's completed day. */
export function clearingOf(things: Thing[], facts: LotFacts | undefined): Day | null {
  const images = clearingImageDays(things, facts);
  if (images.length > 0) return Math.min(...images);
  const completed = things
    .map((t) => (t.kind === 'demolition' ? dayOf(t.completed) : null))
    .filter((d): d is Day => d !== null);
  return completed.length > 0 ? Math.max(...completed) : null;
}

/**
 * True when a building on the lot shares it with a standing building: another building delivered
 * on it before the first one's start, with no demolition completed on the lot between.
 */
export function isShared(
  lot: string,
  things: Thing[],
  clearedOn: Day | null = clearingOf(things, undefined)
): boolean {
  const onLot = things.filter((t) => t.lots.includes(lot));
  return buildingsOf(onLot).some((b) => sharesLot(b, { things: onLot, clearedOn }));
}

/** Every lot the file names, with what is on it. */
export function lotContexts(f: HistoryFile): Map<string, LotContext> {
  const tileSurveyDay = dayOfText(f.shapes.tileSurveyDay);
  const things = new Map<string, Thing[]>();
  for (const lot of Object.keys(f.shapes.lots)) things.set(lot, []);
  for (const p of f.record.projects)
    for (const t of p.things)
      for (const lot of t.lots) {
        if (!things.has(lot)) things.set(lot, []);
        things.get(lot)!.push(t);
      }
  const facts = new Map(f.record.lots.map((l) => [l.lot, l]));
  const out = new Map<string, LotContext>();
  for (const [lot, onLot] of things) {
    const lotFacts = facts.get(lot);
    const clearedOn = clearingOf(onLot, lotFacts);
    out.set(lot, {
      lot,
      tileTopM: f.shapes.lots[lot]?.tileTopM ?? null,
      tileSurveyDay,
      things: onLot,
      facts: lotFacts,
      shared: isShared(lot, onLot, clearedOn),
      clearedOn
    });
  }
  return out;
}

/** A plan's arrival on its lot: its start, else its completion; it ends the flat looks. */
const arrivalOfPlan = (p: BuildingPlan): Day | null => p.start?.day ?? p.completed;

interface Era {
  from: Day;
  to: Day;
  /** The project of the building that ends the era, if any. */
  next: string | null;
}

/** The stretches between arrivals: (-inf, A1), [A1, A2), ..., [Ak, open). */
function erasOf(plans: BuildingPlan[]): Era[] {
  const arrivals = plans
    .map((p) => ({ day: arrivalOfPlan(p), project: p.project }))
    .filter((a): a is { day: Day; project: string } => a.day !== null)
    .sort((x, y) => x.day - y.day);
  const eras: Era[] = [];
  let from = -Infinity;
  for (const a of arrivals) {
    eras.push({ from, to: a.day, next: a.project });
    from = a.day;
  }
  eras.push({ from, to: OPEN_DAY, next: null });
  return eras;
}

/**
 * Unknown next: a demolition completed before the survey on a lot with a tile building and no
 * building after it. The tile building is what came next; the demolition shows as a mark.
 */
export function unknownNextOf(ctx: LotContext, plans: BuildingPlan[]): Demolition | null {
  if (ctx.tileTopM === null) return null;
  const demolitions = ctx.things.filter((t): t is Demolition => t.kind === 'demolition');
  const last = demolitions
    .filter((d) => d.completed && dayOfText(d.completed) < ctx.tileSurveyDay)
    .sort((x, y) => dayOfText(y.completed!) - dayOfText(x.completed!))[0];
  if (!last) return null;
  const first = dayOf(last.issued) ?? dayOfText(last.completed!);
  const later = plans.some((p) => p.completed === null || p.completed >= first);
  return later ? null : last;
}

/**
 * When the lot's tile building is hidden. Where it is the new one (tileHandOver), from the ruler
 * until COMPLETE_HOLD_DAYS after the hand-over; with nothing recorded next, until MARK_HOLD_DAYS
 * after the demolition. Where it is the old one, from the first clearing or start after that, for
 * good. Buildings that share a lot hide nothing.
 */
export function hidesOf(
  ctx: LotContext,
  plans: BuildingPlan[],
  unknownNext: Demolition | null
): HideEntry[] {
  if (ctx.tileTopM === null) return [];
  const hide: HideEntry[] = [];
  const handOver = tileHandOver(
    ctx,
    plans.map((p) => p.completed)
  );
  const nextDone = unknownNext ? dayOfText(unknownNext.completed!) : null;
  if (handOver !== null)
    hide.push({ parcelId: ctx.lot, day: RULER_START_DAY, until: handOver + COMPLETE_HOLD_DAYS });
  else if (nextDone !== null)
    hide.push({ parcelId: ctx.lot, day: RULER_START_DAY, until: nextDone + MARK_HOLD_DAYS });
  const after = handOver ?? -Infinity;
  const starts = plans
    .filter((p) => !p.shared && (p.completed === null || p.completed > ctx.tileSurveyDay))
    .map(arrivalOfPlan);
  const clearings = [
    ...clearingImageDays(ctx.things, ctx.facts),
    ...ctx.things.map((t) => (t.kind === 'demolition' ? dayOf(t.completed) : null))
  ].filter((d) => d !== nextDone);
  const from = [...starts, ...clearings]
    .filter((d): d is Day => d !== null && d > after)
    .sort((x, y) => x - y)[0];
  if (from !== undefined) hide.push({ parcelId: ctx.lot, day: from });
  return hide;
}

/** A flat look and its mark, the same days. */
function withMark(look: LotLook): LotLook[] {
  return [look, { ...look, kind: LOT_LOOK.mark, markOf: look.kind }];
}

/**
 * Before, tape and cleared, one at a time, in each stretch between arrivals: tape from the
 * demolition's issue to its completion, sand from the clearing until the next building arrives;
 * what stood before from the ruler, only where no tile building stands over it.
 */
export function flatLooksOf(
  ctx: LotContext,
  plans: BuildingPlan[],
  unknownNext: Demolition | null,
  hide: HideEntry[]
): LotLook[] {
  const looks: LotLook[] = [];
  const demolitions = ctx.things.filter((t): t is Demolition => t.kind === 'demolition');
  const imageClearings = clearingImageDays(ctx.things, ctx.facts);
  const fallback = plans[0]?.project ?? ctx.things[0]?.project ?? '';
  const eras = erasOf(plans);
  let firstLook: { day: Day; project: string } | null = null;
  eras.forEach((era) => {
    const inEra = (d: Day | null) => d !== null && d >= era.from && d < era.to;
    const ours = demolitions.filter((d) => inEra(dayOf(d.issued) ?? dayOf(d.completed)));
    const tapes = ours
      .filter((d) => d.issued)
      .map((d) => ({ day: dayOfText(d.issued!), project: d.project }));
    const clears = [
      ...ours
        .filter((d) => d.completed && d !== unknownNext)
        .map((d) => ({ day: dayOfText(d.completed!), project: d.project })),
      ...imageClearings
        .filter(inEra)
        .map((day) => ({ day, project: era.next ?? ours[0]?.project ?? fallback }))
    ]
      .filter((c) => c.day < era.to)
      .sort((x, y) => x.day - y.day);
    const tape = tapes.sort((x, y) => x.day - y.day)[0];
    const clear = clears[0];
    const tapeTo = Math.min(
      clear?.day ?? OPEN_DAY,
      unknownNext && ours.includes(unknownNext) ? dayOfText(unknownNext.completed!) : OPEN_DAY,
      era.to
    );
    if (tape && tape.day < tapeTo) {
      looks.push(
        ...withMark({
          kind: LOT_LOOK.demolition,
          from: tape.day,
          to: tapeTo,
          project: tape.project
        })
      );
    }
    if (clear)
      looks.push(
        ...withMark({ kind: LOT_LOOK.cleared, from: clear.day, to: era.to, project: clear.project })
      );
    const lookStart = Math.min(tape?.day ?? OPEN_DAY, clear?.day ?? OPEN_DAY);
    if (firstLook === null && lookStart < OPEN_DAY)
      firstLook = { day: lookStart, project: tape?.project ?? clear!.project };
    if (firstLook === null && era.next !== null) firstLook = { day: era.to, project: era.next };
  });
  if (unknownNext) {
    const done = dayOfText(unknownNext.completed!);
    looks.push({
      kind: LOT_LOOK.mark,
      markOf: LOT_LOOK.demolition,
      from: done,
      to: done + MARK_HOLD_DAYS,
      project: unknownNext.project
    });
  }
  const before = beforeLook(ctx, firstLook, hide);
  return before ? [...withMark(before), ...looks] : looks;
}

/**
 * What stood before: from the ruler until the first look or arrival, where something on the lot
 * says a building stood or was replaced. On a tile lot only while the tile building is hidden
 * from the ruler (it is the new one), so no outline sits under a standing building.
 */
function beforeLook(
  ctx: LotContext,
  firstLook: { day: Day; project: string } | null,
  hide: HideEntry[]
): LotLook | null {
  if (firstLook === null) return null;
  let to = firstLook.day;
  if (ctx.tileTopM !== null) {
    const hidden = hide.find((h) => h.day <= RULER_START_DAY);
    if (!hidden) return null;
    to = Math.min(to, hidden.until ?? OPEN_DAY);
  }
  if (to <= RULER_START_DAY) return null;
  return { kind: LOT_LOOK.before, from: RULER_START_DAY, to, project: firstLook.project };
}

/** A stalled site: the floors built (a slab with none), the outline of the part never built, a mark. */
export function stalledLooksOf(plans: BuildingPlan[]): LotLook[] {
  return plans.flatMap((p) =>
    p.stalled.flatMap((s) => {
      const kind = s.floors > 0 ? LOT_LOOK.stalledFloors : LOT_LOOK.slab;
      const site = { from: s.from, to: s.to, project: p.project, floors: s.floors };
      return [...withMark({ kind, ...site }), { kind: LOT_LOOK.unbuilt, ...site }];
    })
  );
}

/**
 * A building on a shared lot: a mark on its first lot from its start (else completion) to
 * COMPLETE_HOLD_DAYS after its completion. The map's marks stand for flat looks only, so it takes
 * the before mark (a hollow square).
 */
export function sharedMarksOf(lot: string, plans: BuildingPlan[]): LotLook[] {
  return plans
    .filter((p) => p.shared && p.lots[0] === lot)
    .flatMap((p) => {
      const from = arrivalOfPlan(p);
      if (from === null) return [];
      const to = p.completed === null ? OPEN_DAY : p.completed + COMPLETE_HOLD_DAYS;
      return [{ kind: LOT_LOOK.mark, markOf: LOT_LOOK.before, from, to, project: p.project }];
    });
}

/**
 * An alteration's tag, on its first lot: only where the City's list names it and its net is not
 * 0, at that net, for TAG_DAYS from the City's day.
 */
export function tagsOf(ctx: LotContext): LotLook[] {
  return ctx.things.flatMap((t) => {
    if (t.kind !== 'alteration' || t.lots[0] !== ctx.lot || !t.city || t.city.netHomes === 0)
      return [];
    const from = dayOfText(t.city.day);
    return [
      { kind: LOT_LOOK.tag, from, to: from + TAG_DAYS, project: t.project, homes: t.city.netHomes }
    ];
  });
}

/** The panel's line about the lot: shared, what came next, or what stood before. */
function panelNoteOf(
  ctx: LotContext,
  plans: BuildingPlan[],
  unknownNext: Demolition | null,
  looks: LotLook[]
): LotPlan['panelNote'] {
  if (plans.some((p) => p.shared)) return 'shared';
  if (unknownNext) return 'next-not-recorded';
  if (!looks.some((l) => l.kind === LOT_LOOK.before)) return undefined;
  const stood =
    ctx.things.some((t) => t.kind === 'demolition') ||
    ctx.facts?.oldBuildingGone !== undefined ||
    ctx.things.some(
      (t) => t.kind === 'building' && t.images.some((e) => e.event === 'old-building-gone')
    );
  return stood ? 'stood-not-recorded' : 'not-recorded';
}

/** A lot's hide entries, looks and panel note, from its context and its buildings' plans. */
export function planLot(ctx: LotContext, plans: BuildingPlan[]): LotPlan {
  const onLot = plans.filter((p) => p.lots.includes(ctx.lot));
  const own = onLot.filter((p) => !p.shared);
  const unknownNext = unknownNextOf(ctx, onLot);
  const hide = hidesOf(ctx, own, unknownNext);
  const looks = [
    ...flatLooksOf(ctx, own, unknownNext, hide),
    ...stalledLooksOf(own),
    ...sharedMarksOf(ctx.lot, onLot),
    ...tagsOf(ctx)
  ].sort((x, y) => x.from - y.from || x.kind - y.kind);
  const panelNote = panelNoteOf(ctx, onLot, unknownNext, looks);
  return panelNote ? { hide, looks, panelNote } : { hide, looks };
}

/**
 * When a project's Planning outline leaves for good: its building's first stage of its own, its
 * completion, or any thing's stated ending, whichever comes first.
 */
export function projectEndOf(project: Project, contexts?: Map<string, LotContext>): Day | null {
  const days: Day[] = [];
  for (const b of buildingsOf(project.things)) {
    const cleared = b.lots
      .map((l) => contexts?.get(l)?.clearedOn ?? null)
      .filter((d): d is Day => d !== null);
    const start = startOf(b, cleared.length > 0 ? Math.max(...cleared) : null);
    const first = ownFirstDay(b, start);
    const done = completionOf(b);
    if (first !== null) days.push(first);
    if (done !== null) days.push(done);
  }
  for (const t of project.things) {
    const ended = dayOf(t.ended?.day);
    if (ended !== null) days.push(ended);
  }
  return days.length > 0 ? Math.min(...days) : null;
}

export interface PlanningOutline {
  project: string;
  thing: string;
  lots: string[];
  windows: [Day, Day][];
}

export interface HistoryPlan {
  buildings: BuildingPlan[];
  lots: Map<string, LotPlan>;
  outlines: PlanningOutline[];
}

/** Every building's plan (a oneBuilding group once, under the permit with a shape), lot and outline. */
export function planHistory(f: HistoryFile): HistoryPlan {
  const contexts = lotContexts(f);
  const keep = (group: NewBuilding[]) =>
    (group.find((b) => f.shapes.buildings[b.id] !== undefined) ?? group[0]).id;
  const buildings: BuildingPlan[] = [];
  const outlines: PlanningOutline[] = [];
  for (const p of f.record.projects) {
    for (const b of buildingsOf(p.things, keep)) {
      const [first, ...rest] = b.lots.map((l) => contexts.get(l)!);
      buildings.push(planBuilding(b, first, rest));
    }
    const end = projectEndOf(p, contexts);
    for (const t of p.things) {
      if (t.kind !== 'case') continue;
      const windows = planningWindows(t, end);
      if (windows.length > 0) outlines.push({ project: p.id, thing: t.id, lots: t.lots, windows });
    }
  }
  const lots = new Map<string, LotPlan>();
  for (const [lot, ctx] of contexts) lots.set(lot, planLot(ctx, buildings));
  return { buildings, lots, outlines };
}
