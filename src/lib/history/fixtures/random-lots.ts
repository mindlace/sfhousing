import { dayOfText, type Day, type Recorded } from '../days';
import type { DocumentEvent, ImageEvent, LotFacts, NewBuilding, Thing } from '../file';
import { building, demolition, historyFile, planningCase } from './build-file';
import {
  drawnOn as oracleDrawn,
  flatOn,
  oracleStory,
  tileMayStand,
  tileStands,
  unknownNextOn,
  type Flat,
  type OracleStory
} from './oracle';
import { lotContexts, planHistory, type HistoryPlan } from '../lots';
import { QUIET_DAYS, type BuildingPlan } from '../phases';
import { LOT_LOOK, SHARED_BUILDING_MARK } from '$lib/map/types';
import { COMPLETE_HOLD_DAYS } from '$lib/map/timelapse/constants';
import { OPEN_DAY } from '$lib/timelapse/time';
import { dayFromUtc, utcParts } from '$lib/fzp/time';

/**
 * Test-only: random lots for the property test (rules.property.spec.ts), the checks on each, and
 * the orders the review names. Fixed seeds, no clock.
 */

export const SEED = 20261217;
const RULER = dayOfText('2005-01-01');
const SURVEY = dayOfText('2023-04-30');
export const CASES = 3000;

/** FNV-1a over a text: a seed from a case. */
function hashOf(textIn: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < textIn.length; i++) h = Math.imul(h ^ textIn.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** mulberry32: a small seeded generator. */
export function generator(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FROM = dayFromUtc(2000, 1, 1);
const TO = dayFromUtc(2026, 11, 30);
const clamp = (d: Day) => Math.min(TO, Math.max(FROM, Math.round(d)));
const text = (d: Day) => {
  const { y, m, d: dd } = utcParts(clamp(d));
  return `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
};

const LOTS = ['A', 'B', 'C', 'D'];

export function makeCase(rnd: () => number) {
  const chance = (p: number) => rnd() < p;
  const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const lotCount = pick([1, 1, 2, 2, 3, 4]);
  const lots = LOTS.slice(0, lotCount);
  const lotSpecs = lots.map((id) => ({ id, tile: chance(0.55) }));
  // A building stands on a run of neighbouring lots, so runs overlap into chains.
  const where = () => {
    const a = between(0, lots.length - 1);
    const z = Math.min(lots.length - 1, a + (chance(0.5) ? 0 : between(1, 2)));
    return lots.slice(a, z + 1);
  };
  // Mostly in order, sometimes not: each day a step from the last, which may go back.
  let cursor = between(FROM, TO);
  const next = () => (cursor = clamp(cursor + between(-300, 1500)));
  const recordedAt = (d: Day): Recorded => {
    const r = rnd();
    if (r < 0.12) return { year: utcParts(clamp(d)).y };
    if (r < 0.3) return { month: text(d).slice(0, 7) };
    return { day: text(d) };
  };
  const things: Thing[] = [];
  const nBuildings = between(1, 3);
  for (let i = 0; i < nBuildings; i++) {
    cursor = between(FROM, TO);
    const on = where();
    const opt = (p: number) => (chance(p) ? text(next()) : undefined);
    const images: ImageEvent[] = [];
    for (let k = between(0, 3); k > 0; k--) {
      const event = pick<ImageEvent['event']>([
        'old-building-gone',
        'site-cleared',
        'work-seen',
        'structure-seen',
        'work-stopped',
        'work-resumed',
        'finished-seen'
      ]);
      const by = next();
      images.push({
        event,
        after: chance(0.4) ? recordedAt(by - between(30, 800)) : null,
        by: recordedAt(by),
        ...(event === 'work-stopped' && chance(0.3) ? { noWorkSeenBefore: true as const } : {})
      });
    }
    const documents: DocumentEvent[] = [];
    for (let k = between(0, 2); k > 0; k--)
      documents.push({
        stated: pick<DocumentEvent['stated']>(['ground-broken', 'paused', 'resumed']),
        by: chance(0.8) ? { day: text(next()) } : recordedAt(next())
      });
    const fields: Partial<NewBuilding> = {
      stories: chance(0.1) ? null : between(1, 15),
      filed: opt(0.5),
      approved: opt(0.3),
      issued: opt(0.7),
      authorised: opt(0.6),
      workBegan: opt(0.5),
      delivered: chance(0.15) ? text(between(SURVEY + 1, TO)) : opt(0.5),
      images,
      documents,
      imageRead: images.length > 0
    };
    if (fields.delivered && chance(0.25)) {
      // A clearing image soon after the delivery: its own, or a later building's.
      const after = dayOfText(fields.delivered) + between(-200, 400);
      images.push({
        event: pick(['old-building-gone', 'site-cleared'] as const),
        after: chance(0.5) ? recordedAt(after - between(30, 700)) : null,
        by: recordedAt(after)
      });
    }
    if (chance(0.2)) fields.ended = { how: 'expired', day: chance(0.8) ? text(next()) : null };
    const project = chance(0.2) && things.length > 0 ? pick(things).project : `b${i}`;
    const b = building(`b${i}`, on, { ...fields, project });
    things.push(b);
    if (chance(0.25))
      things.push(
        planningCase(`c${i}`, on, {
          project: b.project,
          filed: text(b.filed ? dayOfText(b.filed) - between(100, 2000) : next()),
          events: [text(next()), text(next())]
        })
      );
  }
  // The draws added for R58 and R65 take their own generator, seeded from the case so far, so the
  // cases the other property tests draw from `rnd` stay as they were.
  const extra = generator(hashOf(JSON.stringify(things)));
  if (chance(0.15)) {
    // A oneBuilding pair: a second permit of b0's building.
    const b0 = things.find((t): t is NewBuilding => t.id === 'b0')!;
    b0.oneBuilding = ['b0x'];
    cursor = between(FROM, TO);
    things.push(
      building('b0x', b0.lots, {
        project: b0.project,
        filedAs: 'alteration',
        oneBuilding: ['b0'],
        issued: text(next()),
        delivered: chance(0.5) ? text(next()) : undefined,
        // Shoring or an altered site permit, sometimes inspected before the main permit (R58).
        workBegan: extra() < 0.4 ? text(cursor + Math.floor(extra() * 1800) - 300) : undefined
      })
    );
  }
  const buildings = things.filter((t): t is NewBuilding => t.kind === 'building');
  for (let k = between(0, 3); k > 0; k--) {
    cursor = between(FROM, TO);
    const delivered = pick(buildings).delivered;
    // Sometimes a demolition issued on a building's delivery day.
    const issued = delivered && chance(0.1) ? delivered : chance(0.7) ? text(next()) : undefined;
    const completed = !issued || chance(0.6) ? text(next()) : undefined;
    const project = chance(0.3) ? pick(things).project : `d${k}`;
    things.push(demolition(`d${k}`, [pick(lots)], { issued, completed, project }));
  }
  const facts: LotFacts[] = lots
    .filter(() => chance(0.15))
    .map((lot) =>
      chance(0.5)
        ? { lot, cleared: recordedAt(between(FROM, TO)) }
        : { lot, oldBuildingGone: recordedAt(between(FROM, TO)) }
    );
  // Some buildings know no height: by the lot's ring, or no shape at all (R65).
  const noShape: string[] = [];
  const byLot: string[] = [];
  for (const b of things.filter((t) => t.kind === 'building'))
    if (extra() < 0.25) (extra() < 0.5 ? noShape : byLot).push(b.id);
  return { things, lotSpecs, facts, noShape, byLot };
}

/** The case's page file. */
export const fileOf = (input: Case) =>
  historyFile(input.things, input.lotSpecs, input.facts, input.noShape, input.byLot);

export type Case = ReturnType<typeof makeCase>;

const FLAT: number[] = [LOT_LOOK.before, LOT_LOOK.demolition, LOT_LOOK.cleared];
const STALLED: number[] = [LOT_LOOK.slab, LOT_LOOK.stalledFloors];
const FLAT_NAME: Record<number, Flat> = {
  [LOT_LOOK.before]: 'before',
  [LOT_LOOK.demolition]: 'tape',
  [LOT_LOOK.cleared]: 'cleared'
};

const drawnPlan = (p: BuildingPlan, t: number) => p.drawnSpans.some(([a, z]) => t >= a && t < z);
const hiddenOn = (h: HistoryPlan, lot: string, t: number) =>
  h.lots.get(lot)!.hide.some((e) => t >= e.day && (e.until === undefined || t < e.until));

/** The days to look at: every day something changes, and the days beside it, from the ruler. */
function changeDays(h: HistoryPlan, story: OracleStory): number[] {
  const changes = new Set<number>();
  const add = (d: number | null | undefined) => {
    if (d !== null && d !== undefined && Number.isFinite(d) && d < OPEN_DAY) changes.add(d);
  };
  for (const p of h.buildings) {
    [p.arrival, p.completed, p.firstDay, p.drawnUntil].forEach(add);
    for (const s of p.slots) [...s.window, ...Object.values(s.stages)].forEach(add);
    for (const s of p.stalled) [s.from, s.to].forEach(add);
  }
  for (const o of h.outlines) for (const w of o.windows) w.forEach(add);
  for (const [, lp] of h.lots) {
    for (const l of lp.looks) [l.from, l.to].forEach(add);
    for (const e of lp.hide) [e.day, e.until].forEach(add);
  }
  for (const b of story.buildings) [b.arrival, b.completed, b.end, b.drawnUntil].forEach(add);
  for (const [, cs] of story.clearings) for (const c of cs) add(c.day);
  return [...changes].flatMap((d) => [d - 1, d, d + 1]).filter((d) => d >= RULER);
}

/** Every check on one case; returns what failed, empty when all hold. */
export function checkCase(input: Case): string[] {
  const file = fileOf(input);
  const contexts = lotContexts(file);
  const h = planHistory(file);
  const story = oracleStory(file);
  const failed: string[] = [];
  const fail = (why: string) => {
    if (failed.length < 4) failed.push(why);
  };

  // Ranges and hides.
  for (const p of h.buildings) {
    for (const s of p.slots)
      if (!(s.window[0] < s.window[1])) fail(`${p.id}: slot window ${s.window}`);
    for (const s of p.stalled) if (!(s.from < s.to)) fail(`${p.id}: stall ${s.from} to ${s.to}`);
  }
  for (const o of h.outlines)
    for (const [a, z] of o.windows) if (!(a < z)) fail(`${o.thing}: outline ${a} to ${z}`);
  for (const [lot, lp] of h.lots) {
    for (const l of lp.looks)
      if (!(l.from < l.to)) fail(`${lot}: look ${l.kind} ${l.from} to ${l.to}`);
    const hides = [...lp.hide].sort((x, y) => x.day - y.day);
    hides.forEach((e, i) => {
      if (e.until !== undefined && !(e.day < e.until)) fail(`${lot}: hide ${e.day} to ${e.until}`);
      const after = hides[i + 1];
      if (after && (e.until === undefined || after.day < e.until))
        fail(`${lot}: hides overlap at ${after.day}`);
    });
  }

  // Tape's length: it ends at the next thing to happen on the lot, else QUIET_DAYS after the issue.
  for (const [lot, lp] of h.lots)
    for (const l of lp.looks.filter((x) => x.kind === LOT_LOOK.demolition)) {
      const issues = (story.demolitions.get(lot) ?? [])
        .filter((d) => d.issued && dayOfText(d.issued) < l.to)
        .map((d) => dayOfText(d.issued!));
      if (issues.length === 0) {
        fail(`${lot}: tape from ${l.from} with no demolition issued by then`);
        continue;
      }
      const issue = Math.max(...issues);
      const events = [
        ...story.clearings.get(lot)!.map((c) => c.day),
        ...story.buildings
          .filter((b) => b.lots.includes(lot) && !b.shared && b.arrival !== null)
          .map((b) => b.arrival!),
        ...(story.tileLots.has(lot) ? tileMayStand(story, lot, l.from).starts : [])
      ].filter((d) => d > issue);
      const limit = events.length > 0 ? Math.min(...events) : issue + QUIET_DAYS;
      if (l.to > limit) fail(`${lot}: tape from ${l.from} runs to ${l.to}, past ${limit}`);
    }

  for (const t of changeDays(h, story)) {
    for (const [lot, lp] of h.lots) {
      const shown = lp.looks.filter((l) => t >= l.from && t < l.to);
      const flat = shown.filter((l) => FLAT.includes(l.kind));
      const stalled = shown.filter((l) => STALLED.includes(l.kind));
      const standing = h.buildings.filter((p) => p.lots.includes(lot) && drawnPlan(p, t));
      const tile = contexts.get(lot)!.tileTopM !== null;
      const hidden = tile && hiddenOn(h, lot, t);
      // A flat building is drawn with the tile on a lot only where another of its tile lots has
      // lost its tile building that day (R65): a footprint lies under it there.
      const hiddenElsewhere = (p: BuildingPlan) =>
        p.flat &&
        p.lots.some((l) => l !== lot && contexts.get(l)!.tileTopM !== null && hiddenOn(h, l, t));
      const withTile = standing.filter((p) => !hiddenElsewhere(p));
      const stalledWithTile = stalled.filter(
        (l) => !standing.some((p) => p.project === l.project && hiddenElsewhere(p))
      );

      if (flat.length > 1) fail(`${lot} on ${t}: ${flat.length} flat looks`);
      if (new Set(stalled.map((l) => l.project)).size > 1 && !mayStallTogether(story, lot, t))
        fail(`${lot} on ${t}: stalled looks of two projects`);
      if (
        flat.some((l) => l.kind !== LOT_LOOK.demolition) &&
        (standing.length > 0 || stalled.length > 0)
      )
        fail(`${lot} on ${t}: a flat look under a drawn building`);
      if (tile && withTile.length > 0 && !hidden)
        fail(`${lot} on ${t}: ${withTile[0].id} drawn with the tile building`);
      if (tile && stalledWithTile.length > 0 && !hidden)
        fail(`${lot} on ${t}: a stall under the tile building`);
      for (const l of stalled)
        if (!standing.some((p) => p.project === l.project))
          fail(`${lot} on ${t}: a stall of ${l.project} with its building not drawn`);

      // A gap: the tile hidden, nothing drawn and no look.
      if (hidden && standing.length === 0 && flat.length === 0 && stalled.length === 0) {
        const bare = bareReason(story, lot, t, gapStartOf(h, lot, t));
        if (bare === null) fail(`${lot} on ${t}: a gap (tile hidden, nothing drawn, no look)`);
      }

      // The independent reading.
      const expected = oracleDrawn(story, lot, t)
        .map((b) => b.id)
        .sort();
      const got = standing.map((p) => p.id).sort();
      if (expected.join() !== got.join())
        fail(
          `${lot} on ${t}: drawn ${got.join() || 'none'}, the rules say ${expected.join() || 'none'}`
        );
      if (tile && hidden === tileStands(story, lot, t))
        fail(`${lot} on ${t}: tile ${hidden ? 'hidden' : 'standing'}, the rules say otherwise`);
      const flatGot = flat.length > 0 ? FLAT_NAME[flat[0].kind] : null;
      const flatWant = flatOn(story, lot, t);
      if (flatGot !== flatWant) fail(`${lot} on ${t}: flat ${flatGot}, the rules say ${flatWant}`);
    }
    for (const o of h.outlines)
      if (o.windows.some(([a, z]) => t >= a && t < z))
        for (const p of h.buildings.filter((b) => b.project === o.project))
          if (p.slots.some((s) => t >= s.window[0] && t < s.window[1]))
            fail(`${o.project} on ${t}: outline and ghost together`);
  }

  // A multi-lot building never leaves part of itself: where it goes, each of its tile lots shows
  // the tile, another building or a look.
  for (const p of h.buildings) {
    if (p.shared || p.lots.length < 2 || p.drawnUntil >= OPEN_DAY || p.arrival === null) continue;
    const t = p.drawnUntil;
    if (t < RULER) continue;
    for (const lot of p.lots) {
      if (contexts.get(lot)!.tileTopM === null || !hiddenOn(h, lot, t)) continue;
      const other = h.buildings.some((q) => q !== p && q.lots.includes(lot) && drawnPlan(q, t));
      const look = h.lots
        .get(lot)!
        .looks.some(
          (l) => t >= l.from && t < l.to && (FLAT.includes(l.kind) || STALLED.includes(l.kind))
        );
      if (!other && !look && bareReason(story, lot, t, gapStartOf(h, lot, t)) === null)
        fail(`${p.id} leaves ${lot} on ${t} with nothing there`);
    }
  }

  // A flat building shows by the shared building's mark on its first lot, as a shared one does.
  for (const b of story.buildings) {
    if (!b.flat || b.shared || b.arrival === null) continue;
    const until = b.completed === null ? OPEN_DAY : b.completed + COMPLETE_HOLD_DAYS;
    const marked = h.lots
      .get(b.lots[0])!
      .looks.some(
        (l) =>
          l.markOf === SHARED_BUILDING_MARK &&
          l.project === b.project &&
          l.from === b.arrival &&
          l.to === until
      );
    if (!marked) fail(`${b.id}: flat, no mark from ${b.arrival} to ${until}`);
  }

  // Unknown next: the plan's mark and the rules' agree.
  for (const [lot, lp] of h.lots) {
    const want = unknownNextOn(story, lot);
    const marks = lp.looks.filter(
      (l) => l.kind === LOT_LOOK.mark && l.from === want && l.to === (want ?? 0) + 180
    );
    const got = contexts.get(lot)!.story.unknownNext?.day ?? null;
    if (got !== want || (want !== null && marks.length === 0))
      fail(`${lot}: unknown next ${got}, the rules say ${want}`);
  }
  return failed;
}

/**
 * Buildings of two projects may stall on one lot at once only where the later one's arrival does
 * not end the earlier: they came the same day, the earlier was completed after it, or it has an
 * event of its own after it.
 */
function mayStallTogether(story: OracleStory, lot: string, t: number): boolean {
  const up = oracleDrawn(story, lot, t).sort((x, y) => x.arrival! - y.arrival!);
  return up.every((early, i) =>
    up
      .slice(i + 1)
      .every(
        (late) =>
          late.project === early.project ||
          late.arrival === early.arrival ||
          early.completed !== null ||
          (early.lastEvent !== null && early.lastEvent > late.arrival!)
      )
  );
}

/**
 * The day the gap on a lot at t began: the latest of the hide's start, the end of a building
 * drawn there and the end of a look there, all by t. Tape lies over what is beneath it, so its
 * end starts no gap.
 */
export function gapStartOf(h: HistoryPlan, lot: string, t: number): number {
  const hide = h.lots
    .get(lot)!
    .hide.find((e) => t >= e.day && (e.until === undefined || t < e.until));
  const ends = [
    // A hide from the ruler may have begun before it.
    hide && hide.day > RULER ? hide.day : -Infinity,
    ...h.buildings
      .filter((p) => p.lots.includes(lot) && !p.shared && p.arrival !== null && p.drawnUntil <= t)
      .map((p) => p.drawnUntil),
    ...h.lots
      .get(lot)!
      .looks.filter(
        (l) =>
          (FLAT.includes(l.kind) || STALLED.includes(l.kind)) &&
          l.kind !== LOT_LOOK.demolition &&
          l.to <= t
      )
      .map((l) => l.to)
  ];
  return Math.max(...ends);
}

/**
 * Where the rules leave a tile lot bare (hidden, nothing drawn, no look), the case's name; null
 * where they do not:
 * - nothing recorded yet: no building, clearing or demolition on the lot by t;
 * - a gap that began (`gapStart`) on the day a building of the lot ended on another of its lots
 *   (a building ends on all its lots at once), where it was drawn until then or the tile window
 *   closed then, with nothing on the lot since.
 */
export function bareReason(
  story: OracleStory,
  lot: string,
  t: number,
  gapStart: number
): string | null {
  const before = story.buildings.some(
    (b) => b.lots.includes(lot) && b.arrival !== null && b.arrival <= t
  );
  const cleared = story.clearings.get(lot)!.some((c) => c.day <= t);
  const issued = (story.demolitions.get(lot) ?? []).some(
    (d) => d.issued && dayOfText(d.issued) <= t
  );
  if (!before && !cleared && !issued) return 'nothing recorded yet';
  const here = [
    ...story.clearings.get(lot)!.map((c) => c.day),
    ...story.buildings
      .filter((b) => b.lots.includes(lot) && !b.shared && b.arrival !== null)
      .map((b) => b.arrival!)
  ];
  const window = story.tileLots.has(lot) ? tileMayStand(story, lot, t) : null;
  const endedElsewhere = story.buildings.some(
    (g) =>
      g.lots.includes(lot) &&
      g.lots.length > 1 &&
      !g.shared &&
      g.end !== null &&
      g.end === gapStart &&
      (g.drawnUntil === g.end || window?.to === g.end) &&
      !here.some((d) => d >= g.end! && d <= t)
  );
  if (endedElsewhere) return 'its building ended on another lot';
  return null;
}

/** The orders the reviewer's table names; each must occur. */
export function ordersOf(input: Case): string[] {
  const file = fileOf(input);
  const h = planHistory(file);
  const contexts = lotContexts(file);
  const story = oracleStory(file);
  const out: string[] = [];
  const has = (name: string, yes: boolean) => yes && out.push(name);
  const buildings = input.things.filter((t): t is NewBuilding => t.kind === 'building');
  const demolitions = input.things.filter((t) => t.kind === 'demolition');
  const d = (s?: string) => (s ? dayOfText(s) : null);
  const recordedAll = [
    ...buildings.flatMap((b) => [
      ...b.images.flatMap((e) => [e.by, e.after]),
      ...b.documents.map((x) => x.by)
    ]),
    ...input.facts.flatMap((f) => [f.cleared, f.oldBuildingGone])
  ];
  has(
    'delivery before the inspections start',
    buildings.some((b) => b.delivered && b.workBegan && b.delivered < b.workBegan)
  );
  has(
    'delivered, authorised before a demolition on its lot completes',
    buildings.some(
      (b) =>
        b.delivered &&
        b.authorised &&
        demolitions.some(
          (x) =>
            x.kind === 'demolition' &&
            x.completed &&
            x.lots.some((l) => b.lots.includes(l)) &&
            b.authorised! < x.completed
        )
    )
  );
  has(
    'two completed demolitions on one lot',
    LOTS.some(
      (l) =>
        demolitions.filter((x) => x.kind === 'demolition' && x.completed && x.lots.includes(l))
          .length >= 2
    )
  );
  has(
    'same-day stop and resumption',
    buildings.some((b) =>
      b.documents.some(
        (x) =>
          x.stated === 'paused' &&
          b.documents.some(
            (y) => y.stated === 'resumed' && JSON.stringify(y.by) === JSON.stringify(x.by)
          )
      )
    )
  );
  has(
    'a stall',
    h.buildings.some((p) => p.stalled.length > 0)
  );
  has(
    'an open stall',
    h.buildings.some((p) => p.stalled.some((s) => s.to >= OPEN_DAY))
  );
  has(
    'start before 2005',
    h.buildings.some((p) => p.start !== null && p.start.day < RULER)
  );
  has(
    'delivered before 2005',
    h.buildings.some((p) => p.completed !== null && p.completed < RULER)
  );
  has(
    'delivered before 2005, a removal after',
    story.buildings.some(
      (b) =>
        b.completed !== null &&
        b.completed < RULER &&
        b.lots.some((l) => story.clearings.get(l)!.some((c) => c.day > RULER))
    )
  );
  has(
    'no filed day',
    buildings.some((b) => !b.filed)
  );
  has(
    'two-lot building',
    buildings.some((b) => b.lots.length === 2)
  );
  has(
    'three or more lots',
    buildings.some((b) => b.lots.length >= 3)
  );
  has(
    'a chain of lots',
    buildings.some((a) =>
      buildings.some(
        (b) =>
          a !== b &&
          a.lots.some((l) => b.lots.includes(l)) &&
          b.lots.some((l) => !a.lots.includes(l)) &&
          a.lots.some((l) => !b.lots.includes(l))
      )
    )
  );
  has(
    'two-lot building, lots cleared on different days',
    story.buildings.some(
      (b) =>
        b.lots.length >= 2 &&
        new Set(
          b.lots.map((l) =>
            story.clearings
              .get(l)!
              .map((c) => c.day)
              .join()
          )
        ).size > 1
    )
  );
  has(
    'demolition issued between arrival and completion',
    story.buildings.some(
      (b) =>
        b.arrival !== null &&
        b.completed !== null &&
        demolitions.some(
          (x) =>
            x.kind === 'demolition' &&
            x.issued &&
            x.lots.some((l) => b.lots.includes(l)) &&
            d(x.issued)! > b.arrival! &&
            d(x.issued)! < b.completed!
        )
    )
  );
  has(
    'unknown next',
    [...contexts.values()].some((c) => c.story.unknownNext !== null)
  );
  has(
    'shared',
    h.buildings.some((p) => p.shared)
  );
  has(
    'start by ground-break',
    h.buildings.some((p) => p.start?.by === 'document')
  );
  has(
    'ended by a removal',
    story.buildings.some(
      (b) =>
        b.end !== null && b.lots.some((l) => story.clearings.get(l)!.some((c) => c.day === b.end))
    )
  );
  has(
    'tile hand-over',
    story.buildings.some((b) => b.drawnUntil < (b.end ?? OPEN_DAY))
  );
  has(
    'two buildings standing at once',
    story.buildings.some((a) =>
      story.buildings.some(
        (b) =>
          a !== b &&
          a.arrival !== null &&
          b.arrival !== null &&
          a.lots.some((l) => b.lots.includes(l)) &&
          a.arrival <= b.arrival &&
          b.arrival < a.drawnUntil
      )
    )
  );
  has(
    'oneBuilding pair',
    buildings.some((b) => b.oneBuilding)
  );
  has(
    "a building's own clearing image after its delivery",
    buildings.some(
      (b) =>
        b.delivered &&
        b.images.some(
          (e) =>
            (e.event === 'old-building-gone' || e.event === 'site-cleared') &&
            dayOfText(b.delivered!) < (e.by.day ? dayOfText(e.by.day) : Infinity)
        )
    )
  );
  has(
    "another's clearing image soon after a delivery",
    story.buildings.some(
      (b) =>
        b.completed !== null &&
        b.lots.some((l) =>
          story.clearings
            .get(l)!
            .some(
              (c) =>
                c.from === 'image' &&
                !b.ids.includes(c.thing!) &&
                c.day > b.completed! &&
                c.day < b.completed! + 400
            )
        )
    )
  );
  has(
    'two stalled looks at once on one lot',
    [...h.lots.values()].some((lp) => {
      const st = lp.looks.filter((l) => STALLED.includes(l.kind));
      return st.some((a) => st.some((b) => a !== b && a.from < b.to && b.from < a.to));
    })
  );
  has(
    'a building with no stories',
    buildings.some((b) => b.stories === null)
  );
  has(
    'a year-only time',
    recordedAll.some((r) => r?.year !== undefined)
  );
  has(
    'a range image',
    buildings.some((b) => b.images.some((e) => e.after !== null))
  );
  has(
    'delivery after the survey',
    buildings.some((b) => b.delivered && dayOfText(b.delivered) > SURVEY)
  );
  has(
    'demolition issued on the delivery day',
    demolitions.some(
      (x) =>
        x.kind === 'demolition' && buildings.some((b) => b.delivered && b.delivered === x.issued)
    )
  );
  has(
    "unfinished building left at another project's arrival",
    story.buildings.some((b) => b.completed === null && b.end !== null)
  );
  const flatOnTile = story.buildings.filter(
    (b) => b.flat && !b.shared && b.arrival !== null && b.lots.some((l) => story.tileLots.has(l))
  );
  has('a flat building on a tile lot', flatOnTile.length > 0);
  has(
    'a flat building drawn where the tile is hidden',
    h.buildings.some(
      (p) =>
        p.flat && p.drawnSpans.length > 0 && p.lots.some((l) => contexts.get(l)!.tileTopM !== null)
    )
  );
  has(
    'a flat building beside a solid one standing',
    flatOnTile.some((f) =>
      story.buildings.some(
        (b) =>
          !b.flat &&
          !b.shared &&
          b.arrival !== null &&
          b.lots.some((l) => f.lots.includes(l)) &&
          b.arrival < f.drawnUntil &&
          f.arrival! < b.drawnUntil
      )
    )
  );
  has(
    "a oneBuilding pair begun on the second permit's inspections",
    story.buildings.some(
      (b) =>
        b.permits.length > 1 &&
        b.permits.some(
          (p, i) =>
            i > 0 &&
            p.workBegan !== undefined &&
            (b.permits[0].workBegan === undefined || p.workBegan < b.permits[0].workBegan)
        )
    )
  );
  return out;
}

export const ORDERS = [
  'delivery before the inspections start',
  'delivered, authorised before a demolition on its lot completes',
  'two completed demolitions on one lot',
  'same-day stop and resumption',
  'a stall',
  'an open stall',
  'start before 2005',
  'delivered before 2005',
  'delivered before 2005, a removal after',
  'no filed day',
  'two-lot building',
  'three or more lots',
  'a chain of lots',
  'two-lot building, lots cleared on different days',
  'demolition issued between arrival and completion',
  'unknown next',
  'shared',
  'start by ground-break',
  'ended by a removal',
  'tile hand-over',
  'two buildings standing at once',
  'oneBuilding pair',
  "a building's own clearing image after its delivery",
  "another's clearing image soon after a delivery",
  'two stalled looks at once on one lot',
  'a building with no stories',
  'a year-only time',
  'a range image',
  'delivery after the survey',
  'demolition issued on the delivery day',
  "unfinished building left at another project's arrival",
  'a flat building on a tile lot',
  'a flat building drawn where the tile is hidden',
  'a flat building beside a solid one standing',
  "a oneBuilding pair begun on the second permit's inspections"
];
