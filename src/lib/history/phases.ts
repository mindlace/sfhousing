/**
 * The phases of a new building, from the record (docs/dev/history-page.md, "The rules"): when it
 * starts, when it stalls and resumes, how many floors it shows, and the slots the map draws it in.
 * Pure: no clock, no IO, no map code beyond the named constants and types. Each rule is one
 * function, so the doc can cite it; the reason for each is the plan's decision it names
 * (docs/superpowers/plans/2026-12-16-history-page.html, "Decisions the spec left to the builder").
 */
import { FLOOR_CAP } from '$lib/map/timelapse/constants';
import { DYING_DAYS, OPEN_DAY } from '$lib/timelapse/time';
import type { Stage } from '$lib/timelapse/types';
import { dayOfText, knownFrom, type Day, type DayText, type Recorded } from './days';
import type { DocumentEvent, ImageEvent, NewBuilding, PlanningCase, Thing } from './file';
import type { LotContext } from './lots';

/** Start to delivery, by height: the history's medians over 2,295 delivered buildings. */
export const BUILD_MEDIAN_DAYS = [
  { maxStories: 3, days: 570 },
  { maxStories: 7, days: 662 },
  { maxStories: 12, days: 763 },
  { maxStories: Infinity, days: 963 }
] as const;
/** A Planning outline leaves after two years with no event. */
export const QUIET_DAYS = 730;
/** An alteration's homes tag shows this long from the City's completion day. */
export const TAG_DAYS = 180;
/** With nothing recorded next, a demolition's mark holds this long before the tile building. */
export const MARK_HOLD_DAYS = 180;

/** A building's start; `recorded` is an image's or a document's time as written, for the panel. */
export type Start = {
  day: Day;
  by: 'inspections' | 'images' | 'document' | 'authorised';
  recorded?: Recorded;
};

/** A pause in building work: [from, to), `to` OPEN_DAY while it lasts. */
export interface Stall {
  from: Day;
  to: Day;
}

export interface BuildingSlot {
  stages: Partial<Record<Stage, Day>>;
  end: { day: Day; kind: 0 | 1 | 2 };
  /** [from, to): the days the slot's parts are drawn. */
  window: [Day, Day];
  buildDays: number;
}

export interface BuildingPlan {
  /** The building thing; for a oneBuilding group, the permit that has a shape. */
  id: string;
  project: string;
  lots: string[];
  start: Start | null;
  /** The earlier of its start and its completion: from here it stands on its lots. */
  arrival: Day | null;
  /** Delivered, else finished-seen; null when neither. */
  completed: Day | null;
  /** The first stage of its own (filed, approved, issued, start or completed). */
  firstDay: Day | null;
  /** One per stretch of work; a stall ends one and a resumption opens the next. Empty if shared. */
  slots: BuildingSlot[];
  stalled: (Stall & { floors: number })[];
  shared: boolean;
  /** Its shape is by the lot, or none: it hides no tile building and has its mark (ruling R65). */
  flat: boolean;
  /** Flat on a lot over LARGE_LOT_M2: no slots and no drawn days, its mark only (ruling R93). */
  markOnly: boolean;
  /** Mark-only: [from, to) its slots would have shown (ruling R96), else null. */
  ghost: [Day, Day] | null;
  /**
   * [from, to): the days it stands drawn on its lots (`StoryBuilding.drawn`); a flat one's only
   * while the tile building is hidden. Its slots after its arrival are drawn on these days only.
   */
  drawnSpans: [Day, Day][];
  /**
   * OPEN_DAY, or its end: a removal after its completion (a demolition completed or a clearing
   * seen), the next building's arrival, or the tile hand-over plus COMPLETE_HOLD_DAYS.
   */
  drawnUntil: Day;
}

const dayOf = (text: DayText | null | undefined): Day | null => (text ? dayOfText(text) : null);

function earliest(days: (Day | null | undefined)[]): Day | null {
  let best: Day | null = null;
  for (const d of days) if (d !== null && d !== undefined && (best === null || d < best)) best = d;
  return best;
}

function latest(days: (Day | null | undefined)[]): Day | null {
  let best: Day | null = null;
  for (const d of days) if (d !== null && d !== undefined && (best === null || d > best)) best = d;
  return best;
}

/** The first image of one of `events` known on or after `from` (null: any). */
function firstImage(
  b: NewBuilding,
  events: ImageEvent['event'][],
  from: Day | null = null
): { day: Day; image: ImageEvent } | null {
  let found: { day: Day; image: ImageEvent } | null = null;
  for (const image of b.images) {
    if (!events.includes(image.event)) continue;
    const day = knownFrom(image.by);
    if (from !== null && day < from) continue;
    if (found === null || day < found.day) found = { day, image };
  }
  return found;
}

const documentDays = (b: NewBuilding, stated: DocumentEvent['stated']): Day[] =>
  b.documents.filter((d) => d.stated === stated).map((d) => knownFrom(d.by));

/** The median build days for a height; a building of unknown height takes the lowest band's. */
export function medianBuildDays(stories: number | null): number {
  const height = stories ?? 1;
  return BUILD_MEDIAN_DAYS.find((m) => height <= m.maxStories)!.days;
}

/** Drawn completed from the delivery, else from finished-seen (drawn, not counted). */
export function completionOf(b: NewBuilding): Day | null {
  return dayOf(b.delivered) ?? firstImage(b, ['finished-seen'])?.day ?? null;
}

/**
 * Work began by the inspections; else the earlier of work seen in images and a document's stated
 * ground-break, each known on or after the lot's clearing (before it, it is demolition work); else,
 * only for a building later delivered, authorised. Authorised is not a start: an undelivered
 * building with no sign of work has none. (Ruling of 17 December 2026: ground-broken is a start.)
 */
export function startOf(b: NewBuilding, clearedOn: Day | null): Start | null {
  if (b.workBegan) return { day: dayOfText(b.workBegan), by: 'inspections' };
  const seen = firstImage(b, ['work-seen', 'structure-seen'], clearedOn);
  const stated = b.documents
    .filter((d) => d.stated === 'ground-broken')
    .map((d) => ({ day: knownFrom(d.by), by: d.by }))
    .filter((d) => clearedOn === null || d.day >= clearedOn)
    .sort((x, y) => x.day - y.day)[0];
  if (seen && (!stated || seen.day <= stated.day))
    return { day: seen.day, by: 'images', recorded: seen.image.by };
  if (stated) return { day: stated.day, by: 'document', recorded: stated.by };
  if (b.authorised && b.delivered) return { day: dayOfText(b.authorised), by: 'authorised' };
  return null;
}

/**
 * Building work had begun by `stop`: the inspections say so, or a work-seen, structure-seen or
 * ground-broken-stated known on or after the lot's clearing and by the stop.
 */
export function buildingWorkBegun(b: NewBuilding, stop: Day, clearedOn: Day | null): boolean {
  if (b.workBegan && dayOfText(b.workBegan) <= stop) return true;
  const counts = (day: Day) => day <= stop && (clearedOn === null || day >= clearedOn);
  const seen = b.images.some(
    (e) => (e.event === 'work-seen' || e.event === 'structure-seen') && counts(knownFrom(e.by))
  );
  return seen || documentDays(b, 'ground-broken').some(counts);
}

/**
 * A stop is a stall only where building work had begun. A stop marked noWorkSeenBefore (no image
 * showed work before it) is the record's mark of none: images cannot begin it, only the
 * inspections or a document can.
 */
export function stopIsStall(
  b: NewBuilding,
  stop: Day,
  noWorkSeenBefore: boolean,
  clearedOn: Day | null
): boolean {
  if (!noWorkSeenBefore) return buildingWorkBegun(b, stop, clearedOn);
  const inspected = b.workBegan !== undefined && dayOfText(b.workBegan) <= stop;
  const stated = documentDays(b, 'ground-broken').some(
    (d) => d <= stop && (clearedOn === null || d >= clearedOn)
  );
  return inspected || stated;
}

/**
 * Stalls from a document's pause or a work-stopped image, after the start, where building work had
 * begun; each ends at the next resumption (stated or seen), the completion, else stays open.
 */
export function stallsOf(b: NewBuilding, start: Start | null, clearedOn: Day | null): Stall[] {
  if (!start) return [];
  const stops = [
    ...b.images
      .filter((e) => e.event === 'work-stopped')
      .map((e) => ({ day: knownFrom(e.by), noWorkSeenBefore: e.noWorkSeenBefore === true })),
    ...documentDays(b, 'paused').map((day) => ({ day, noWorkSeenBefore: false }))
  ].sort((x, y) => x.day - y.day);
  const resumes = [
    ...b.images.filter((e) => e.event === 'work-resumed').map((e) => knownFrom(e.by)),
    ...documentDays(b, 'resumed')
  ];
  const done = completionOf(b);
  const stalls: Stall[] = [];
  let busyUntil = -Infinity;
  for (const stop of stops) {
    if (stop.day < busyUntil || stop.day < start.day) continue;
    if (done !== null && stop.day >= done) continue;
    if (!stopIsStall(b, stop.day, stop.noWorkSeenBefore, clearedOn)) continue;
    // A resumption on the stop's own day makes no stall.
    const to = earliest([...resumes.filter((d) => d >= stop.day), done]) ?? OPEN_DAY;
    if (to <= stop.day) continue;
    stalls.push({ from: stop.day, to });
    busyUntil = to;
  }
  return stalls;
}

/**
 * The day floors begin to fill. Images override the estimate as far as they can say: a building
 * any image reads fills only from its structure-seen, and one never completed fills not at all.
 */
export function floorOrigin(b: NewBuilding, start: Start): Day | null {
  if (!b.imageRead) return start.day;
  if (completionOf(b) === null) return null;
  const structure = firstImage(b, ['structure-seen']);
  return structure ? Math.max(structure.day, start.day) : null;
}

/** Days of `stalls` that fall in [from, to). */
function pausedDays(stalls: Stall[], from: Day, to: Day): number {
  let paused = 0;
  for (const s of stalls) paused += Math.max(0, Math.min(s.to, to) - Math.max(s.from, from));
  return paused;
}

/**
 * Days to fill to FLOOR_CAP: a completed building reaches the cap on its completion day, less any
 * stalls; an undelivered one takes the median for its height; one with no floors OPEN_DAY.
 */
export function buildDays(b: NewBuilding, start: Start, stalls: Stall[] = []): number {
  const origin = floorOrigin(b, start);
  if (origin === null) return OPEN_DAY;
  const done = completionOf(b);
  if (done === null) return medianBuildDays(b.stories);
  const run = done - origin - pausedDays(stalls, origin, done);
  return run > 0 ? run / FLOOR_CAP : medianBuildDays(b.stories);
}

/** The floors drawn on a day: an estimate, frozen through stalls, never past FLOOR_CAP. */
export function floorsDrawn(b: NewBuilding, at: Day, start: Start, stalls: Stall[] = []): number {
  const origin = floorOrigin(b, start);
  if (origin === null || at < origin) return 0;
  const elapsed = at - origin - pausedDays(stalls, origin, at);
  const share = Math.min(elapsed / buildDays(b, start, stalls), FLOOR_CAP);
  return Math.floor(share * (b.stories ?? 0));
}

/** The building things of `b`'s oneBuilding group among `things`, `b` among them. */
export function oneBuildingGroup(b: NewBuilding, things: Thing[]): NewBuilding[] {
  if (!b.oneBuilding) return [b];
  const ids = new Set([b.id, ...b.oneBuilding]);
  const group = things.filter(
    (t): t is NewBuilding =>
      t.kind === 'building' && (ids.has(t.id) || t.oneBuilding?.includes(b.id) === true)
  );
  return group.some((t) => t.id === b.id) ? group : [b, ...group];
}

const firstText = (texts: (DayText | undefined)[]): DayText | undefined =>
  texts.filter((t): t is DayText => t !== undefined).sort()[0];
const lastText = (texts: (DayText | undefined)[]): DayText | undefined =>
  texts
    .filter((t): t is DayText => t !== undefined)
    .sort()
    .at(-1);

/**
 * A oneBuilding group's main permit, the building's own: a new-construction permit first, then the
 * earliest filed (an unfiled one last), then by id (ruling of 17 December 2026).
 */
export function mainPermitOf(group: NewBuilding[]): NewBuilding {
  const rank = (b: NewBuilding) => [b.filedAs === 'building' ? 0 : 1, b.filed ?? '9999', b.id];
  return [...group].sort((x, y) => {
    const [a, b] = [rank(x), rank(y)];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
  })[0];
}

/**
 * A oneBuilding group as one building: the group's first filing, approval and issue; its work
 * began on the earliest day any of its permits' inspections say so (shoring and altered site
 * permits are work on that building), else its images' start, which are the group's together
 * (ruling of 17 December 2026, R58); the main permit's (`mainPermitOf`) authorisation and
 * delivery, else the group's first, so a later sign or revision permit never moves a delivery the
 * main permit gives; its images and documents, the tallest height; `id` names the permit kept.
 */
export function mergeOneBuilding(group: NewBuilding[], id: string): NewBuilding {
  if (group.length === 1) return group[0];
  const kept = group.find((b) => b.id === id) ?? group[0];
  const main = mainPermitOf(group);
  const pick = (key: 'filed' | 'approved' | 'issued' | 'authorised' | 'workBegan' | 'delivered') =>
    (key === 'authorised' || key === 'delivered' ? main[key] : undefined) ??
    firstText(group.map((b) => b[key]));
  const seenDocuments = new Set<string>();
  const allEnded = group.every((b) => b.ended !== undefined);
  return {
    ...kept,
    lots: [...new Set(group.flatMap((b) => b.lots))],
    filed: pick('filed'),
    approved: pick('approved'),
    issued: pick('issued'),
    authorised: pick('authorised'),
    workBegan: pick('workBegan'),
    delivered: pick('delivered'),
    certificates: group.flatMap((b) => b.certificates),
    images: group.flatMap((b) => b.images),
    documents: group
      .flatMap((b) => b.documents)
      .filter((d) => {
        const key = JSON.stringify(d);
        if (seenDocuments.has(key)) return false;
        seenDocuments.add(key);
        return true;
      }),
    imageRead: group.some((b) => b.imageRead),
    stories: latest(group.map((b) => b.stories)),
    finalCertificate: lastText(group.map((b) => b.finalCertificate)),
    ended: allEnded ? endingOf(group) : undefined
  };
}

/** A group's ending: the earliest dated one, else an undated one. */
function endingOf(group: NewBuilding[]): NewBuilding['ended'] {
  const endings = group.map((b) => b.ended!);
  const dated = endings.filter((e) => e.day !== null).sort((x, y) => x.day!.localeCompare(y.day!));
  return dated[0] ?? endings[0];
}

/** The new buildings among `things`, each oneBuilding group once; `keep` picks a group's id. */
export function buildingsOf(
  things: Thing[],
  keep: (group: NewBuilding[]) => string = (group) => group[0].id
): NewBuilding[] {
  const done = new Set<string>();
  const out: NewBuilding[] = [];
  for (const t of things) {
    if (t.kind !== 'building' || done.has(t.id)) continue;
    const group = oneBuildingGroup(t, things);
    for (const member of group) done.add(member.id);
    out.push(mergeOneBuilding(group, keep(group)));
  }
  return out;
}

/** The first stage of its own a building has to draw: filed, approved, issued, start, completed. */
export function ownFirstDay(b: NewBuilding, start: Start | null): Day | null {
  return earliest([
    dayOf(b.filed),
    dayOf(b.approved),
    dayOf(b.issued),
    start?.day,
    completionOf(b)
  ]);
}

/** When a building arrives on its lot: the earlier of its start and its completion. */
export function arrivalOf(start: Start | null, completed: Day | null): Day | null {
  return earliest([start?.day, completed]);
}

/**
 * The stages from the record: filed the earliest of the project's case filing and the permit's;
 * entitled the approval; permitIssued the issue; construction the day floors begin; complete the
 * completion.
 */
export function stagesOf(
  b: NewBuilding,
  cases: PlanningCase[],
  start: Start | null
): Partial<Record<Stage, Day>> {
  const stages: Partial<Record<Stage, Day>> = {};
  const filed = earliest([dayOf(b.filed), ...cases.map((c) => dayOf(c.filed))]);
  const entitled = dayOf(b.approved) ?? earliest(cases.map((c) => dayOf(c.approved)));
  const construction = start ? (floorOrigin(b, start) ?? start.day) : null;
  const complete = completionOf(b);
  if (filed !== null) stages.filed = filed;
  if (entitled !== null) stages.entitled = entitled;
  if (b.issued) stages.permitIssued = dayOfText(b.issued);
  if (construction !== null) stages.construction = construction;
  if (complete !== null) stages.complete = complete;
  return stages;
}

/** Completed wins over a stated ending (drawn completed); else the dated ending fades; else open. */
export function endOf(b: NewBuilding): BuildingSlot['end'] {
  const done = completionOf(b);
  if (done !== null) return { day: done, kind: 1 };
  const ended = dayOf(b.ended?.day);
  if (ended !== null) return { day: ended, kind: 2 };
  return { day: OPEN_DAY, kind: 0 };
}

/**
 * The map holds a pause by splitting: a stall ends one slot, and a resumption opens the next,
 * whose construction day moves later by the pauses so far, so its floors go on where they stopped.
 */
export function slotsOf(
  stages: Partial<Record<Stage, Day>>,
  end: BuildingSlot['end'],
  from: Day,
  stalls: Stall[],
  drawnUntil: Day,
  days: number
): BuildingSlot[] {
  const slots: BuildingSlot[] = [];
  const add = (a: Day, z: Day, shift: number) => {
    if (z <= a) return;
    const shifted = { ...stages };
    if (shifted.construction !== undefined) shifted.construction += shift;
    slots.push({ stages: shifted, end, window: [a, z], buildDays: days });
  };
  // Only the paused days after the floors' first day move the construction day.
  const origin = stages.construction ?? from;
  let open: Day | null = from;
  let shift = 0;
  for (const s of stalls) {
    if (open === null) break;
    add(open, Math.min(s.from, drawnUntil), shift);
    if (s.to === OPEN_DAY) open = null;
    else {
      shift += Math.max(0, s.to - Math.max(s.from, origin));
      open = s.to;
    }
  }
  if (open !== null) add(open, drawnUntil, shift);
  return slots;
}

/**
 * Everything the map needs to draw one new building. `ctx` is its first lot's context and
 * `otherLots` the rest; a oneBuilding member is planned as its whole group, under its own id. Its
 * start, arrival, sharing and end come from the lots' stories (`lotContexts`), built once.
 */
export function planBuilding(
  b: NewBuilding,
  ctx: LotContext,
  otherLots: LotContext[] = []
): BuildingPlan {
  const lots = [ctx, ...otherLots];
  const things = lots.flatMap((l) => l.things);
  const group = oneBuildingGroup(b, things);
  const building = mergeOneBuilding(group, b.id);
  const members = new Set(group.map((g) => g.id));
  const story = ctx.story.buildings.find((s) => s.members.some((id) => members.has(id)));
  if (!story) throw new Error(`${b.id} is not on lot ${ctx.lot}`);
  const { start, clearedOn, shared, flat, markOnly, drawnUntil } = story;
  const stalls = stallsOf(building, start, clearedOn);
  const firstDay = ownFirstDay(building, start);
  const cases = things.filter(
    (t): t is PlanningCase => t.kind === 'case' && t.project === building.project
  );
  const stages = stagesOf(building, [...new Set(cases)], start);
  const days = start ? buildDays(building, start, stalls) : medianBuildDays(building.stories);
  const end = endOf(building);
  const would =
    shared || firstDay === null ? [] : slotsOf(stages, end, firstDay, stalls, drawnUntil, days);
  const slots = markOnly ? [] : would;
  // A mark-only building's ghost days, for its mark (ruling R96): its slots' first day to their
  // last, or to the end of its dying look after its ending.
  const ghost: [Day, Day] | null =
    markOnly && would.length > 0
      ? [
          would[0].window[0],
          Math.min(would.at(-1)!.window[1], end.kind === 2 ? end.day + DYING_DAYS : OPEN_DAY)
        ]
      : null;
  return {
    id: building.id,
    project: building.project,
    lots: building.lots,
    start,
    arrival: story.arrival,
    completed: story.completed,
    firstDay,
    slots: flat ? slotsWithin(slots, story.arrival, story.drawn) : slots,
    // A stall ends with the building (it leaves at drawnUntil).
    stalled: stalls
      .filter((st) => st.from < drawnUntil)
      .map((st) => ({
        ...st,
        to: Math.min(st.to, drawnUntil),
        floors: start ? floorsDrawn(building, st.from, start, stalls) : 0
      })),
    shared,
    flat,
    markOnly,
    ghost,
    drawnSpans: story.drawn,
    drawnUntil
  };
}

/**
 * A flat building's slots: as they are before its arrival (its permit's stages), and from its
 * arrival only on the days it is drawn, a slot cut where those days break (ruling R65).
 */
function slotsWithin(slots: BuildingSlot[], arrival: Day | null, drawn: [Day, Day][]) {
  const keep: [number, number][] = [];
  for (const [a, z] of [[-Infinity, arrival ?? Infinity], ...drawn].sort((x, y) => x[0] - y[0])) {
    const last = keep.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], z);
    else keep.push([a, z]);
  }
  return slots.flatMap((slot) =>
    keep
      .map(([a, z]): [Day, Day] => [Math.max(a, slot.window[0]), Math.min(z, slot.window[1])])
      .filter(([a, z]) => z > a)
      .map((window) => ({ ...slot, window }))
  );
}

/**
 * A case with homes applied for shows a Planning outline from its filing; it leaves after
 * QUIET_DAYS with no event and returns at the next, and leaves for good at the project's end (its
 * building's first stage of its own, a delivery or an ending) or its own ending.
 */
export function planningWindows(c: PlanningCase, projectEnd: Day | null): [Day, Day][] {
  if (c.homesAppliedFor <= 0) return [];
  const days = [
    ...new Set([c.filed, c.approved, ...c.events].filter((t) => t !== undefined).map(dayOfText))
  ].sort((x, y) => x - y);
  if (days.length === 0) return [];
  const windows: [Day, Day][] = [];
  let from = days[0];
  let last = days[0];
  for (const d of days.slice(1)) {
    if (d >= last + QUIET_DAYS) {
      windows.push([from, last + QUIET_DAYS]);
      from = d;
    }
    last = d;
  }
  windows.push([from, last + QUIET_DAYS]);
  const stop = earliest([projectEnd, dayOf(c.ended?.day)]);
  if (stop === null) return windows;
  return windows.filter(([a]) => a < stop).map(([a, z]): [Day, Day] => [a, Math.min(z, stop)]);
}
