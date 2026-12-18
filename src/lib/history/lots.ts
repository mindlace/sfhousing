/**
 * The looks of a lot, from the record (docs/dev/history-page.md, "The rules"). A lot's story is
 * built once, in `lotContexts`: which buildings stand on it and when (from their arrival to their
 * end), which share it, what ended each, and when the lot's surveyed (tile) building stands. The
 * building's end, the looks, the hides and the hand-over all read from it. One look at a time:
 * flat looks show only while no building of the lot is drawn. Pure: no clock, no IO, no map code
 * beyond the named constants and types.
 */
import { COMPLETE_HOLD_DAYS } from '$lib/map/timelapse/constants';
import { LOT_LOOK, SHARED_BUILDING_MARK, type HideEntry, type LotLookKind } from '$lib/map/types';
import { OPEN_DAY } from '$lib/timelapse/time';
import { dayOfText, earliestDay, knownFrom, type Day, type DayText } from './days';
import type { Demolition, HistoryFile, LotFacts, NewBuilding, Project, Thing } from './file';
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
  /** A demolition, a building's image, or the lot's own facts. */
  source: 'demolition' | 'image' | 'fact';
  /** The demolition's id, or the id of the building whose image it is. */
  thing?: string;
  /** An image: the first day its earlier image may fall on; null with no earlier image. */
  after?: Day | null;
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
  /**
   * Its shape is by the lot, or it has none: it takes no tile building off its lots (ruling R65),
   * and is drawn only where the tile building is hidden.
   */
  flat: boolean;
  /**
   * Flat, on a lot over LARGE_LOT_M2: its lot's outline would cover a park or a campus, so it is
   * never drawn, ghosts included, and shows by its mark (ruling R93).
   */
  markOnly: boolean;
  /**
   * [from, to): the days it stands drawn on its lots, from its arrival to drawnUntil; for a flat
   * one only while the tile building is hidden on one of its tile lots (all of them, with none).
   * Empty when shared or never arrived.
   */
  drawn: [number, number][];
  /** The removal after its completion, or the next building's arrival, that ended it. */
  end: Day | null;
  /** OPEN_DAY, or its end, or the tile hand-over plus COMPLETE_HOLD_DAYS. */
  drawnUntil: Day;
  /** The first sign of building work, raw (`firstSignOf`). */
  firstSign: Day | null;
  /** The last day the record gives it anything (`lastEventOf`). */
  lastEvent: Day | null;
  /** The demolitions that do not end it, by the file's `outlives` (ruling R85). */
  outlives: string[];
  /** Its shape stays drawn and never hands over to the tile building (ruling R87). */
  staysDrawn: boolean;
}

export interface LotStory {
  /** Every building on the lot, each oneBuilding group once. */
  buildings: StoryBuilding[];
  /** Those that stand on the lot: arrived and not shared. */
  own: StoryBuilding[];
  /** Those of `own` that are not flat: only they hide the tile building or hand it over. */
  solid: StoryBuilding[];
  /**
   * The removals that clear the ground: all of them, but on a lot over LARGE_LOT_M2 only those
   * before the end of a solid building of the lot (one rises after it or stands there; R70).
   */
  removals: Removal[];
  /** On a large lot, the removals that clear no ground: each shows by its own mark (R70, R73). */
  uncounted: Removal[];
  /** On a large lot, the demolitions whose tape shows by its own mark only (R70, R73). */
  groundless: Set<string>;
  /** When the tile building stands, [from, to): -Infinity and OPEN_DAY for open ends. */
  tile: { from: number; to: Day } | null;
  /**
   * Where an unfinished building left at another project's arrival and the lot would be bare:
   * the tile building stands from that day, [from, to).
   */
  tileAlso: [number, number][];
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
  /**
   * On a mark: the look it stands for (before, demolition, cleared, slab or stalled floors), or
   * SHARED_BUILDING_MARK for a building on a shared lot.
   */
  markOf?: LotLookKind | typeof SHARED_BUILDING_MARK;
  /** The project a press on it opens. */
  project: string;
  /** A stalled site's looks and mark: the building whose stall it is (ruling R92). */
  building?: string;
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
  const fact = (day: Day) =>
    out.push({ day, key: day, kind: 'clearing', source: 'fact', project: firstProject });
  if (facts?.cleared) fact(knownFrom(facts.cleared));
  if (facts?.oldBuildingGone) fact(knownFrom(facts.oldBuildingGone));
  for (const t of things) {
    // A structure seen is building work: a building's own clearing image is no later than its
    // first structure-seen (ruling).
    const structure =
      t.kind === 'building'
        ? minOf(
            oneBuildingGroup(t, things)
              .flatMap((g) => g.images)
              .filter((e) => e.event === 'structure-seen')
              .map((e) => knownFrom(e.by)),
            Infinity
          )
        : Infinity;
    if (t.kind === 'building')
      for (const e of t.images)
        if (e.event === 'old-building-gone' || e.event === 'site-cleared') {
          const day = Math.min(knownFrom(e.by), structure);
          const after = e.after ? earliestDay(e.after) : null;
          out.push({
            day,
            key: day,
            kind: 'clearing',
            source: 'image',
            thing: t.id,
            after,
            project: t.project
          });
        }
    if (t.kind === 'demolition' && t.completed) {
      const day = dayOfText(t.completed);
      const key = dayOf(t.issued) ?? day;
      out.push({
        day,
        key,
        kind: 'demolition',
        source: 'demolition',
        thing: t.id,
        project: t.project
      });
    }
  }
  return out.sort((x, y) => x.day - y.day);
}

/** True when `r` is one of the building's own images (its members'). */
const ownImage = (r: Removal, members: string[]) =>
  r.source === 'image' && r.thing !== undefined && members.includes(r.thing);

/**
 * Whether a removal ends a delivered building (ruling of 17 December 2026): a demolition issued on
 * or after its delivery (else completed then) and completed after it; another building's clearing
 * image whose earlier image is itself later than the delivery. Its own images and the lot's facts
 * never end it, nor a neighbour's demolition the file says it outlives (ruling R85).
 */
export function removalEnds(
  r: Removal,
  b: { completed: Day | null; members: string[]; outlives?: string[] }
): boolean {
  if (b.completed === null || r.day <= b.completed || ownImage(r, b.members)) return false;
  if (r.source === 'demolition')
    return r.key >= b.completed && !(b.outlives ?? []).includes(r.thing!);
  if (r.source === 'image')
    return r.after !== null && r.after !== undefined && r.after > b.completed;
  return false;
}

/** The earliest sign of building work: inspections, a work or structure image, a ground-break. */
export function firstSignOf(b: NewBuilding): Day | null {
  const days = [
    ...(b.workBegan ? [dayOfText(b.workBegan)] : []),
    ...b.images
      .filter((e) => e.event === 'work-seen' || e.event === 'structure-seen')
      .map((e) => knownFrom(e.by)),
    ...b.documents.filter((d) => d.stated === 'ground-broken').map((d) => knownFrom(d.by))
  ];
  return days.length > 0 ? Math.min(...days) : null;
}

/**
 * The clearing before a building on one lot, among its own clearing images (always), and the
 * removals of its stretch: after the lot's previous completion, up to its own completion. For one
 * never completed, the stretch holds the earliest completed demolition of its own project and the
 * removals completed before its first sign of work. The first image, else the last demolition.
 */
export function eraClearing(
  b: { completed: Day | null; members: string[]; project: string; firstSign: Day | null },
  others: (Day | null)[],
  removals: Removal[]
): Day | null {
  const own = b.completed ?? b.firstSign ?? Infinity;
  const previous = maxOf(
    others.filter((d): d is Day => d !== null && d < own),
    -Infinity
  );
  const ownDemolition = removals
    .filter((r) => r.source === 'demolition' && r.project === b.project)
    .sort((x, y) => x.day - y.day)[0];
  const inStretch = (r: Removal) =>
    b.completed !== null
      ? r.key > previous && r.key <= b.completed
      : r === ownDemolition || (r.key > previous && r.day < own);
  const era = removals.filter((r) => ownImage(r, b.members) || inStretch(r));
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

/** A removal belongs before `b`: one of its own images, or keyed at or before its completion. */
const belongsBefore = (r: Removal, b: Candidate) =>
  ownImage(r, b.members) || r.key <= (b.completed ?? Infinity);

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
    return !removals.some((r) => r.day > done && !ownImage(r, a.members) && belongsBefore(r, b));
  });
}

/** The candidates among `things` on one lot, with no facts and no other lots. */
function candidatesOf(things: Thing[], removals: Removal[]): Candidate[] {
  const buildings = buildingsOf(things);
  const completions = buildings.map(completionOf);
  return buildings.map((b, i) => {
    const others = completions.filter((_, j) => j !== i);
    const members = oneBuildingGroup(b, things).map((m) => m.id);
    const era = {
      completed: completions[i],
      members,
      project: b.project,
      firstSign: firstSignOf(b)
    };
    const start = startOf(b, eraClearing(era, others, removals));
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

/** The last day the record gives a building anything of its own. */
export function lastEventOf(b: NewBuilding): Day | null {
  const days = [
    ...[b.filed, b.approved, b.issued, b.authorised, b.workBegan, b.delivered, b.ended?.day]
      .filter((d): d is DayText => typeof d === 'string')
      .map(dayOfText),
    ...b.images.map((e) => knownFrom(e.by)),
    ...b.documents.map((d) => knownFrom(d.by))
  ];
  return days.length > 0 ? Math.max(...days) : null;
}

/**
 * A building's end on one lot. A delivered one: the first removal that ends it (`removalEnds`), or
 * the next standing building's arrival. One never completed: the first arrival of a building of
 * another project after its own (else its first stage), shared or not (`all`), unless it has an
 * event of its own after that day. A flat building's arrival ends no delivered solid building
 * (R65); an unfinished one it does end, as another project's start. Null when nothing ends it.
 */
export function endOn(
  b: StoryBuilding,
  own: StoryBuilding[],
  all: StoryBuilding[],
  removals: Removal[]
): Day | null {
  if (b.completed === null) {
    const since = b.arrival ?? b.firstDay;
    if (since === null) return null;
    const last = b.lastEvent ?? -Infinity;
    const days = all
      .filter((o) => o.project !== b.project && o.arrival !== null && o.arrival > since)
      .map((o) => o.arrival!)
      .filter((d) => d >= last);
    return days.length > 0 ? Math.min(...days) : null;
  }
  const done = b.completed;
  const days = [
    ...removals.filter((r) => removalEnds(r, b)).map((r) => r.day),
    ...own
      .filter((o) => o !== b && (b.flat || !o.flat) && o.arrival !== null && o.arrival > done)
      .map((o) => o.arrival!)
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
  surveyDay: Day,
  arrivals: Day[] = []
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
    unknownNext: gapTo === OPEN_DAY && last && !arrivals.some((a) => a > last.day) ? last : null
  };
}

/**
 * The days an unfinished building of the lot (`own`, flat ones too) left at another project's
 * arrival (`endOn`), with the next removal or solid building's arrival on the lot after each:
 * where the lot would be bare then, the tile building stands between (ruling; `lotContexts` checks
 * the bareness). A flat building's arrival takes no tile building off the lot (ruling R65).
 */
export function leavingsOf(own: StoryBuilding[], removals: Removal[]): [number, number][] {
  return own
    .filter((b) => b.completed === null && b.end !== null)
    .map((b): [number, number] => {
      const left = b.end!;
      const arrivals = own.filter((o) => !o.flat).map((o) => o.arrival!);
      const next = minOf(
        [...removals.map((r) => r.day), ...arrivals].filter((d) => d > left),
        OPEN_DAY
      );
      return [left, next];
    });
}

/** A lot larger than this, m², is cleared only for a solid building (ruling R70). */
export const LARGE_LOT_M2 = 10_000;

/** A lot's area, m², from its encoded ring (decimetres from the anchor, then deltas). */
export function lotAreaM2(ring: number[]): number {
  const points: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    x += ring[i] / 10;
    y += ring[i + 1] / 10;
    points.push([x, y]);
  }
  let twice = 0;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    twice += ax * by - bx * ay;
  }
  return Math.abs(twice) / 2;
}

/** How `planHistory` reads a file. */
export interface PlanOptions {
  /**
   * Every building as if it had a solid shape: the days of the record alone. The shapes step reads
   * these, since it needs the days before it has the shapes.
   */
  allSolid?: boolean;
}

/** A shape that knows no height takes no tile building off its lots (ruling R65). */
export const isFlatShape = (shape: HistoryFile['shapes']['buildings'][string] | undefined) =>
  shape === undefined || shape.by === 'lot';

/** Every lot the file names, with what is on it and its story. */
export function lotContexts(f: HistoryFile, opts: PlanOptions = {}): Map<string, LotContext> {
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

  const isLarge = (lot: string) => {
    const shape = f.shapes.lots[lot];
    return shape !== undefined && lotAreaM2(shape.ring) > LARGE_LOT_M2;
  };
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
          outlives: oneBuildingGroup(b, p.things).flatMap((m) => f.shapes.outlives?.[m.id] ?? []),
          project: p.id,
          lots: b.lots,
          clearedOn: null,
          start: null,
          arrival: null,
          completed: completionOf(b),
          firstDay: null,
          shared: false,
          flat: !opts.allSolid && isFlatShape(f.shapes.buildings[b.id]),
          markOnly: !opts.allSolid && isFlatShape(f.shapes.buildings[b.id]) && b.lots.some(isLarge),
          staysDrawn: oneBuildingGroup(b, p.things).some(
            (m) => f.shapes.buildings[m.id]?.staysDrawn === true
          ),
          drawn: [],
          end: null,
          drawnUntil: OPEN_DAY,
          firstSign: firstSignOf(b),
          // Every permit's events count: the merged permit keeps only the first of each day.
          lastEvent: maxOf(
            oneBuildingGroup(b, p.things)
              .map(lastEventOf)
              .filter((d): d is Day => d !== null),
            -Infinity
          )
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
          s,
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
  // Sharing: on any of its lots; every building on a lot the build counts shared (ruling R81: one
  // new building does not hide a campus).
  const campus = (lot: string) => f.shapes.lots[lot]?.shared === true;
  for (const { s } of all)
    s.shared = s.lots.some(
      (lot) => campus(lot) || sharesLot(s, onLot.get(lot)!, removals.get(lot)!)
    );
  const ownOn = (lot: string) => onLot.get(lot)!.filter((o) => !o.shared && o.arrival !== null);
  const solidOn = (lot: string) => ownOn(lot).filter((o) => !o.flat);
  // The end: the first, over its lots.
  for (const { s } of all) {
    if (s.shared || (s.arrival === null && s.firstDay === null)) continue;
    const ends = s.lots
      .map((lot) => endOn(s, ownOn(lot), onLot.get(lot)!, removals.get(lot)!))
      .filter((d): d is Day => d !== null);
    s.end = ends.length > 0 ? Math.min(...ends) : null;
  }
  // The hand-over: on each tile lot whose standing buildings were all completed by the survey, the
  // tile building takes over COMPLETE_HOLD_DAYS after the last completion, once no other building
  // of the lot is drawn. A building leaves for it only when every one of its tile lots hands over.
  // Flat buildings take no part: they never hid the tile building (ruling R65). A lot where one
  // that stays drawn stands (ruling R87) never hands over: the tile's parts there are not it.
  const isTile = (lot: string) => (f.shapes.lots[lot]?.tileTopM ?? null) !== null;
  const standingAt = (lot: string) =>
    solidOn(lot).filter((s) => s.arrival! <= surveyDay && (s.end ?? OPEN_DAY) > surveyDay);
  const takeOverOn = new Map<string, Day>();
  const handedOver: StoryBuilding[][] = [];
  for (const lot of thingsOn.keys()) {
    if (!isTile(lot)) continue;
    const own = solidOn(lot);
    const day = handOverOn(own, surveyDay);
    if (day === null) continue;
    const standing = standingAt(lot);
    if (standing.some((s) => s.staysDrawn)) continue;
    const others = own.filter((s) => !standing.includes(s) && s.arrival! <= surveyDay);
    takeOverOn.set(
      lot,
      Math.max(day + COMPLETE_HOLD_DAYS, ...others.map((s) => s.end ?? OPEN_DAY))
    );
    handedOver.push(standing);
  }
  for (const { s } of all) {
    if (s.shared || (s.arrival === null && s.firstDay === null)) continue;
    if (s.flat) {
      s.drawnUntil = s.end ?? OPEN_DAY;
      continue;
    }
    const tileLots = s.lots.filter(isTile);
    const standsAtSurvey =
      s.arrival !== null && s.arrival <= surveyDay && (s.end ?? OPEN_DAY) > surveyDay;
    const all = standsAtSurvey && tileLots.length > 0 && tileLots.every((l) => takeOverOn.has(l));
    const handOver = all ? Math.max(...tileLots.map((l) => takeOverOn.get(l)!)) : OPEN_DAY;
    s.drawnUntil = Math.min(s.end ?? OPEN_DAY, handOver);
  }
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
  // The days each solid building is drawn; a flat one's wait for every lot's tile (below).
  for (const { s } of all)
    if (!s.shared && !s.flat && s.arrival !== null && s.drawnUntil > s.arrival)
      s.drawn = [[s.arrival, s.drawnUntil]];

  // A large lot's ground is cleared only for a solid building: a removal (or a demolition's tape)
  // counts there where a solid building of the lot ends on or after its day, so one rises after
  // it or stands there (ruling R70: a permit in Golden Gate Park says one building went).
  const clearsGround = (lot: string, day: Day) =>
    !isLarge(lot) || solidOn(lot).some((s) => day <= (s.end ?? OPEN_DAY));

  const out = new Map<string, LotContext>();
  for (const [lot, things] of thingsOn) {
    const tileTopM = f.shapes.lots[lot]?.tileTopM ?? null;
    const own = ownOn(lot);
    const solid = solidOn(lot);
    const everyRemoval = removals.get(lot)!;
    const lotRemovals = everyRemoval.filter((r) => clearsGround(lot, r.day));
    const groundless = new Set(
      things
        .filter((t): t is Demolition => t.kind === 'demolition')
        .filter((d) => {
          const day = dayOf(d.completed) ?? dayOf(d.issued);
          return day !== null && !clearsGround(lot, day);
        })
        .map((d) => d.id)
    );
    const arrivals = onLot
      .get(lot)!
      .map((s) => s.arrival)
      .filter((d): d is Day => d !== null);
    const window = tileTopM === null ? null : tileWindowOf(solid, lotRemovals, surveyDay, arrivals);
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
      shared:
        campus(lot) || onLot.get(lot)!.some((s) => sharesLot(s, onLot.get(lot)!, everyRemoval)),
      clearedOn: lastBuilding?.clearedOn ?? everyRemoval.at(-1)?.day ?? null,
      story: {
        buildings: onLot.get(lot)!,
        own,
        solid,
        removals: lotRemovals,
        uncounted: everyRemoval.filter((r) => !lotRemovals.includes(r)),
        groundless,
        tile: window ? { from: window.from, to: window.to } : null,
        tileAlso: [],
        unknownNext: window?.unknownNext ?? null
      }
    });
    // Where an unfinished building left and nothing of the lot is drawn and no look but tape (which
    // lies over what is beneath) shows that day, the lot would be bare: the tile building stands
    // from then (ruling). Flat buildings are not drawn yet here: the tile is read without them.
    const ctx = out.get(lot)!;
    if (tileTopM !== null) {
      const looks = flatLooksOf(ctx);
      const drawn = drawnSpans(ctx.story);
      ctx.story.tileAlso = leavingsOf(ownOn(lot), lotRemovals).filter(
        ([left]) =>
          !drawn.some(([a, z]) => left >= a && left < z) &&
          !looks.some(
            (l) =>
              l.kind !== LOT_LOOK.mark &&
              l.kind !== LOT_LOOK.demolition &&
              left >= l.from &&
              left < l.to
          )
      );
    }
  }
  // A flat building is drawn, as its footprint, only while the tile building is hidden on one of
  // its tile lots (on all its days where it has none): it never hides one itself (ruling R65).
  const shownOn = (lot: string) => {
    const ctx = out.get(lot)!;
    return without(tileSpans(ctx.story), solidSpans(ctx.story));
  };
  for (const { s } of all) {
    if (!s.flat || s.shared || s.markOnly || s.arrival === null || !(s.drawnUntil > s.arrival))
      continue;
    const span: [number, number] = [s.arrival, s.drawnUntil];
    const tileLots = s.lots.filter(isTile);
    s.drawn =
      tileLots.length === 0
        ? [span]
        : merged(tileLots.flatMap((lot) => without([span], shownOn(lot))));
  }
  return out;
}

/** When the tile building may stand: its window and the stretches after an unfinished one left. */
function tileSpans(story: LotStory): [number, number][] {
  if (story.tile === null) return [];
  return merged([[story.tile.from, story.tile.to], ...story.tileAlso]);
}

/** The stretches a lot's standing buildings are drawn (`StoryBuilding.drawn`). */
function drawnSpans(story: LotStory): [number, number][] {
  return merged(story.own.flatMap((b) => b.drawn));
}

/** The stretches a lot's solid buildings are drawn: only these hide the tile building. */
function solidSpans(story: LotStory): [number, number][] {
  return merged(story.solid.flatMap((b) => b.drawn));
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
 * one of the lot's solid buildings is drawn. Buildings that share a lot hide nothing on any lot,
 * nor do flat ones (ruling R65). Entries do not overlap and start no earlier than the ruler.
 */
export function hidesOf(ctx: LotContext): HideEntry[] {
  const tile = ctx.story.tile;
  if (tile === null) return [];
  const standing = without(tileSpans(ctx.story), solidSpans(ctx.story));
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
 * before shows from the ruler where something says a building stood or was replaced; a removal a
 * building outlives (R85) ends the looks as an arrival does, where that building or the tile
 * building is seen on the lot. A tape with nothing after it leaves after QUIET_DAYS. Flat looks
 * show only while none of the lot's buildings is drawn; before and cleared never while the tile
 * building stands.
 */
export function flatLooksOf(ctx: LotContext): LotLook[] {
  const { story } = ctx;
  const demolitions = ctx.things.filter(
    (t): t is Demolition => t.kind === 'demolition' && !story.groundless.has(t.id)
  );
  type Step = {
    day: number;
    rank: number;
    to: FlatKind | null;
    project: string | null;
    demolition?: string;
  };
  // Seen on the lot that day: drawn there, or the tile building standing.
  const within = (spans: [number, number][], t: Day) => spans.some(([x, z]) => t >= x && t < z);
  const outlived = (r: Removal) =>
    r.source === 'demolition' &&
    story.own.some((b) => b.outlives.includes(r.thing!)) &&
    (story.own.some((b) => b.outlives.includes(r.thing!) && within(b.drawn, r.day)) ||
      within(tileSpans(story), r.day));
  const steps: Step[] = [
    ...demolitions
      .filter((d) => d.issued)
      .map((d) => ({
        day: dayOfText(d.issued!),
        rank: 0,
        to: 'tape' as const,
        project: d.project,
        demolition: d.id
      })),
    // A neighbour's demolition that a building outlives (R85), where that building or the tile
    // building is seen on the lot, ends the tape and clears nothing to see.
    ...story.removals.map((r) => ({
      day: r.day,
      rank: 1,
      to: outlived(r) ? null : ('cleared' as const),
      project: r.project
    })),
    // The tile building standing ends the looks, only where it ever stands.
    // Each window's start, unmerged: a window opening on a clearing ends that clearing's sand.
    ...(story.tile ? [[story.tile.from, story.tile.to], ...story.tileAlso] : [])
      .filter(([a, z]) => a > -Infinity && a < z)
      .map(([a]) => ({ day: a, rank: 2, to: null, project: null })),
    ...story.own.map((b) => ({ day: b.arrival!, rank: 3, to: null, project: null }))
  ].sort((x, y) => x.day - y.day || x.rank - y.rank);
  const something = story.own.length > 0 || story.removals.length > 0 || demolitions.length > 0;
  const firstProject =
    [...story.own].sort((x, y) => x.arrival! - y.arrival!)[0]?.project ??
    demolitions[0]?.project ??
    story.removals[0]?.project ??
    '';
  const segments: {
    kind: FlatKind;
    from: number;
    to: number;
    project: string;
    demolition?: string;
  }[] = [];
  let demolition: string | undefined;
  let look: FlatKind | null = something ? 'before' : null;
  let from = -Infinity;
  let project = firstProject;
  // The last issue in a run of tape: a tape followed by nothing leaves QUIET_DAYS after it.
  let lastIssue = -Infinity;
  for (const step of steps) {
    const next: FlatKind | null =
      step.to === 'tape' ? (look === null || look === 'before' ? 'tape' : look) : step.to;
    if (step.to === 'tape' && next === 'tape') lastIssue = step.day;
    if (next === look) continue;
    if (look !== null) segments.push({ kind: look, from, to: step.day, project, demolition });
    look = next;
    from = step.day;
    project = step.project ?? project;
    demolition = step.demolition;
  }
  if (look !== null)
    segments.push({
      kind: look,
      from,
      to: look === 'tape' ? lastIssue + QUIET_DAYS : OPEN_DAY,
      project,
      demolition
    });

  const drawn = drawnSpans(story);
  // A demolition's tape shows round a building it ends while that building stands (ruling), and
  // round one that outlives it (R85).
  const drawnBesides = (id: string | undefined) => {
    const removal = story.removals.find((r) => r.source === 'demolition' && r.thing === id);
    if (!removal) return drawn;
    return merged(
      story.own
        .filter((b) => !removalEnds(removal, b) && !b.outlives.includes(id!))
        .flatMap((b) => b.drawn)
    );
  };
  const tile = tileSpans(story);
  const looks: LotLook[] = [];
  for (const seg of segments) {
    const cut = seg.kind === 'tape' ? drawnBesides(seg.demolition) : drawn;
    let pieces = without([[Math.max(seg.from, RULER_START_DAY), seg.to]], cut);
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

/**
 * A stalled site: the floors built (a slab with none), the outline of the part never built, a mark.
 * A flat building's only on the days it is drawn (ruling R65).
 */
export function stalledLooksOf(plans: BuildingPlan[]): LotLook[] {
  return plans.flatMap((p) =>
    p.stalled.flatMap((s) => {
      const kind = s.floors > 0 ? LOT_LOOK.stalledFloors : LOT_LOOK.slab;
      const days: [number, number][] = p.flat
        ? p.drawnSpans
            .map(([a, z]): [number, number] => [Math.max(a, s.from), Math.min(z, s.to)])
            .filter(([a, z]) => z > a)
        : [[s.from, s.to]];
      return days.flatMap(([from, to]) => {
        const site = { from, to, project: p.project, building: p.id, floors: s.floors };
        return [...withMark({ kind, ...site }), { kind: LOT_LOOK.unbuilt, ...site }];
      });
    })
  );
}

/** The mark a building on a shared lot takes: the map's own (an upward triangle). */
const SHARED_MARK = SHARED_BUILDING_MARK;

/**
 * A building on a shared lot, or a flat one (ruling R65): a mark on its first lot from its arrival
 * to COMPLETE_HOLD_DAYS after its completion. A mark-only building (ruling R96) has no ghost, so
 * its mark also takes the days its ghost would have shown before its arrival (`ghost`), and, never
 * begun, all of them: one mark, unbroken.
 */
export function sharedMarksOf(lot: string, plans: BuildingPlan[]): LotLook[] {
  return plans.flatMap((p) => {
    if (!(p.shared || p.flat) || p.lots[0] !== lot) return [];
    const fromArrival = p.completed === null ? OPEN_DAY : p.completed + COMPLETE_HOLD_DAYS;
    const ghost = p.markOnly ? p.ghost : null;
    const from = ghost && (p.arrival === null || ghost[0] < p.arrival) ? ghost[0] : p.arrival;
    const to = p.arrival !== null ? fromArrival : (ghost?.[1] ?? null);
    if (from === null || to === null || !(to > from)) return [];
    return [{ kind: LOT_LOOK.mark, markOf: SHARED_MARK, from, to, project: p.project }];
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

/**
 * On a large lot, each removal that clears no ground and each demolition whose tape lies on none
 * shows only its own mark, MARK_HOLD_DAYS from its day: a demolition's from its issue (else its
 * completion), a clearing's from its removal day (ruling R73). Where marks of one kind meet, or one
 * of the lot's own marks of that kind already shows, they are drawn once.
 */
export function groundlessMarksOf(ctx: LotContext, flat: LotLook[]): LotLook[] {
  const { story } = ctx;
  const wanted: LotLook[] = [];
  for (const t of ctx.things) {
    if (t.kind !== 'demolition' || !story.groundless.has(t.id)) continue;
    const from = dayOf(t.issued) ?? dayOf(t.completed)!;
    wanted.push(markLook(LOT_LOOK.demolition, from, t.project));
  }
  for (const r of story.uncounted)
    if (r.source !== 'demolition') wanted.push(markLook(LOT_LOOK.cleared, r.day, r.project));
  const out: LotLook[] = [];
  for (const mark of wanted.sort((x, y) => x.from - y.from)) {
    const held = [...flat, ...out]
      .filter((l) => l.kind === LOT_LOOK.mark && l.markOf === mark.markOf)
      .map((l): [number, number] => [l.from, l.to]);
    for (const [from, to] of without([[mark.from, mark.to]], held)) out.push({ ...mark, from, to });
  }
  return out;
}

const markLook = (markOf: LotLookKind, from: Day, project: string): LotLook => ({
  kind: LOT_LOOK.mark,
  from,
  to: from + MARK_HOLD_DAYS,
  markOf,
  project
});

/** The kinds of look that cover the ground: a lot showing one is not bare. */
const GROUND: number[] = [
  LOT_LOOK.before,
  LOT_LOOK.demolition,
  LOT_LOOK.cleared,
  LOT_LOOK.slab,
  LOT_LOOK.stalledFloors
];

/**
 * Last of every rule (ruling R72): on a lot with a roof, any day with no building of the lot drawn
 * and no look on the ground shows its tile building. The hide entries less those days.
 */
export function bareShown(
  hide: HideEntry[],
  drawn: [number, number][],
  looks: LotLook[]
): HideEntry[] {
  const covered = merged([
    ...drawn,
    ...looks.filter((l) => GROUND.includes(l.kind)).map((l): [number, number] => [l.from, l.to])
  ]);
  const out: HideEntry[] = [];
  for (const h of hide) {
    const span: [number, number] = [h.day, h.until ?? OPEN_DAY];
    const bare = without([span], covered);
    for (const [a, z] of without([span], bare))
      out.push(
        z >= OPEN_DAY
          ? { parcelId: h.parcelId, day: a }
          : { parcelId: h.parcelId, day: a, until: z }
      );
  }
  return out;
}

/** A lot's hide entries, looks and panel note, from its story and its buildings' plans. */
export function planLot(ctx: LotContext, plans: BuildingPlan[]): LotPlan {
  const onLot = plans.filter((p) => p.lots.includes(ctx.lot));
  const flat = flatLooksOf(ctx);
  const looks = [
    ...flat,
    ...groundlessMarksOf(ctx, flat),
    ...stalledLooksOf(onLot.filter((p) => !p.shared)),
    ...sharedMarksOf(ctx.lot, onLot),
    ...tagsOf(ctx)
  ].sort((x, y) => x.from - y.from || x.kind - y.kind);
  const drawn = merged(onLot.filter((p) => !p.shared).flatMap((p) => p.drawnSpans));
  const hide = bareShown(hidesOf(ctx), drawn, looks);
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
export function planHistory(f: HistoryFile, opts: PlanOptions = {}): HistoryPlan {
  const contexts = lotContexts(f, opts);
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
