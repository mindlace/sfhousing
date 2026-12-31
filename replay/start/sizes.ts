import { lastDayOf, shiftYears } from '../lib/days';
import {
  cut,
  eventOf,
  finishedOf,
  homesOf,
  noCounts,
  type IsoDay,
  type Project,
  type ReplayedHistory,
  type Sourced,
  type StartCounts,
  type Thing,
  type UnderWay
} from '../lib/form';
import { cmp } from '../lib/order';
import { failureOf } from '../measures/incidence';
import type { DatedFloor } from '../record/floor';
import { floorKnownBy, hasSize, planKnownBy, type LotsThen } from './floor';

/**
 * The projects under way on a day, the homes and the floor of each building of theirs, and what one
 * with only a Planning case plans.
 *
 * A building the roll already shows, but the history never finishes, or finishes only years later,
 * is under way, though its homes are on its lot too: the history is what engines are scored
 * against.
 *
 * A thing filed after the day is not there, even when an event of it is wrongly dated before.
 * A building is under way when its permit was filed by the day and it was neither finished nor
 * ended by it. A Planning case is under way when filed by the day and not ended or withdrawn; it
 * brings its project only when the project has no building by the day. A project comes with what
 * is dated by the day: an event known only to its year counts once the whole year is past. Its
 * things name the lots of the day, not today's ids, which would tell of later changes; a lot with
 * none on the day is left out.
 *
 * A building's size is, in this order: its own figure dated by the day; the most homes, above 0,
 * that a Planning case of the project had by the day, shared over the project's unsized buildings
 * with the remainder to the first; its later permitted homes, carried back; none.
 *
 * No thing here has its `floor`, whose figures may be of any day: floor.ts gives what is known of it.
 */

/** A project with no event in this long before the day is quiet. */
const QUIET_YEARS = 5;

/** A thing as it was known on the day. */
function asKnown(thing: Thing, day: IsoDay, lotsThen: LotsThen): Thing {
  const { seenUntil, floor: _floor, ...rest } = thing;
  return {
    ...rest,
    lots: [...new Set(thing.lots.flatMap(lotsThen))].sort(cmp),
    events: thing.events.map((e) => ({
      ...e,
      also: e.also.filter((other) => lastDayOf(other) <= day)
    })),
    figures: thing.figures.filter((f) => f.when !== null && lastDayOf(f.when) <= day),
    site: null,
    ...(seenUntil && seenUntil <= day ? { seenUntil } : {})
  };
}

export function projectsUnderWay(
  day: IsoDay,
  record: ReplayedHistory,
  lotsThen: LotsThen,
  dated: Pick<DatedFloor, 'plans' | 'spreads'>
): { underWay: UnderWay[]; counts: StartCounts } {
  const whole = new Map(record.projects.flatMap((p) => p.things).map((t) => [t.id, t]));
  const filedBy = (thing: Thing): boolean => {
    const all = whole.get(thing.id)!;
    const filed = eventOf(all, 'permit-filed') ?? eventOf(all, 'filed') ?? all.events[0];
    return lastDayOf(filed.when) <= day;
  };
  const quietBefore = shiftYears(day, -QUIET_YEARS);
  const counts = noCounts();

  const sizesOf = (buildings: Thing[], cases: Thing[]): UnderWay['sizes'] => {
    const planned = Math.max(0, ...cases.map((c) => homesOf(c) ?? 0));
    const unsized = buildings.filter((b) => homesOf(b) === null);
    return buildings.map((b) => {
      const own = homesOf(b);
      let homes: Sourced<number> | null = null;
      if (own !== null) homes = { value: own, from: 'recorded' };
      else if (planned > 0) {
        const rest = b === unsized[0] ? planned % unsized.length : 0;
        homes = { value: Math.floor(planned / unsized.length) + rest, from: 'recorded' };
        counts.fromPlanning += 1;
      } else {
        const later = homesOf(whole.get(b.id)!);
        if (later === null) counts.noSize += 1;
        else {
          homes = { value: later, from: 'carried-back' };
          counts.carriedBack += 1;
          counts.carriedBackHomes += later;
        }
      }
      const ofRecord = whole.get(b.id)!.floor;
      const floor = floorKnownBy(ofRecord, day, dated.spreads);
      const isHeldBack = hasSize(Object.values(ofRecord?.byUse ?? {}));
      counts.floor[floor ? 'recorded' : isHeldBack ? 'heldBack' : 'none'] += 1;
      return { building: b.id, homes, floor };
    });
  };

  const underWay = cut(record, day).projects.flatMap((project): UnderWay[] => {
    const things = project.things
      .filter(filedBy)
      .map((t) => asKnown(t, day, lotsThen))
      .sort((a, b) => cmp(a.id, b.id));
    const live = (t: Thing) => !finishedOf(t) && !failureOf(t);
    const buildings = things.filter((t) => t.kind === 'building' && live(t));
    const cases = things.filter((t) => t.kind === 'planning-case');
    const onlyACase = !things.some((t) => t.kind === 'building') && cases.some(live);
    if (buildings.length === 0 && !onlyACase) return [];

    const quiet = things.every((t) => t.events.every((e) => lastDayOf(e.when) < quietBefore));
    const sizes = sizesOf(buildings, cases);
    counts.buildingsUnderWay += buildings.length;
    counts.notIssued += buildings.filter((b) => !eventOf(b, 'issued')).length;
    if (quiet) counts.quiet += 1;
    // A project is not named after a thing that starts later.
    const id = things.some((t) => t.id === project.id) ? project.id : things[0].id;
    const known: Project = { id, things };
    const plan = onlyACase ? planKnownBy(cases, day, dated) : null;
    if (plan) counts.floor.plans += 1;
    return [{ project: known, quiet, sizes, plan }];
  });
  underWay.sort((a, b) => cmp(a.project.id, b.project.id));
  return { underWay, counts };
}
