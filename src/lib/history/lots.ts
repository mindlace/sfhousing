/**
 * The looks of a lot, from the record (docs/dev/history-page.md, "The rules"). A lot's story is
 * built once, in `lotContexts`: which buildings stand on it and when (from their arrival to their
 * end), which share it, what ended each, and when the lot's surveyed (tile) building stands. The
 * building's end, the looks, the hides and the hand-over all read from it. One look at a time:
 * flat looks show only while no building of the lot is drawn. Pure: no clock, no IO, no map code
 * beyond the named constants and types.
 */
import { COMPLETE_HOLD_DAYS } from '$lib/map/timelapse/constants';
import { LOT_LOOK, type HideEntry, type LotLookKind } from '$lib/map/types';
import { OPEN_DAY } from '$lib/timelapse/time';
import { dayOfText, knownFrom, type Day, type DayText } from './days';
import type { HistoryFile, LotFacts, NewBuilding, Project, Thing } from './file';
import {
  MARK_HOLD_DAYS,
  QUIET_DAYS,
  TAG_DAYS,
  arrivalOf,
  buildingsOf,
  completionOf,
  oneBuildingGroup,
  ownFirstDay,
  planBuilding,
  planningWindows,
  startOf,
  type BuildingPlan,
  type Start
} from './phases';

/** The ruler's first day, 1 January 2005; what stood before shows from here. */
export const RULER_START_DAY = dayOfText('2005-01-01');

/** A day a lot was cleared: a demolition completed, or a clearing seen in images. */
export interface Removal {
  day: Day;
  /** Where it falls among the buildings: a demolition's issue (else completion), an image's day. */
  key: Day;
  kind: 'demolition' | 'clearing';
  project: string;
}

/** One building as the lots' stories see it; the same object on each of its lots. */
export interface StoryBuilding {
  id: string;
  /** Every permit of its oneBuilding group. */
  members: string[];
  project: string;
  lots: string[];
  /** The clearing before it (the latest among its lots): work seen before it is demolition work. */
  clearedOn: Day | null;
  start: Start | null;
  arrival: Day | null;
  completed: Day | null;
  firstDay: Day | null;
  /** It shares one of its lots with a standing building: it hides nothing on any of them. */
  shared: boolean;
  /** The removal after its completion, or the next building's arrival, that ended it. */
  end: Day | null;
  /** OPEN_DAY, or its end, or the tile hand-over plus COMPLETE_HOLD_DAYS. */
  drawnUntil: Day;
}

export interface LotStory {
  /** Every building on the lot, each oneBuilding group once. */
  buildings: StoryBuilding[];
  /** Those that stand on the lot: arrived and not shared. */
  own: StoryBuilding[];
  removals: Removal[];
  /** When the tile building stands, [from, to): -Infinity and OPEN_DAY for open ends. */
  tile: { from: number; to: Day } | null;
  /** With nothing recorded next: the removal after which the tile building stands. */
  unknownNext: Removal | null;
}

export interface LotContext {
  lot: string;
  /** The lot's tile roof in metres; null with no tile building. */
  tileTopM: number | null;
  tileSurveyDay: Day;
  /** Every thing on the lot, in the file's order. */
  things: Thing[];
  facts: LotFacts | undefined;
  /** Some building on the lot shares this lot with a standing building (`isShared`). */
  shared: boolean;
  /** The lot's last clearing: the clearing before its last building, else its last removal. */
  clearedOn: Day | null;
  story: LotStory;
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
const minOf = (days: number[], none: number) => (days.length > 0 ? Math.min(...days) : none);
const maxOf = (days: number[], none: number) => (days.length > 0 ? Math.max(...days) : none);

/**
 * The lot's removals: each completed demolition, and each clearing the images saw (the lot's own
 * facts, and its buildings' old-building-gone and site-cleared).
 */
export function removalsOf(things: Thing[], facts: LotFacts | undefined): Removal[] {
  const firstProject =
    things.find((t) => t.kind === 'building')?.project ?? things[0]?.project ?? '';
  const out: Removal[] = [];
  const seen = (day: Day, project: string) =>
    out.push({ day, key: day, kind: 'clearing', project });
  if (facts?.cleared) seen(knownFrom(facts.cleared), firstProject);
  if (facts?.oldBuildingGone) seen(knownFrom(facts.oldBuildingGone), firstProject);
  for (const t of things) {
    if (t.kind === 'building')
      for (const e of t.images)
        if (e.event === 'old-building-gone' || e.event === 'site-cleared')
          seen(knownFrom(e.by), t.project);
    if (t.kind === 'demolition' && t.completed) {
      const day = dayOfText(t.completed);
      out.push({ day, key: dayOf(t.issued) ?? day, kind: 'demolition', project: t.project });
    }
  }
  return out.sort((x, y) => x.day - y.day);
}

/**
 * The clearing before a building on one lot: among the removals of its stretch (after the lot's
 * previous completion, up to its own), the first image, else the last demolition.
 */
export function eraClearing(
  completed: Day | null,
  others: (Day | null)[],
  removals: Removal[]
): Day | null {
  const own = completed ?? Infinity;
  const previous = maxOf(
    others.filter((d): d is Day => d !== null && d < own),
    -Infinity
  );
  const era = removals.filter((r) => r.key > previous && r.key <= own);
  const images = era.filter((r) => r.kind === 'clearing').map((r) => r.day);
  if (images.length > 0) return Math.min(...images);
  const demolitions = era.map((r) => r.day);
  return demolitions.length > 0 ? Math.max(...demolitions) : null;
}

interface Candidate {
  arrival: Day | null;
  firstDay: Day | null;
  completed: Day | null;
  members: string[];
}

/**
 * A building shares a lot when another building was delivered on it before this one's arrival
 * (else its first stage) and nothing removed it between: no demolition completed or clearing seen
 * after that delivery that belongs before this building (up to its completion).
 */
export function sharesLot(b: Candidate, others: Candidate[], removals: Removal[]): boolean {
  const own = b.arrival ?? b.firstDay;
  if (own === null) return false;
  return others.some((a) => {
    if (a.members.some((id) => b.members.includes(id))) return false;
    if (a.completed === null || a.completed >= own) return false;
    const done = a.completed;
    return !removals.some((r) => r.day > done && r.key <= (b.completed ?? Infinity));
  });
}

/** The candidates among `things` on one lot, with no facts and no other lots. */
function candidatesOf(things: Thing[], removals: Removal[]): Candidate[] {
  const buildings = buildingsOf(things);
  const completions = buildings.map(completionOf);
  return buildings.map((b, i) => {
    const others = completions.filter((_, j) => j !== i);
    const start = startOf(b, eraClearing(completions[i], others, removals));
    return {
      arrival: arrivalOf(start, completions[i]),
      firstDay: ownFirstDay(b, start),
      completed: completions[i],
      members: oneBuildingGroup(b, things).map((m) => m.id)
    };
  });
}

/** True when some building on the lot shares it (`sharesLot`), from the lot's things alone. */
export function isShared(lot: string, things: Thing[]): boolean {
  const onLot = things.filter((t) => t.lots.includes(lot));
  const removals = removalsOf(onLot, undefined);
  const candidates = candidatesOf(onLot, removals);
  return candidates.some((b) => sharesLot(b, candidates, removals));
}

/**
 * A building's end on one lot: the first removal after its completion that does not belong
 * before it (a demolition issued before its completion belongs to the time before its start), or
 * the next standing building's arrival, whichever is first. Null for one never completed.
 */
export function endOn(b: StoryBuilding, own: StoryBuilding[], removals: Removal[]): Day | null {
  if (b.completed === null) return null;
  const done = b.completed;
  const days = [
    ...removals.filter((r) => r.day > done && r.key > done).map((r) => r.day),
    ...own.filter((o) => o !== b && o.arrival !== null && o.arrival > done).map((o) => o.arrival!)
  ];
  return days.length > 0 ? Math.min(...days) : null;
}

/**
 * Where the tile building is the new one: the buildings standing on the lot on the survey day, all
 * completed by then, hand over on the last completion among them. Null otherwise.
 */
export function handOverOn(own: StoryBuilding[], surveyDay: Day): Day | null {
  const standing = own.filter((b) => b.arrival! <= surveyDay && (b.end ?? OPEN_DAY) > surveyDay);
  if (standing.length === 0) return null;
  if (standing.some((b) => b.completed === null || b.completed > surveyDay)) return null;
  return Math.max(...standing.map((b) => b.completed!));
}

/** Sorted, merged [from, to) stretches. */
function merged(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, z] of [...spans].filter(([a, z]) => z > a).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], z);
    else out.push([a, z]);
  }
  return out;
}

/**
 * When the tile building stands. On the survey day:
 * - buildings stand, all completed: they are the tile building, which stands from their last
 *   drawn day until the first of them ends;
 * - buildings stand, one unfinished: the tile building is the old one, standing in the stretch
 *   before them until the lot is cleared or they arrive;
 * - none stands: the tile building stands from the last removal by the survey (else from the
 *   stretch's start) until the next removal or arrival. With no building after, and a removal by
 *   the survey, what came next is not recorded (unknown next).
 */
export function tileWindowOf(
  own: StoryBuilding[],
  removals: Removal[],
  surveyDay: Day
): { from: number; to: Day; unknownNext: Removal | null } {
  const built = merged(own.map((b) => [b.arrival!, b.end ?? OPEN_DAY]));
  const comp = built.find(([a, z]) => a <= surveyDay && surveyDay < z);
  if (comp) {
    const standing = own.filter((b) => b.arrival! <= surveyDay && (b.end ?? OPEN_DAY) > surveyDay);
    if (handOverOn(own, surveyDay) !== null)
      return {
        from: Math.max(...standing.map((b) => b.drawnUntil)),
        to: Math.min(...standing.map((b) => b.end ?? OPEN_DAY)),
        unknownNext: null
      };
    const from = maxOf(
      built.filter(([, z]) => z <= comp[0]).map(([, z]) => z),
      -Infinity
    );
    const cleared = removals.filter((r) => r.day >= from && r.day < comp[0]).map((r) => r.day);
    return { from, to: minOf(cleared, comp[0]), unknownNext: null };
  }
  const gapFrom = maxOf(
    built.filter(([, z]) => z <= surveyDay).map(([, z]) => z),
    -Infinity
  );
  const gapTo = minOf(
    built.filter(([a]) => a > surveyDay).map(([a]) => a),
    OPEN_DAY
  );
  const last = removals.filter((r) => r.day >= gapFrom && r.day <= surveyDay).at(-1);
  const next = removals.find((r) => r.day > surveyDay && r.day < gapTo);
  return {
    from: last?.day ?? gapFrom,
    to: next?.day ?? gapTo,
    unknownNext: gapTo === OPEN_DAY && last ? last : null
  };
}

/** Every lot the file names, with what is on it and its story. */
export function lotContexts(f: HistoryFile): Map<string, LotContext> {
  const surveyDay = dayOfText(f.shapes.tileSurveyDay);
  const thingsOn = new Map<string, Thing[]>();
  for (const lot of Object.keys(f.shapes.lots)) thingsOn.set(lot, []);
  for (const p of f.record.projects)
    for (const t of p.things)
      for (const lot of t.lots) {
        if (!thingsOn.has(lot)) thingsOn.set(lot, []);
        thingsOn.get(lot)!.push(t);
      }
  const facts = new Map(f.record.lots.map((l) => [l.lot, l]));
  const removals = new Map<string, Removal[]>();
  for (const [lot, things] of thingsOn) removals.set(lot, removalsOf(things, facts.get(lot)));

  // Every building once, each oneBuilding group under the permit that has a shape.
  const keep = (group: NewBuilding[]) =>
    (group.find((b) => f.shapes.buildings[b.id] !== undefined) ?? group[0]).id;
  const all: { b: NewBuilding; s: StoryBuilding }[] = [];
  for (const p of f.record.projects)
    for (const b of buildingsOf(p.things, keep))
      all.push({
        b,
        s: {
          id: b.id,
          members: oneBuildingGroup(b, p.things).map((m) => m.id),
          project: p.id,
          lots: b.lots,
          clearedOn: null,
          start: null,
          arrival: null,
          completed: completionOf(b),
          firstDay: null,
          shared: false,
          end: null,
          drawnUntil: OPEN_DAY
        }
      });
  const onLot = new Map<string, StoryBuilding[]>();
  for (const lot of thingsOn.keys()) onLot.set(lot, []);
  for (const { s } of all) for (const lot of s.lots) onLot.get(lot)!.push(s);

  // The start and arrival, from the clearing before each building.
  for (const { b, s } of all) {
    const clearings = s.lots
      .map((lot) =>
        eraClearing(
          s.completed,
          onLot
            .get(lot)!
            .filter((o) => o !== s)
            .map((o) => o.completed),
          removals.get(lot)!
        )
      )
      .filter((d): d is Day => d !== null);
    s.clearedOn = clearings.length > 0 ? Math.max(...clearings) : null;
    s.start = startOf(b, s.clearedOn);
    s.arrival = arrivalOf(s.start, s.completed);
    s.firstDay = ownFirstDay(b, s.start);
  }
  // Sharing: on any of its lots.
  for (const { s } of all)
    s.shared = s.lots.some((lot) => sharesLot(s, onLot.get(lot)!, removals.get(lot)!));
  const ownOn = (lot: string) => onLot.get(lot)!.filter((o) => !o.shared && o.arrival !== null);
  // The end: the first, over its lots.
  for (const { s } of all) {
    if (s.shared || s.arrival === null) continue;
    const ends = s.lots
      .map((lot) => endOn(s, ownOn(lot), removals.get(lot)!))
      .filter((d): d is Day => d !== null);
    s.end = ends.length > 0 ? Math.min(...ends) : null;
  }
  // The hand-over: the tile building takes over COMPLETE_HOLD_DAYS after it, on any tile lot.
  const handOver = new Map<StoryBuilding, Day>();
  const handedOver: StoryBuilding[][] = [];
  for (const lot of thingsOn.keys()) {
    if ((f.shapes.lots[lot]?.tileTopM ?? null) === null) continue;
    const own = ownOn(lot);
    const day = handOverOn(own, surveyDay);
    if (day === null) continue;
    const standing = own.filter((s) => s.arrival! <= surveyDay && (s.end ?? OPEN_DAY) > surveyDay);
    // The tile building takes over once no other building of the lot is drawn there.
    const others = own.filter((s) => !standing.includes(s) && s.arrival! <= surveyDay);
    const takeOver = Math.max(day + COMPLETE_HOLD_DAYS, ...others.map((s) => s.end ?? OPEN_DAY));
    for (const s of standing) handOver.set(s, Math.max(handOver.get(s) ?? -Infinity, takeOver));
    handedOver.push(standing);
  }
  for (const { s } of all)
    if (!s.shared && s.arrival !== null)
      s.drawnUntil = Math.min(s.end ?? OPEN_DAY, handOver.get(s) ?? OPEN_DAY);
  // The buildings that hand over together on a lot leave together, also across their lots.
  for (let changed = true; changed;) {
    changed = false;
    for (const standing of handedOver) {
      const last = Math.max(...standing.map((s) => s.drawnUntil));
      for (const s of standing) {
        const until = Math.min(s.end ?? OPEN_DAY, last);
        if (until > s.drawnUntil) {
          s.drawnUntil = until;
          changed = true;
        }
      }
    }
  }

  const out = new Map<string, LotContext>();
  for (const [lot, things] of thingsOn) {
    const tileTopM = f.shapes.lots[lot]?.tileTopM ?? null;
    const own = ownOn(lot);
    const lotRemovals = removals.get(lot)!;
    const window = tileTopM === null ? null : tileWindowOf(own, lotRemovals, surveyDay);
    const lastBuilding = onLot
      .get(lot)!
      .filter((s) => s.clearedOn !== null)
      .sort((x, y) => (x.completed ?? Infinity) - (y.completed ?? Infinity))
      .at(-1);
    out.set(lot, {
      lot,
      tileTopM,
      tileSurveyDay: surveyDay,
      things,
      facts: facts.get(lot),
      shared: onLot.get(lot)!.some((s) => sharesLot(s, onLot.get(lot)!, lotRemovals)),
      clearedOn: lastBuilding?.clearedOn ?? lotRemovals.at(-1)?.day ?? null,
      story: {
        buildings: onLot.get(lot)!,
        own,
        removals: lotRemovals,
        tile: window ? { from: window.from, to: window.to } : null,
        unknownNext: window?.unknownNext ?? null
      }
    });
  }
  return out;
}

/** The stretches a lot's standing buildings are drawn: [arrival, drawnUntil). */
function drawnSpans(story: LotStory): [number, number][] {
  return merged(story.own.map((b) => [b.arrival!, b.drawnUntil]));
}

/** `spans` less `cut`. */
function without(spans: [number, number][], cut: [number, number][]): [number, number][] {
  let out = spans.filter(([a, z]) => z > a);
  for (const [ca, cz] of cut)
    out = out.flatMap(
      ([a, z]): [number, number][] =>
        [
          [a, Math.min(z, ca)],
          [Math.max(a, cz), z]
        ].filter(([x, y]) => y > x) as [number, number][]
    );
  return out;
}

/**
 * When the lot's tile building is hidden: whenever it does not stand (`tileWindowOf`), and while
 * one of the lot's own buildings is drawn. Buildings that share a lot hide nothing on any lot.
 * Entries do not overlap and start no earlier than the ruler.
 */
export function hidesOf(ctx: LotContext): HideEntry[] {
  const tile = ctx.story.tile;
  if (tile === null) return [];
  const standing = without([[tile.from, tile.to]], drawnSpans(ctx.story));
  const hidden = without([[RULER_START_DAY, OPEN_DAY]], standing);
  return hidden.map(([a, z]) =>
    z >= OPEN_DAY ? { parcelId: ctx.lot, day: a } : { parcelId: ctx.lot, day: a, until: z }
  );
}

/** A flat look and its mark, the same days. */
function withMark(look: LotLook): LotLook[] {
  return [look, { ...look, kind: LOT_LOOK.mark, markOf: look.kind }];
}

type FlatKind = 'before' | 'tape' | 'cleared';
const FLAT_LOOK: Record<FlatKind, LotLookKind> = {
  before: LOT_LOOK.before,
  tape: LOT_LOOK.demolition,
  cleared: LOT_LOOK.cleared
};

/**
 * Before, tape and cleared, one at a time, read in day order: a demolition's issue tapes the lot,
 * a removal clears it, and a building's arrival or the tile building standing ends both. What stood
 * before shows from the ruler where something says a building stood or was replaced. A tape with
 * nothing after it leaves after QUIET_DAYS. Flat looks show only while none of the lot's buildings
 * is drawn; before and cleared never while the tile building stands.
 */
export function flatLooksOf(ctx: LotContext): LotLook[] {
  const { story } = ctx;
  const demolitions = ctx.things.filter((t) => t.kind === 'demolition');
  type Step = { day: number; rank: number; to: FlatKind | null; project: string | null };
  const steps: Step[] = [
    ...demolitions
      .filter((d) => d.issued)
      .map((d) => ({
        day: dayOfText(d.issued!),
        rank: 0,
        to: 'tape' as const,
        project: d.project
      })),
    ...story.removals.map((r) => ({
      day: r.day,
      rank: 1,
      to: 'cleared' as const,
      project: r.project
    })),
    ...(story.tile && story.tile.from > -Infinity
      ? [{ day: story.tile.from, rank: 2, to: null, project: null }]
      : []),
    ...story.own.map((b) => ({ day: b.arrival!, rank: 3, to: null, project: null }))
  ].sort((x, y) => x.day - y.day || x.rank - y.rank);
  const something = story.own.length > 0 || story.removals.length > 0 || demolitions.length > 0;
  const firstProject =
    [...story.own].sort((x, y) => x.arrival! - y.arrival!)[0]?.project ??
    demolitions[0]?.project ??
    story.removals[0]?.project ??
    '';
  const segments: { kind: FlatKind; from: number; to: number; project: string }[] = [];
  let look: FlatKind | null = something ? 'before' : null;
  let from = -Infinity;
  let project = firstProject;
  for (const step of steps) {
    const next: FlatKind | null =
      step.to === 'tape' ? (look === null || look === 'before' ? 'tape' : look) : step.to;
    if (next === look) continue;
    if (look !== null) segments.push({ kind: look, from, to: step.day, project });
    look = next;
    from = step.day;
    project = step.project ?? project;
  }
  if (look !== null)
    segments.push({
      kind: look,
      from,
      to: look === 'tape' ? from + QUIET_DAYS : OPEN_DAY,
      project
    });

  const drawn = drawnSpans(story);
  const tile: [number, number][] = story.tile ? [[story.tile.from, story.tile.to]] : [];
  const looks: LotLook[] = [];
  for (const seg of segments) {
    let pieces = without([[Math.max(seg.from, RULER_START_DAY), seg.to]], drawn);
    if (seg.kind !== 'tape') pieces = without(pieces, tile);
    for (const [a, z] of pieces)
      looks.push(...withMark({ kind: FLAT_LOOK[seg.kind], from: a, to: z, project: seg.project }));
  }
  if (story.unknownNext) {
    const u = story.unknownNext;
    looks.push({
      kind: LOT_LOOK.mark,
      markOf: u.kind === 'demolition' ? LOT_LOOK.demolition : LOT_LOOK.cleared,
      from: u.day,
      to: u.day + MARK_HOLD_DAYS,
      project: u.project
    });
  }
  return looks;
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
 * The mark a building on a shared lot takes. The map's marks stand for flat looks only, so for now
 * it is the before mark (a hollow square); Task 8 gives the map a mark of its own.
 */
const SHARED_MARK: LotLookKind = LOT_LOOK.before;

/**
 * A building on a shared lot: a mark on its first lot from its arrival to COMPLETE_HOLD_DAYS after
 * its completion.
 */
export function sharedMarksOf(lot: string, plans: BuildingPlan[]): LotLook[] {
  return plans
    .filter((p) => p.shared && p.lots[0] === lot && p.arrival !== null)
    .map((p) => ({
      kind: LOT_LOOK.mark,
      markOf: SHARED_MARK,
      from: p.arrival!,
      to: p.completed === null ? OPEN_DAY : p.completed + COMPLETE_HOLD_DAYS,
      project: p.project
    }));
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
function panelNoteOf(ctx: LotContext, looks: LotLook[]): LotPlan['panelNote'] {
  if (ctx.story.buildings.some((b) => b.shared)) return 'shared';
  if (ctx.story.unknownNext) return 'next-not-recorded';
  if (!looks.some((l) => l.kind === LOT_LOOK.before)) return undefined;
  const stood =
    ctx.things.some((t) => t.kind === 'demolition') ||
    ctx.facts?.oldBuildingGone !== undefined ||
    ctx.things.some(
      (t) => t.kind === 'building' && t.images.some((e) => e.event === 'old-building-gone')
    );
  return stood ? 'stood-not-recorded' : 'not-recorded';
}

/** A lot's hide entries, looks and panel note, from its story and its buildings' plans. */
export function planLot(ctx: LotContext, plans: BuildingPlan[]): LotPlan {
  const onLot = plans.filter((p) => p.lots.includes(ctx.lot));
  const looks = [
    ...flatLooksOf(ctx),
    ...stalledLooksOf(onLot.filter((p) => !p.shared)),
    ...sharedMarksOf(ctx.lot, onLot),
    ...tagsOf(ctx)
  ].sort((x, y) => x.from - y.from || x.kind - y.kind);
  const hide = hidesOf(ctx);
  const panelNote = panelNoteOf(ctx, looks);
  return panelNote ? { hide, looks, panelNote } : { hide, looks };
}

/**
 * When a project's Planning outline leaves for good: its building's first stage of its own, its
 * completion, or any thing's stated ending, whichever comes first.
 */
export function projectEndOf(project: Project, contexts?: Map<string, LotContext>): Day | null {
  const days: Day[] = [];
  for (const b of buildingsOf(project.things)) {
    const story = contexts?.get(b.lots[0])?.story.buildings.find((s) => s.members.includes(b.id));
    const start = story ? story.start : startOf(b, null);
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
  const buildings: BuildingPlan[] = [];
  const outlines: PlanningOutline[] = [];
  const seen = new Set<string>();
  for (const p of f.record.projects) {
    for (const t of p.things) {
      if (t.kind !== 'building' || seen.has(t.id)) continue;
      const story = contexts.get(t.lots[0])!.story.buildings.find((s) => s.members.includes(t.id))!;
      for (const id of story.members) seen.add(id);
      const kept = p.things.find((k): k is NewBuilding => k.id === story.id)!;
      const [first, ...rest] = story.lots.map((l) => contexts.get(l)!);
      buildings.push(planBuilding(kept, first, rest));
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
