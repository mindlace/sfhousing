import { describe, expect, it } from 'vitest';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import { OPEN_DAY } from '$lib/timelapse/time';
import { dayOfText, type Day } from './days';
import type { Alteration, Demolition, HistoryFile, NewBuilding, Thing } from './file';
import { historyFile } from './fixtures/build-file';
import { generator, makeCase, type Case } from './fixtures/random-lots';
import { Headline, homesCounted, type HeadlineAt } from './count';
import { planHistory, type HistoryPlan } from './lots';
import { endOf, mergeOneBuilding, oneBuildingGroup } from './phases';

// A seeded property test of the headline: random lots (fixtures/random-lots.ts) given homes,
// certificates, the City's rows, demolitions' homes and alterations, then Headline.at checked on
// every change day and the days beside it against a slow, plain sum over every thing. Fixed seeds,
// no clock. A failure prints the input.

const CASES = 3000;
const SEED = 20261218;

const text = (d: Day) => {
  const { y, m, d: dd } = utcParts(d);
  return `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
};

/** Gives a random case's things homes: certificates, the City's rows and alterations. */
function withHomes(input: Case, rnd: () => number): Thing[] {
  const chance = (p: number) => rnd() < p;
  const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const near = (d: Day) => text(d + between(-30, 400));
  const out: Thing[] = input.things.map((t) => {
    if (t.kind === 'building') {
      const b: NewBuilding = { ...t };
      b.homesPermitted = chance(0.2) ? null : between(1, 60);
      b.homes = chance(0.2) ? null : between(0, 60);
      if (b.delivered) {
        const delivered = dayOfText(b.delivered);
        b.certificates = [];
        for (let k = between(0, 3); k > 0; k--)
          b.certificates.push({
            day: chance(0.1) ? null : k === 1 ? b.delivered : near(delivered),
            homes: chance(0.2) ? 0 : between(1, 30)
          });
        if (chance(0.3)) b.finalCertificate = near(delivered);
        if (chance(0.4)) b.city = { netHomes: between(-3, 70), day: near(delivered) };
      }
      if (b.filedAs === 'alteration' || chance(0.1)) {
        b.filedAs = 'alteration';
        b.before = chance(0.3) ? null : between(0, 5);
        b.after = chance(0.2) ? null : between(0, 40);
      }
      return b;
    }
    if (t.kind === 'demolition') {
      const d: Demolition = { ...t };
      d.homesRemoved = chance(0.4) ? null : between(0, 6);
      if (chance(0.4))
        d.city = { netHomes: between(-6, 1), day: near(dayOfText(d.completed ?? '2010-01-01')) };
      return d;
    }
    return t;
  });
  const lots = input.lotSpecs.map((l) => l.id);
  for (let k = between(0, 3); k > 0; k--) {
    const a: Alteration = {
      id: `a${k}`,
      project: chance(0.3) ? out[0].project : `a${k}`,
      lots: [lots[between(0, lots.length - 1)]],
      kind: 'alteration',
      before: between(0, 5),
      after: between(0, 40),
      completed: text(between(dayFromUtc(2001, 1, 1), dayFromUtc(2026, 11, 1)))
    };
    if (chance(0.6))
      a.city = {
        netHomes: between(-4, 8),
        day: text(between(dayFromUtc(2001, 1, 1), dayFromUtc(2026, 11, 1)))
      };
    out.push(a);
  }
  return out;
}

/** The same calendar day a year before, read plainly: 29 February's is 28 February. */
function plainYearBefore(d: Day): Day {
  const { y, m, d: dd } = utcParts(d);
  return dayFromUtc(y - 1, m, m === 2 && dd === 29 ? 28 : dd);
}

/**
 * The headline on one day, summed over every thing with no index: each rule read plainly from the
 * file and the plans.
 */
function plainAt(f: HistoryFile, h: HistoryPlan, t: Day): HeadlineAt {
  const from = plainYearBefore(t);
  const inYear = (d: Day) => d > from && d <= t;
  const out: HeadlineAt = { completed: 0, removed: 0, underWay: 0, stalled: 0 };
  const things = f.record.projects.flatMap((p) => p.things);
  for (const thing of things) {
    if (thing.kind === 'alteration' && thing.city && inYear(dayOfText(thing.city.day))) {
      if (thing.city.netHomes > 0) out.completed += thing.city.netHomes;
      else out.removed -= thing.city.netHomes;
    }
    if (thing.kind === 'demolition' && thing.completed && inYear(dayOfText(thing.completed))) {
      if (thing.homesRemoved !== null) out.removed += thing.homesRemoved;
      else if (thing.city && thing.city.netHomes < 0) out.removed -= thing.city.netHomes;
    }
  }
  for (const plan of h.buildings) {
    const projectThings = f.record.projects.find((p) => p.id === plan.project)!.things;
    const kept = projectThings.find((x): x is NewBuilding => x.id === plan.id)!;
    const group = oneBuildingGroup(kept, projectThings);
    // Completed: each permit's homes in full, and the permit that counts the most.
    let best = { total: 0, inYear: 0, first: Infinity };
    for (const b of group) {
      if (!b.delivered) continue;
      const delivered = dayOfText(b.delivered);
      const days: [Day, number][] = b.certificates
        .filter((c) => c.homes > 0)
        .map((c) => [c.day ? dayOfText(c.day) : delivered, c.homes]);
      const certified = days.reduce((s, [, n]) => s + n, 0);
      if (days.length > 0 && b.city && b.city.netHomes > certified) {
        const lastDay = Math.max(...days.map(([d]) => d));
        days.push([
          b.finalCertificate ? dayOfText(b.finalCertificate) : lastDay,
          b.city.netHomes - certified
        ]);
      }
      if (days.length === 0) {
        let homes: number | null = b.homesPermitted;
        if (homes === null && b.city) homes = b.city.netHomes;
        if (
          homes === null &&
          b.filedAs === 'alteration' &&
          b.after !== null &&
          b.after !== undefined
        )
          homes = b.after - (b.before ?? 0);
        if (homes !== null && homes > 0) days.push([delivered, homes]);
      }
      const sum = days.reduce((s, [, n]) => s + n, 0);
      const first = days.length > 0 ? Math.min(...days.map(([d]) => d)) : Infinity;
      if (sum > best.total || (sum === best.total && sum > 0 && first < best.first))
        best = {
          total: sum,
          inYear: days.filter(([d]) => inYear(d)).reduce((s, [, n]) => s + n, 0),
          first
        };
    }
    out.completed += best.inYear;
    // Under way and stalled.
    const homes = Math.max(0, ...group.map((b) => b.homesPermitted ?? b.homes ?? 0));
    if (homes === 0 || plan.start === null) continue;
    const end = endOf(mergeOneBuilding(group, plan.id));
    const stop = Math.min(
      plan.completed ?? OPEN_DAY,
      plan.drawnUntil,
      end.kind === 2 ? end.day : OPEN_DAY
    );
    const stalled = plan.stalled.some((s) => t >= s.from && t < s.to);
    const going = t >= plan.start.day && t < stop && !stalled;
    if (stalled) out.stalled += homes;
    if (going) out.underWay += homes;
  }
  return out;
}

function changeDays(f: HistoryFile, h: HistoryPlan): Day[] {
  const days = new Set<Day>();
  const add = (d: Day | null | undefined) => {
    if (d !== null && d !== undefined && d < OPEN_DAY) {
      days.add(d);
      // And where it leaves the 12 months.
      const { y, m, d: dd } = utcParts(d);
      days.add(dayFromUtc(y + 1, m, dd));
    }
  };
  const counted = homesCounted(f, h);
  for (const c of [...counted.completed, ...counted.removed]) add(c.day);
  for (const s of [...counted.underWay, ...counted.stalled]) [s.from, s.to].forEach(add);
  for (const p of h.buildings) {
    [p.start?.day, p.completed, p.drawnUntil].forEach(add);
    for (const s of p.stalled) [s.from, s.to].forEach(add);
  }
  for (const t of f.record.projects.flatMap((p) => p.things)) {
    if (t.kind === 'alteration' && t.city) add(dayOfText(t.city.day));
    if (t.kind === 'demolition' && t.completed) add(dayOfText(t.completed));
    if (t.kind === 'building') for (const c of t.certificates) if (c.day) add(dayOfText(c.day));
  }
  return [...days].flatMap((d) => [d - 1, d, d + 1]);
}

function checkCase(f: HistoryFile): string[] {
  const failed: string[] = [];
  const h = planHistory(f);
  const headline = new Headline(f, h);
  const counted = homesCounted(f, h);
  // A building is never under way and stalled at once.
  for (const s of counted.stalled)
    for (const u of counted.underWay)
      if (u.thing === s.thing && u.from < s.to && s.from < u.to)
        failed.push(`${s.thing} under way and stalled over ${Math.max(u.from, s.from)}`);
  for (const t of changeDays(f, h)) {
    const fast = headline.at(t);
    const plain = plainAt(f, h, t);
    if (JSON.stringify(fast) !== JSON.stringify(plain))
      failed.push(`${t} (${text(t)}): ${JSON.stringify(fast)} != ${JSON.stringify(plain)}`);
    if (Object.values(fast).some((n) => n < 0))
      failed.push(`${t}: negative ${JSON.stringify(fast)}`);
    if (failed.length > 3) break;
  }
  return failed;
}

describe('the headline on random lots', () => {
  it(`matches a plain sum over every thing on ${CASES} seeded lots`, () => {
    const lots = generator(SEED);
    const homes = generator(SEED + 1);
    for (let i = 0; i < CASES; i++) {
      const input = makeCase(lots);
      const things = withHomes(input, homes);
      const f = historyFile(things, input.lotSpecs, input.facts);
      const failed = checkCase(f);
      expect(failed, `case ${i}: ${failed.join('; ')}\ninput: ${JSON.stringify(things)}`).toEqual(
        []
      );
    }
  });
});
