import { describe, expect, it } from 'vitest';
import { dayOfText, type Day } from './days';
import type { DocumentEvent, ImageEvent, LotFacts, NewBuilding, Thing } from './file';
import { building, demolition, historyFile, planningCase } from './fixtures/build-file';
import { lotContexts, planHistory } from './lots';
import { LOT_LOOK } from '$lib/map/types';
import { OPEN_DAY } from '$lib/timelapse/time';
import { dayFromUtc, utcParts } from '$lib/fzp/time';

// A seeded property test: thousands of lots with random events, checked on every day where
// something changes and the days beside it. Fixed seed, no clock. A failure prints the input.

const SEED = 20261217;
const RULER = dayOfText('2005-01-01');
const CASES = 3000;

/** mulberry32: a small seeded generator. */
function generator(seed: number) {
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
const text = (d: Day) => {
  const { y, m, d: dd } = utcParts(Math.min(TO, Math.max(FROM, Math.round(d))));
  return `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
};

function makeCase(rnd: () => number) {
  const chance = (p: number) => rnd() < p;
  const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const lots = chance(0.5) ? ['A'] : ['A', 'B'];
  const lotSpecs = lots.map((id) => ({ id, tile: chance(0.5) }));
  // Mostly in order, sometimes not: each day a step from the last, which may go back.
  let cursor = between(FROM, TO);
  const next = () => (cursor = Math.min(TO, Math.max(FROM, cursor + between(-300, 1500))));
  const things: Thing[] = [];
  const recorded = () =>
    chance(0.2) ? { month: text(next()).slice(0, 7) } : { day: text(next()) };
  const nBuildings = between(1, 3);
  for (let i = 0; i < nBuildings; i++) {
    cursor = between(FROM, TO);
    const where = lots.length === 1 ? ['A'] : pick([['A'], ['B'], ['A', 'B']]);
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
      images.push({
        event,
        after: null,
        by: recorded(),
        ...(event === 'work-stopped' && chance(0.3) ? { noWorkSeenBefore: true as const } : {})
      });
    }
    const documents: DocumentEvent[] = [];
    for (let k = between(0, 2); k > 0; k--)
      documents.push({
        stated: pick<DocumentEvent['stated']>(['ground-broken', 'paused', 'resumed']),
        by: { day: text(next()) }
      });
    const fields: Partial<NewBuilding> = {
      stories: between(1, 15),
      filed: opt(0.5),
      approved: opt(0.3),
      issued: opt(0.7),
      authorised: opt(0.6),
      workBegan: opt(0.5),
      delivered: opt(0.5),
      images,
      documents,
      imageRead: images.length > 0
    };
    if (chance(0.2)) fields.ended = { how: 'expired', day: chance(0.8) ? text(next()) : null };
    const b = building(`b${i}`, where, fields);
    things.push(b);
    if (chance(0.25))
      things.push(
        planningCase(`c${i}`, where, {
          project: b.project,
          filed: text(b.filed ? dayOfText(b.filed) - between(100, 2000) : next()),
          events: [text(next()), text(next())]
        })
      );
  }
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
        delivered: chance(0.5) ? text(next()) : undefined
      })
    );
  }
  for (let k = between(0, 3); k > 0; k--) {
    cursor = between(FROM, TO);
    const issued = chance(0.7) ? text(next()) : undefined;
    const completed = !issued || chance(0.6) ? text(next()) : undefined;
    const project = chance(0.3) ? pick(things).project : `d${k}`;
    things.push(demolition(`d${k}`, [pick(lots)], { issued, completed, project }));
  }
  const facts: LotFacts[] = lots
    .filter(() => chance(0.2))
    .map((lot) =>
      chance(0.5)
        ? { lot, cleared: { day: text(between(FROM, TO)) } }
        : { lot, oldBuildingGone: { day: text(between(FROM, TO)) } }
    );
  return { things, lotSpecs, facts };
}

const FLAT: number[] = [LOT_LOOK.before, LOT_LOOK.demolition, LOT_LOOK.cleared];
const STALLED: number[] = [LOT_LOOK.slab, LOT_LOOK.stalledFloors];

/** Every check on one case; returns what failed, empty when all hold. */
function checkCase(input: ReturnType<typeof makeCase>): string[] {
  const file = historyFile(input.things, input.lotSpecs, input.facts);
  const contexts = lotContexts(file);
  const h = planHistory(file);
  const failed: string[] = [];
  const fail = (why: string) => failed.length < 3 && failed.push(why);

  const changes = new Set<number>();
  const add = (d: number | null | undefined) => {
    if (d !== null && d !== undefined && Number.isFinite(d) && d < OPEN_DAY) changes.add(d);
  };
  for (const p of h.buildings) {
    [p.arrival, p.completed, p.firstDay, p.drawnUntil].forEach(add);
    for (const s of p.slots) {
      s.window.forEach(add);
      Object.values(s.stages).forEach(add);
      if (!(s.window[0] < s.window[1])) fail(`${p.id}: slot window ${s.window}`);
    }
    for (const s of p.stalled) {
      [s.from, s.to].forEach(add);
      if (!(s.from < s.to)) fail(`${p.id}: stall ${s.from} to ${s.to}`);
    }
  }
  for (const o of h.outlines)
    for (const [a, z] of o.windows) {
      [a, z].forEach(add);
      if (!(a < z)) fail(`${o.thing}: outline ${a} to ${z}`);
    }
  for (const [lot, lp] of h.lots) {
    for (const l of lp.looks) {
      [l.from, l.to].forEach(add);
      if (!(l.from < l.to)) fail(`${lot}: look ${l.kind} ${l.from} to ${l.to}`);
    }
    const hides = [...lp.hide].sort((x, y) => x.day - y.day);
    hides.forEach((e, i) => {
      add(e.day);
      add(e.until);
      if (e.until !== undefined && !(e.day < e.until)) fail(`${lot}: hide ${e.day} to ${e.until}`);
      const after = hides[i + 1];
      if (after && (e.until === undefined || after.day < e.until))
        fail(`${lot}: hides overlap at ${after.day}`);
    });
  }

  const own = h.buildings.filter((p) => !p.shared);
  const drawnOn = (p: (typeof own)[number], t: number) =>
    p.arrival !== null && t >= p.arrival && t < p.drawnUntil;
  // The page shows the ruler's days only, from 1 January 2005.
  const days = [...changes].flatMap((d) => [d - 1, d, d + 1]).filter((d) => d >= RULER);
  for (const t of days) {
    for (const [lot, lp] of h.lots) {
      const shown = lp.looks.filter((l) => t >= l.from && t < l.to);
      const flat = shown.filter((l) => FLAT.includes(l.kind));
      const stalled = shown.filter((l) => STALLED.includes(l.kind));
      if (flat.length > 1) fail(`${lot} on ${t}: ${flat.length} flat looks`);
      const projects = stalled.map((l) => l.project);
      if (new Set(projects).size < projects.length)
        fail(`${lot} on ${t}: two stalled looks of one building`);
      const standing = own.filter((p) => p.lots.includes(lot) && drawnOn(p, t));
      if (flat.length > 0 && (standing.length > 0 || stalled.length > 0))
        fail(`${lot} on ${t}: a flat look under a drawn building`);
      if (contexts.get(lot)!.tileTopM !== null && standing.length > 0) {
        const hidden = lp.hide.some((e) => t >= e.day && (e.until === undefined || t < e.until));
        if (!hidden) fail(`${lot} on ${t}: ${standing[0].id} drawn with the tile building`);
      }
    }
    for (const o of h.outlines)
      if (o.windows.some(([a, z]) => t >= a && t < z))
        for (const p of h.buildings.filter((b) => b.project === o.project))
          if (p.slots.some((s) => t >= s.window[0] && t < s.window[1]))
            fail(`${o.project} on ${t}: outline and ghost together`);
  }
  for (const p of own) {
    if (p.completed === null || p.drawnUntil >= OPEN_DAY) continue;
    const removed = p.lots.some((lot) =>
      contexts.get(lot)!.story.removals.some((r) => r.day > p.completed!)
    );
    const tileTakesOver = p.lots.some((lot) => {
      if (contexts.get(lot)!.tileTopM === null) return false;
      const t = p.drawnUntil;
      return !h.lots
        .get(lot)!
        .hide.some((e) => t >= e.day && (e.until === undefined || t < e.until));
    });
    if (!removed && !tileTakesOver) fail(`${p.id}: gone on ${p.drawnUntil} with nothing to end it`);
  }
  return failed;
}

describe('the rules on random lots', () => {
  it(`holds on ${CASES} seeded lots`, () => {
    const rnd = generator(SEED);
    for (let i = 0; i < CASES; i++) {
      const input = makeCase(rnd);
      const failed = checkCase(input);
      expect(failed, `case ${i}: ${failed.join('; ')}\ninput: ${JSON.stringify(input)}`).toEqual(
        []
      );
    }
  });
});
