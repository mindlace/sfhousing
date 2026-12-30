import type { DerivedItem } from '../lib/claim';
import { NOT_ASKED } from '../group/assemble';
import { thingKey } from '../group/things';
import { parseAreaFigure } from '../lib/uses';
import { SPACE_VALUE, STORIES_ADDED } from './space-values';
import type { ThingSummary } from './summary';

/**
 * The jobs of a project: permits judged to be the same work are one, and one of them stands for it,
 * so that no floor area is counted twice.
 */
export interface SpaceJob {
  /** The ids of its permits, sorted, the ended ones left out. */
  permits: string[];
  /** The permit to count it by. */
  counted: string;
  /** The furthest that any of its permits came: `delivered`, else `open`. */
  state: string;
  /** Those of its permits never asked of beside the counted one, that a third is linked to both. */
  bridged?: string[];
  /**
   * Permits of other projects, not ended, that are the same work as one of its own. Each of those
   * projects has its own part of the job: `wholeJobs` (whole-jobs.ts) gives it once.
   */
  elsewhere?: string[];
}

/** What the grouping's links say of pairs of permits. */
export interface WorkLinks {
  /** Permit -> the permits a link in effect says are the same work or resume it; thing keys. */
  same: Map<string, Set<string>>;
  /** `<key> <key>`, the smaller first, of each pair that a judgment or a finding speaks of. */
  asked: Set<string>;
}
export const noWork = (): WorkLinks => ({ same: new Map(), asked: new Set() });

export function addWork(to: WorkLinks, { about, link, values }: DerivedItem): void {
  if (about.type !== 'permit' || link?.type !== 'permit') return;
  const [a, b] = [thingKey(about), thingKey(link)];
  if (values.reason !== NOT_ASKED) to.asked.add(pairOf(a, b));
  const { relation, verdict, overruledBy } = values;
  if (overruledBy !== undefined || verdict !== 'joined') return;
  if (relation !== 'same' && relation !== 'resumed') return;
  for (const [key, other] of [
    [a, b],
    [b, a]
  ])
    to.same.set(key, (to.same.get(key) ?? new Set()).add(other));
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pairOf = (a: string, b: string): string => (a < b ? `${a} ${b}` : `${b} ${a}`);
const KINDS = ['alteration', 'space-alteration'];
/** Homes made from a garage are a change of use too, on a line of its own. */
const CHANGES = Object.values(SPACE_VALUE);
const isChange = ({ thing: { values } }: ThingSummary): boolean =>
  KINDS.includes(values.kind) && CHANGES.some((name) => values[name] === 'yes');
const isEnded = (s: ThingSummary): boolean => s.thing.values.state === 'ended';
const idOf = (s: ThingSummary): string => s.thing.about.id;

/**
 * The square feet a permit says it changes: the most of what it adds, removes or converts, each
 * over every use, and of the gap between the whole sizes before and after where it states both.
 * Converted floor is summed by its use after the work and by its use before apart, for one floor
 * may be told both ways. Parking is not floor area. 0 where it states none. A list's size and the
 * words' may be of the same area, so of a side the larger of the two sums counts; a figure both
 * speak to is in each.
 */
export function areaChanged(s: ThingSummary): number {
  const sums = new Map<string, number>();
  const add = (name: string, value: number): void =>
    void sums.set(name, (sums.get(name) ?? 0) + value);
  for (const f of s.figures) {
    const area = parseAreaFigure(f.values.figure);
    if (!area || area.use === 'parking') continue;
    const { value } = f.figures;
    if (area.side === 'before' || area.side === 'after') {
      add(area.side, value);
      continue;
    }
    const claimed = JSON.parse(f.values.claimed ?? '[]') as { answer?: string }[];
    const inWords = claimed.some((c) => c.answer !== undefined);
    if (inWords) add(`${area.side} words`, value);
    if (!inWords || claimed.some((c) => c.answer === undefined)) add(`${area.side} list`, value);
  }
  const [before, after] = [sums.get('before'), sums.get('after')];
  sums.delete('before');
  sums.delete('after');
  const gap = before === undefined || after === undefined ? 0 : Math.abs(after - before);
  return Math.max(gap, ...sums.values());
}

interface Size {
  s: ThingSummary;
  area: number;
  stories: number;
  completed: string;
}
function sizeOf(s: ThingSummary): Size {
  const when = s.events.find((e) => e.values.event === 'permit-completed')?.when;
  return {
    s,
    area: areaChanged(s),
    stories: Number(s.thing.values[STORIES_ADDED] ?? 0),
    completed: !when ? '' : 'day' in when ? when.day : String(when.year)
  };
}

const byStories = (a: Size, b: Size): number =>
  b.stories - a.stories || cmp(b.completed, a.completed) || cmp(idOf(a.s), idOf(b.s));

/**
 * The permit to count by: the largest stated change of area, but one that states none and adds more
 * stories than it goes before it. With no area stated the most stories, then the last completed,
 * then the smallest id.
 */
export function countedAmong(permits: ThingSummary[]): ThingSummary {
  const sizes = permits.map(sizeOf);
  const largest = sizes
    .filter((x) => x.area > 0)
    .sort((a, b) => b.area - a.area || byStories(a, b))[0] as Size | undefined;
  const taller = sizes
    .filter((x) => x.area === 0 && (!largest || x.stories > largest.stories))
    .sort(byStories)[0] as Size | undefined;
  return (taller ?? largest!).s;
}

/**
 * The jobs among a project's members, by first permit, of its alterations of either kind judged to
 * add or remove floor area or to change a use. Of those that links tie together, one is counted
 * (`countedAmong`), and it takes the ones linked to it itself; then the same again of those left. Two
 * permits that no question was asked of are bridged by a third linked to both. An ended permit is
 * in no job, but can be that third.
 */
export function spaceJobs(
  members: ThingSummary[],
  work: WorkLinks,
  things: ReadonlyMap<string, ThingSummary>
): SpaceJob[] {
  const changes = new Map(members.filter(isChange).map((s) => [thingKey(s.thing.about), s]));
  const own = new Set(members.map((s) => thingKey(s.thing.about)));
  const linked = (a: string, b: string): boolean => work.same.get(a)?.has(b) ?? false;
  const left = new Set([...changes].filter(([, s]) => !isEnded(s)).map(([key]) => key));
  const stays = (key: string): boolean =>
    left.has(key) || (changes.has(key) && isEnded(changes.get(key)!));

  const jobs: SpaceJob[] = [];
  for (const [first] of changes)
    while (left.has(first)) {
      const tied = new Set([first]);
      for (const key of tied)
        for (const other of work.same.get(key) ?? []) if (stays(other)) tied.add(other);
      const standing = [...tied].filter((key) => left.has(key));
      const counted = countedAmong(standing.map((key) => changes.get(key)!));
      const main = thingKey(counted.thing.about);
      const permits = [main];
      const bridged: string[] = [];
      for (const key of standing) {
        if (key === main) continue;
        if (linked(main, key)) permits.push(key);
        else if (
          !work.asked.has(pairOf(main, key)) &&
          [...tied].some((by) => linked(main, by) && linked(by, key))
        )
          bridged.push(key);
      }
      permits.push(...bridged);
      for (const key of permits) left.delete(key);
      const elsewhere = new Set(
        permits
          .flatMap((key) => [...(work.same.get(key) ?? [])])
          .filter((key) => {
            const s = things.get(key);
            return s !== undefined && !own.has(key) && isChange(s) && !isEnded(s);
          })
      );
      const ids = (keys: Iterable<string>): string[] =>
        [...keys].map((key) => idOf(things.get(key)!)).sort(cmp);
      jobs.push({
        permits: ids(permits),
        counted: idOf(counted),
        state: permits.some((key) => changes.get(key)!.thing.values.state === 'delivered')
          ? 'delivered'
          : 'open',
        ...(bridged.length > 0 ? { bridged: ids(bridged) } : {}),
        ...(elsewhere.size > 0 ? { elsewhere: ids(elsewhere) } : {})
      });
    }
  return jobs.sort((a, b) => cmp(a.permits[0], b.permits[0]));
}
