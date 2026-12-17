/**
 * Test-only: what may stand on one lot on one day, read from the record and the rules in
 * docs/dev/history-page.md ("The rules") and the rulings of 17 December 2026, written apart from
 * phases.ts and lots.ts so the property test can disagree with them. Slow and plain on purpose:
 * no spans, no merging, every question asked of the record directly. It imports only types and
 * named constants from the code it checks.
 */
import { COMPLETE_HOLD_DAYS } from '$lib/map/timelapse/constants';
import { DYING_DAYS, OPEN_DAY } from '$lib/timelapse/time';
import { dayOfText, earliestDay, knownFrom, type Day, type Recorded } from '../days';
import { ringOf, type Demolition, type HistoryFile, type NewBuilding, type Thing } from '../file';
import { LARGE_LOT_M2 } from '../lots';
import { QUIET_DAYS } from '../phases';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

const RULER = dayOfText('2005-01-01');
const day = (text: string | undefined) => (text === undefined ? null : dayOfText(text));
const least = (days: (number | null | undefined)[]) => {
  const known = days.filter((d): d is number => d !== null && d !== undefined);
  return known.length === 0 ? null : Math.min(...known);
};
const most = (days: (number | null | undefined)[]) => {
  const known = days.filter((d): d is number => d !== null && d !== undefined);
  return known.length === 0 ? null : Math.max(...known);
};

/** One building of the record: a oneBuilding group's permits together. */
export interface OracleBuilding {
  id: string;
  ids: string[];
  project: string;
  lots: string[];
  permits: NewBuilding[];
  completed: Day | null;
  firstSign: Day | null;
  lastEvent: Day | null;
  clearedOn: Day | null;
  start: Day | null;
  arrival: Day | null;
  firstDay: Day | null;
  shared: boolean;
  /** No shape, or the lot's: it never hides the tile building (ruling R65). */
  flat: boolean;
  /** Flat, on a lot over LARGE_LOT_M2: never drawn, its mark only (ruling R93). */
  markOnly: boolean;
  end: Day | null;
  drawnUntil: Day;
  /** The neighbours' demolitions the file says it outlives (ruling R85): none ends it. */
  spares: Set<string>;
  /** The file marks one of its permits' shapes to stay drawn (ruling R87): it never hands over. */
  keeps: boolean;
}

interface Clearing {
  day: Day;
  /** Where it sits among the buildings: a demolition's issue, else its completion; else its day. */
  place: Day;
  from: 'demolition' | 'image' | 'fact';
  /** The demolition, or the permit whose image it is. */
  thing?: string;
  project?: string;
  /** An image's earlier image, at its first possible day. */
  earlier?: Day | null;
}

export interface OracleStory {
  file: HistoryFile;
  survey: Day;
  buildings: OracleBuilding[];
  clearings: Map<string, Clearing[]>;
  demolitions: Map<string, Demolition[]>;
  /** The clearings and demolitions that clear the ground (on a large lot, for a solid building). */
  ground: Map<string, Clearing[]>;
  groundDemolitions: Map<string, Demolition[]>;
  tileLots: Set<string>;
}

/** The permits that make one building: those that name each other in oneBuilding. */
function groups(things: Thing[]): NewBuilding[][] {
  const permits = things.filter((t): t is NewBuilding => t.kind === 'building');
  const out: NewBuilding[][] = [];
  const placed = new Set<string>();
  for (const p of permits) {
    if (placed.has(p.id)) continue;
    const group = [p];
    placed.add(p.id);
    for (let grew = true; grew;) {
      grew = false;
      for (const q of permits) {
        if (placed.has(q.id)) continue;
        const linked = group.some(
          (g) => g.oneBuilding?.includes(q.id) || q.oneBuilding?.includes(g.id)
        );
        if (linked) {
          group.push(q);
          placed.add(q.id);
          grew = true;
        }
      }
    }
    out.push(group);
  }
  return out;
}

const images = (b: OracleBuilding) => b.permits.flatMap((p) => p.images);
const documents = (b: OracleBuilding) => b.permits.flatMap((p) => p.documents);
/** The building's own permit: a new-construction one first, then the earliest filed, then by id. */
const ownPermit = (b: OracleBuilding): NewBuilding =>
  [...b.permits].sort(
    (x, y) =>
      Number(x.filedAs !== 'building') - Number(y.filedAs !== 'building') ||
      (x.filed ?? '9999').localeCompare(y.filed ?? '9999') ||
      x.id.localeCompare(y.id)
  )[0];
/**
 * The first of a day over the permits; authorised and delivered the own permit's first. Work
 * began on any permit's first inspection (ruling R58: shoring is work on the building).
 */
const firstOf = (
  b: OracleBuilding,
  key: 'workBegan' | 'authorised' | 'delivered' | 'filed' | 'approved' | 'issued'
) =>
  (key === 'authorised' || key === 'delivered' ? day(ownPermit(b)[key]) : null) ??
  least(b.permits.map((p) => day(p[key])));

/** Read the record into buildings and clearings, with each building's story. */
export function oracleStory(file: HistoryFile): OracleStory {
  const survey = dayOfText(file.shapes.tileSurveyDay);
  const things = file.record.projects.flatMap((p) => p.things);
  const tileLots = new Set(
    Object.entries(file.shapes.lots)
      .filter(([, l]) => l.tileTopM !== null)
      .map(([id]) => id)
  );
  const buildings: OracleBuilding[] = [];
  for (const project of file.record.projects)
    for (const group of groups(project.things)) {
      const kept = group.find((g) => file.shapes.buildings[g.id]) ?? group[0];
      const b: OracleBuilding = {
        id: kept.id,
        ids: group.map((g) => g.id),
        project: project.id,
        lots: [...new Set(group.flatMap((g) => g.lots))],
        permits: group,
        completed: null,
        firstSign: null,
        lastEvent: null,
        clearedOn: null,
        start: null,
        arrival: null,
        firstDay: null,
        shared: false,
        flat: !file.shapes.buildings[kept.id] || file.shapes.buildings[kept.id].by === 'lot',
        markOnly: false,
        end: null,
        drawnUntil: OPEN_DAY,
        spares: new Set(
          Object.entries(file.shapes.outlives ?? {})
            .filter(([id]) => group.some((g) => g.id === id))
            .flatMap(([, demolitions]) => demolitions)
        ),
        keeps: group.some((g) => file.shapes.buildings[g.id]?.staysDrawn === true)
      };
      // Completed: the first delivery, else the first finished-seen image.
      b.completed =
        firstOf(b, 'delivered') ??
        least(
          images(b)
            .filter((e) => e.event === 'finished-seen')
            .map((e) => knownFrom(e.by))
        );
      b.firstSign = least([
        firstOf(b, 'workBegan'),
        ...images(b)
          .filter((e) => e.event === 'work-seen' || e.event === 'structure-seen')
          .map((e) => knownFrom(e.by)),
        ...documents(b)
          .filter((d) => d.stated === 'ground-broken')
          .map((d) => knownFrom(d.by))
      ]);
      b.lastEvent = most([
        ...group.flatMap((g) =>
          [
            g.filed,
            g.approved,
            g.issued,
            g.authorised,
            g.workBegan,
            g.delivered,
            g.ended?.day ?? undefined
          ].map((d) => day(d ?? undefined))
        ),
        ...images(b).map((e) => knownFrom(e.by)),
        ...documents(b).map((d) => knownFrom(d.by))
      ]);
      b.markOnly = b.flat && b.lots.some((lot) => isLarge(file, lot));
      buildings.push(b);
    }

  const clearings = new Map<string, Clearing[]>();
  const demolitions = new Map<string, Demolition[]>();
  const lotIds = new Set([...Object.keys(file.shapes.lots), ...things.flatMap((t) => t.lots)]);
  for (const lot of lotIds) {
    const list: Clearing[] = [];
    const facts = file.record.lots.find((l) => l.lot === lot);
    for (const r of [facts?.cleared, facts?.oldBuildingGone])
      if (r) list.push({ day: knownFrom(r), place: knownFrom(r), from: 'fact' });
    for (const t of things) {
      if (!t.lots.includes(lot)) continue;
      if (t.kind === 'demolition' && t.completed)
        list.push({
          day: dayOfText(t.completed),
          place: day(t.issued) ?? dayOfText(t.completed),
          from: 'demolition',
          thing: t.id,
          project: t.project
        });
      if (t.kind === 'building') {
        // A structure seen is building work: its own clearing image is no later than that.
        const whole = buildings.find((b) => b.ids.includes(t.id))!;
        const structure = least(
          images(whole)
            .filter((e) => e.event === 'structure-seen')
            .map((e) => knownFrom(e.by))
        );
        for (const e of t.images)
          if (e.event === 'old-building-gone' || e.event === 'site-cleared')
            list.push({
              day: least([knownFrom(e.by), structure])!,
              place: least([knownFrom(e.by), structure])!,
              from: 'image',
              thing: t.id,
              earlier: e.after ? earliestDay(e.after as Recorded) : null
            });
      }
    }
    clearings.set(lot, list);
    demolitions.set(
      lot,
      things.filter((t): t is Demolition => t.kind === 'demolition' && t.lots.includes(lot))
    );
  }
  const story: OracleStory = {
    file,
    survey,
    buildings,
    clearings,
    demolitions,
    ground: new Map(),
    groundDemolitions: new Map(),
    tileLots
  };
  tell(story);
  // Ruling R70: on a lot over LARGE_LOT_M2, a clearing or a demolition clears the ground only
  // where a building with a shape rises there after it or stands there on its day.
  for (const lot of lotIds) {
    const shaped = on(story, lot).filter((b) => !b.shared && !b.flat && b.arrival !== null);
    const forABuilding = (d: Day) =>
      !isLarge(file, lot) ||
      shaped.some((b) => b.arrival! >= d || (b.arrival! <= d && d <= (b.end ?? OPEN_DAY)));
    story.ground.set(
      lot,
      clearings.get(lot)!.filter((c) => forABuilding(c.day))
    );
    story.groundDemolitions.set(
      lot,
      demolitions.get(lot)!.filter((d) => {
        const when = day(d.completed) ?? day(d.issued);
        return when === null || forABuilding(when);
      })
    );
  }
  return story;
}

/** The lot's area over LARGE_LOT_M2, from its ring in degrees, by the plan's factors. */
function isLarge(file: HistoryFile, lot: string): boolean {
  const shape = file.shapes.lots[lot];
  if (!shape) return false;
  const ring = ringOf(shape.ring, shape.anchor);
  let sum = 0;
  ring.forEach(([lng, lat], i) => {
    const [lng2, lat2] = ring[(i + 1) % ring.length];
    sum += (lng * lat2 - lng2 * lat) * M_PER_DEG_LNG * M_PER_DEG_LAT;
  });
  return Math.abs(sum) / 2 > LARGE_LOT_M2;
}

const isOwn = (c: Clearing, b: OracleBuilding) => c.from === 'image' && b.ids.includes(c.thing!);
const on = (s: OracleStory, lot: string) => s.buildings.filter((b) => b.lots.includes(lot));

/** Does this clearing end the delivered building b? (Ruling of 17 December 2026.) */
export function clearingEnds(c: Clearing, b: OracleBuilding): boolean {
  if (b.completed === null || !(c.day > b.completed)) return false;
  if (isOwn(c, b)) return false;
  if (c.from === 'fact') return false;
  if (c.from === 'demolition' && b.spares.has(c.thing!)) return false;
  if (c.from === 'image')
    return c.earlier !== null && c.earlier !== undefined && c.earlier > b.completed;
  return c.place >= b.completed;
}

/** Work out every building's clearing, start, sharing, end and how long it is drawn. */
function tell(s: OracleStory) {
  // The clearing before each building, on each of its lots; the latest counts.
  for (const b of s.buildings) {
    const per: Day[] = [];
    for (const lot of b.lots) {
      const mark = b.completed ?? b.firstSign ?? Infinity;
      const before = on(s, lot)
        .filter((o) => o !== b && o.completed !== null && o.completed < mark)
        .map((o) => o.completed!);
      const previous = before.length > 0 ? Math.max(...before) : -Infinity;
      // Unfinished: of its own project's completed demolitions, only the earliest.
      const ownDemolitions = s.clearings
        .get(lot)!
        .filter((c) => c.from === 'demolition' && c.project === b.project)
        .map((c) => c.day);
      const earliestOwn = least(ownDemolitions);
      const mine = s.clearings.get(lot)!.filter((c) => {
        if (isOwn(c, b)) return true;
        if (b.completed !== null) return c.place > previous && c.place <= b.completed;
        if (c.from === 'demolition' && c.project === b.project && c.day === earliestOwn)
          return true;
        return c.place > previous && c.day < mark;
      });
      const seen = mine.filter((c) => c.from !== 'demolition').map((c) => c.day);
      const done = mine.filter((c) => c.from === 'demolition').map((c) => c.day);
      const pick = seen.length > 0 ? Math.min(...seen) : done.length > 0 ? Math.max(...done) : null;
      if (pick !== null) per.push(pick);
    }
    b.clearedOn = per.length > 0 ? Math.max(...per) : null;
    const counts = (d: Day) => b.clearedOn === null || d >= b.clearedOn;
    const inspected = firstOf(b, 'workBegan');
    const seen = least(
      images(b)
        .filter((e) => e.event === 'work-seen' || e.event === 'structure-seen')
        .map((e) => knownFrom(e.by))
        .filter(counts)
    );
    const stated = least(
      documents(b)
        .filter((d) => d.stated === 'ground-broken')
        .map((d) => knownFrom(d.by))
        .filter(counts)
    );
    const authorised = firstOf(b, 'authorised');
    b.start =
      inspected ??
      least([seen, stated]) ??
      (authorised !== null && firstOf(b, 'delivered') !== null ? authorised : null);
    b.arrival = least([b.start, b.completed]);
    b.firstDay = least([
      firstOf(b, 'filed'),
      firstOf(b, 'approved'),
      firstOf(b, 'issued'),
      b.start,
      b.completed
    ]);
  }
  // Shared: on a lot the build counts shared (a campus, ruling R81), always; else another building
  // delivered on one of its lots before it came, nothing cleared between.
  const campuses = new Set(
    Object.entries(s.file.shapes.lots)
      .filter(([, l]) => l.shared === true)
      .map(([id]) => id)
  );
  for (const b of s.buildings) {
    if (b.lots.some((lot) => campuses.has(lot))) {
      b.shared = true;
      continue;
    }
    const came = b.arrival ?? b.firstDay;
    if (came === null) continue;
    b.shared = b.lots.some((lot) =>
      on(s, lot).some(
        (a) =>
          a !== b &&
          a.completed !== null &&
          a.completed < came &&
          !s.clearings
            .get(lot)!
            .some(
              (c) =>
                c.day > a.completed! &&
                !isOwn(c, a) &&
                (isOwn(c, b) || c.place <= (b.completed ?? Infinity))
            )
      )
    );
  }
  const standing = (lot: string) => on(s, lot).filter((o) => !o.shared && o.arrival !== null);
  // The end. A building with no shape of its own never ends a finished one that has a shape by
  // arriving; an unfinished one ends at any other project's arrival.
  const mayEnd = (o: OracleBuilding, b: OracleBuilding) => !o.flat || b.flat;
  for (const b of s.buildings) {
    if (b.shared) continue;
    const ends: Day[] = [];
    for (const lot of b.lots) {
      if (b.completed !== null) {
        for (const c of s.clearings.get(lot)!) if (clearingEnds(c, b)) ends.push(c.day);
        for (const o of standing(lot))
          if (o !== b && o.arrival! > b.completed && mayEnd(o, b)) ends.push(o.arrival!);
      } else {
        const since = b.arrival ?? b.firstDay;
        if (since === null) continue;
        // Any building of another project, shared or not (ruling).
        for (const o of on(s, lot))
          if (
            o.project !== b.project &&
            o.arrival !== null &&
            o.arrival > since &&
            (b.lastEvent === null || b.lastEvent <= o.arrival)
          )
            ends.push(o.arrival);
      }
    }
    b.end = least(ends);
  }
  // The hand-over, lot by lot, then building by building, then together. A flat building has no
  // part in it: it never took the tile building away (ruling R65).
  const solid = (lot: string) => standing(lot).filter((o) => !o.flat);
  const upAtSurvey = (b: OracleBuilding) =>
    !b.shared && b.arrival !== null && b.arrival <= s.survey && (b.end ?? OPEN_DAY) > s.survey;
  const takeOver = new Map<string, Day>();
  const together: OracleBuilding[][] = [];
  for (const lot of s.tileLots) {
    const up = solid(lot).filter(upAtSurvey);
    if (up.length === 0 || up.some((b) => b.completed === null || b.completed > s.survey)) continue;
    // One that stays drawn (R87) keeps the lot from the tile building.
    if (up.some((b) => b.keeps)) continue;
    const last = Math.max(...up.map((b) => b.completed!));
    const gone = solid(lot).filter((o) => !up.includes(o) && o.arrival! <= s.survey);
    takeOver.set(lot, Math.max(last + COMPLETE_HOLD_DAYS, ...gone.map((o) => o.end ?? OPEN_DAY)));
    together.push(up);
  }
  for (const b of s.buildings) {
    if (b.shared) continue;
    if (b.flat) {
      b.drawnUntil = b.end ?? OPEN_DAY;
      continue;
    }
    const tiles = b.lots.filter((l) => s.tileLots.has(l));
    const leaves = upAtSurvey(b) && tiles.length > 0 && tiles.every((l) => takeOver.has(l));
    b.drawnUntil = Math.min(
      b.end ?? OPEN_DAY,
      leaves ? Math.max(...tiles.map((l) => takeOver.get(l)!)) : OPEN_DAY
    );
  }
  for (let moved = true; moved;) {
    moved = false;
    for (const up of together) {
      const last = Math.max(...up.map((b) => b.drawnUntil));
      for (const b of up)
        if (Math.min(b.end ?? OPEN_DAY, last) > b.drawnUntil) {
          b.drawnUntil = Math.min(b.end ?? OPEN_DAY, last);
          moved = true;
        }
    }
  }
}

/** A building of the lot standing on day t: not shared, arrived, not yet gone. */
const upOn = (b: OracleBuilding, t: Day) =>
  !b.shared && b.arrival !== null && b.arrival <= t && t < b.drawnUntil;

/** The solid buildings drawn on the lot on day t: those that hide the tile building. */
export function solidOn(s: OracleStory, lot: string, t: Day): OracleBuilding[] {
  return on(s, lot).filter((b) => !b.flat && upOn(b, t));
}

/**
 * The buildings drawn on the lot on day t: the solid ones, and a flat one while one of its tile
 * lots shows no tile building (with no tile lot, whenever it stands); never a flat one on a large
 * lot (ruling R93).
 */
export function drawnOn(s: OracleStory, lot: string, t: Day): OracleBuilding[] {
  return on(s, lot).filter((b) => {
    if (!upOn(b, t) || b.markOnly) return false;
    if (!b.flat) return true;
    const tiles = b.lots.filter((l) => s.tileLots.has(l));
    return tiles.length === 0 || tiles.some((l) => !tileStandsByWindow(s, l, t));
  });
}

/** When the tile building may stand, by what stood on the survey day ("The tile stands"). */
export function tileMayStand(
  s: OracleStory,
  lot: string,
  t: Day,
  withLeavings = true
): { stands: boolean; from: number; to: number; starts: number[] } {
  // Flat buildings have no say in when the tile building stands (ruling R65).
  const own = on(s, lot).filter((b) => !b.shared && !b.flat && b.arrival !== null);
  const endOf = (b: OracleBuilding) => b.end ?? OPEN_DAY;
  const up = own.filter((b) => b.arrival! <= s.survey && endOf(b) > s.survey);
  const clears = s.ground.get(lot)!.map((c) => c.day);
  let from: number;
  let to: number;
  if (up.length > 0 && up.every((b) => b.completed !== null && b.completed <= s.survey)) {
    from = Math.max(...up.map((b) => b.drawnUntil));
    to = Math.min(...up.map(endOf));
  } else if (up.length > 0) {
    // The old building: before the run of buildings that reaches the survey.
    let first = Math.min(...up.map((b) => b.arrival!));
    for (let grew = true; grew;) {
      grew = false;
      for (const b of own)
        if (b.arrival! < first && endOf(b) >= first) {
          first = b.arrival!;
          grew = true;
        }
    }
    from = Math.max(-Infinity, ...own.filter((b) => endOf(b) <= first).map(endOf));
    to = Math.min(first, ...clears.filter((d) => d >= from && d < first));
  } else {
    const gapFrom = Math.max(-Infinity, ...own.filter((b) => endOf(b) <= s.survey).map(endOf));
    const gapTo = Math.min(
      OPEN_DAY,
      ...own.filter((b) => b.arrival! > s.survey).map((b) => b.arrival!)
    );
    const lastClear = most(clears.filter((d) => d >= gapFrom && d <= s.survey));
    const nextClear = least(clears.filter((d) => d > s.survey && d < gapTo));
    from = lastClear ?? gapFrom;
    to = nextClear ?? gapTo;
  }
  // After an unfinished building left at another project's arrival, where the lot would be bare
  // (nothing of the lot drawn, no look that day but tape, which lies over it): the tile stands from that day to the next
  // clearing or arrival.
  // A flat building leaving counts as any does; only a solid one's arrival ends the window (R65).
  const leaving = on(s, lot).filter((b) => !b.shared && b.arrival !== null);
  const also: [number, number][] = [];
  for (const b of withLeavings ? leaving : []) {
    if (b.completed !== null || b.end === null) continue;
    const left = b.end;
    const under = flatOn(s, lot, left, false);
    if (solidOn(s, lot, left).length > 0 || (under !== null && under !== 'tape')) continue;
    const until = least([...clears, ...own.map((o) => o.arrival!)].filter((d) => d > left));
    also.push([left, until ?? OPEN_DAY]);
  }
  const windows: [number, number][] = [[from, to], ...also].filter(([a, z]) => a < z) as [
    number,
    number
  ][];
  // A window that never opens has no start.
  return {
    stands: windows.some(([a, z]) => t >= a && t < z),
    from: from < to ? from : -Infinity,
    to,
    starts: windows.map(([a]) => a).filter((a) => a > -Infinity)
  };
}

/** By its window: the tile building may stand, and no solid building of the lot is drawn. */
function tileStandsByWindow(s: OracleStory, lot: string, t: Day): boolean {
  return s.tileLots.has(lot) && solidOn(s, lot, t).length === 0 && tileMayStand(s, lot, t).stands;
}

/**
 * The tile building stands on day t: by its window, or, last of all (ruling R72), where nothing of
 * the lot is drawn and no look lies on its ground.
 */
export function tileStands(s: OracleStory, lot: string, t: Day): boolean {
  if (tileStandsByWindow(s, lot, t)) return true;
  return s.tileLots.has(lot) && drawnOn(s, lot, t).length === 0 && flatOn(s, lot, t) === null;
}

export type Flat = 'before' | 'tape' | 'cleared' | null;

/**
 * The flat look on day t, read in day order: an issue tapes the lot (sand stays sand), a clearing
 * sands it, and a building's arrival or the tile standing ends both. Before from the ruler where
 * something says a building stood or was replaced. A tape followed by nothing leaves after
 * QUIET_DAYS. Shown only while nothing is drawn (a demolition's tape round a building it ends is
 * the exception), before and sand never while the tile stands. Without the leavings (asked while
 * the tile's own days are still being read), only solid buildings count as drawn.
 */
export function flatOn(s: OracleStory, lot: string, t: Day, withLeavings = true): Flat {
  if (t < RULER) return null;
  const own = on(s, lot).filter((b) => !b.shared && b.arrival !== null);
  const demos = s.groundDemolitions.get(lot)!;
  const clears = s.ground.get(lot)!;
  const tileStarts = s.tileLots.has(lot) ? tileMayStand(s, lot, t, withLeavings).starts : [];
  type Event = { day: number; order: number; does: Flat | 'end'; demolition?: string };
  const events: Event[] = [
    ...demos
      .filter((d) => d.issued)
      .map((d) => ({
        day: dayOfText(d.issued!),
        order: 0,
        does: 'tape' as Flat,
        demolition: d.id
      })),
    // A clearing a building outlives (R85) leaves the lot to what is seen there: that building
    // drawn, or the tile standing.
    ...clears.map((c) => ({
      day: c.day,
      order: 1,
      does:
        c.from === 'demolition' &&
        own.some((b) => b.spares.has(c.thing!)) &&
        ((withLeavings ? drawnOn(s, lot, c.day) : solidOn(s, lot, c.day)).some((b) =>
          b.spares.has(c.thing!)
        ) ||
          (s.tileLots.has(lot) && tileMayStand(s, lot, c.day, withLeavings).stands))
          ? ('end' as const)
          : ('cleared' as Flat)
    })),
    ...tileStarts.map((d) => ({ day: d, order: 2, does: 'end' as const })),
    ...own.map((b) => ({ day: b.arrival!, order: 3, does: 'end' as const }))
  ].sort((x, y) => x.day - y.day || x.order - y.order);
  let look = (own.length > 0 || clears.length > 0 || demos.length > 0 ? 'before' : null) as Flat;
  let since = -Infinity;
  let tapeOf: string | undefined;
  for (const e of events) {
    if (e.day > t) break;
    const next: Flat =
      e.does === 'end' ? null : e.does === 'tape' && look === 'cleared' ? 'cleared' : e.does;
    if (next !== look) {
      look = next;
      since = e.day;
      tapeOf = e.demolition;
    }
  }
  if (look === 'tape' && !events.some((e) => e.day > since && e.does !== 'tape')) {
    // Followed by nothing but more issues: QUIET_DAYS after the last of them.
    const lastIssue = Math.max(...events.filter((e) => e.does === 'tape').map((e) => e.day));
    if (t >= lastIssue + QUIET_DAYS) return null;
  }
  const drawn = withLeavings ? drawnOn(s, lot, t) : solidOn(s, lot, t);
  if (look === 'tape') {
    const removal = clears.find((c) => c.from === 'demolition' && c.thing === tapeOf);
    // Round a building it ends, or one that outlives it (R85).
    const blocking = drawn.filter(
      (b) => !(removal && (clearingEnds(removal, b) || b.spares.has(removal.thing!)))
    );
    return blocking.length === 0 ? 'tape' : null;
  }
  if (look === null || drawn.length > 0) return null;
  if (s.tileLots.has(lot) && tileMayStand(s, lot, t, withLeavings).stands) return null;
  return look;
}

/** The demolition mark held after the clearing when nothing recorded follows. */
export function unknownNextOn(s: OracleStory, lot: string): Day | null {
  if (!s.tileLots.has(lot)) return null;
  const all = on(s, lot);
  const own = all.filter((b) => !b.shared && !b.flat && b.arrival !== null);
  const endOf = (b: OracleBuilding) => b.end ?? OPEN_DAY;
  if (own.some((b) => b.arrival! <= s.survey && endOf(b) > s.survey)) return null;
  if (own.some((b) => b.arrival! > s.survey)) return null;
  const gapFrom = Math.max(-Infinity, ...own.map(endOf));
  const last = most(
    s.ground
      .get(lot)!
      .map((c) => c.day)
      .filter((d) => d >= gapFrom && d <= s.survey)
  );
  if (last === null) return null;
  if (all.some((b) => b.arrival !== null && b.arrival > last)) return null;
  return last;
}

/**
 * Ruling R73: on a large lot, each clearing and demolition that clears no ground (R70) shows its
 * own mark, and only that, for MARK_HOLD_DAYS: a demolition from the day it was issued (else
 * completed), a clearing seen or stated from its own day. A demolition's own completion is its
 * demolition's, not a clearing of its own.
 */
export function ownMarksOn(
  s: OracleStory,
  lot: string,
  holdDays: number
): { of: 'tape' | 'cleared'; from: Day; to: Day }[] {
  const out: { of: 'tape' | 'cleared'; from: Day; to: Day }[] = [];
  const kept = s.groundDemolitions.get(lot)!;
  for (const d of s.demolitions.get(lot)!) {
    if (kept.includes(d)) continue;
    const from = day(d.issued) ?? day(d.completed);
    if (from !== null) out.push({ of: 'tape', from, to: from + holdDays });
  }
  const ground = s.ground.get(lot)!;
  for (const c of s.clearings.get(lot)!)
    if (c.from !== 'demolition' && !ground.includes(c))
      out.push({ of: 'cleared', from: c.day, to: c.day + holdDays });
  return out;
}

/** The lots the build counts shared (ruling R81). */
export const campusLots = (s: OracleStory): string[] =>
  Object.keys(s.file.shapes.lots).filter((lot) => s.file.shapes.lots[lot].shared === true);

/**
 * A mark-only building's mark (ruling R96), read from the record: it shows from its first stage of
 * its own (filed, approved, issued, begun or completed) where nothing else of it can. Begun, the
 * mark then runs as any flat building's, to COMPLETE_HOLD_DAYS after its completion (open while
 * unfinished). Never begun, it lasts while its permit's ghost would: through the dying look after
 * the permit's stated ending, or to the building's own end. Null for one not mark-only, shared, or with no day at all.
 */
export function markOnlyMarkOf(b: OracleBuilding, hold: number): [Day, Day] | null {
  if (!b.markOnly || b.shared) return null;
  const from = least([b.firstDay, b.arrival]);
  if (from === null) return null;
  let to: Day;
  if (b.arrival !== null) to = b.completed === null ? OPEN_DAY : b.completed + hold;
  else {
    const stated = least(b.permits.map((p) => day(p.ended?.day ?? undefined)));
    // The ghost of an ended permit shows its dying look for DYING_DAYS, then is gone.
    const gone = b.completed === null && stated !== null ? stated + DYING_DAYS : OPEN_DAY;
    to = Math.min(b.drawnUntil, gone);
  }
  return to > from ? [from, to] : null;
}
