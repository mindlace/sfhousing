// The card's funding (S1): a row's money on the card's day, from what the world keeps dated (its
// start, `ready`, `committedOn`, `awarded` and construction days and `World.steps`). The world
// may be years past the card's day, so the latest-state columns (`fin`, `lost`, `programmes`)
// are never read here; `fin` only tells a market row. Pure TS, worker-safe.
import type { ProjectCard } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import { STAGE_ORDER } from '$lib/timelapse/types';
import { firstDay } from '../read';
import type { Statics } from '../statics';
import {
  BACKING_CITY,
  FIN_NONE,
  NO_DAY,
  STEP_AWARD,
  STEP_COMMITTED,
  STEP_ROUND,
  type World
} from '../types';

const STAGES = STAGE_ORDER.length;
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');

type Funding = NonNullable<ProjectCard['funding']>;
type Step = Funding['steps'][number];

/** Row `row`'s funding on `day`: null on a market row (fin FIN_NONE). Asked only on or after the row's start. */
export function cardFundingOf(
  world: World,
  _statics: Statics,
  row: number,
  day: Day
): ProjectCard['funding'] {
  const p = world.projects;
  if (p.fin[row] === FIN_NONE) return null;
  const s = world.steps;
  const on = (d: Day) => d !== NO_DAY && d <= day;
  const awarded = p.awarded[row];
  // Site and ready first, then the log's steps in log order; sorted by day below, stably.
  const steps: Step[] = [{ day: firstDay(world, row), what: 'site' }];
  if (on(p.ready[row])) steps.push({ day: p.ready[row], what: 'ready' });
  const head = steps.length;
  let last = -1;
  let awardLogged = false;
  for (let i = 0; i < s.n; i++) {
    if (s.row[i] !== row) continue;
    const what = s.what[i];
    if (what === STEP_AWARD) awardLogged = true;
    const d = s.day[i];
    if (d > day) continue;
    // The row's last entry written among those on or before the day: the log may be out of day
    // order within a month (State rounds are held before bond rounds, each on its own day).
    last = i;
    if (what === STEP_ROUND)
      steps.push({ day: d, what: 'round', pool: s.pool[i], won: s.won[i] === 1 });
    else if (what === STEP_COMMITTED) steps.push({ day: d, what: 'committed' });
    else if (what === STEP_AWARD) steps.push({ day: d, what: 'award' });
  }
  // A recorded award before the dataset date has no entry: its step is on its awarded day.
  if (!awardLogged && on(awarded)) steps.splice(head, 0, { day: awarded, what: 'award' });
  // Array.prototype.sort is stable: site and ready stay before the entries of their day.
  steps.sort((a, b) => a.day - b.day);
  const programmes = last < 0 || s.programmes[last] === '' ? [] : s.programmes[last].split(',');
  const lost = last < 0 ? 0 : s.lost[last];
  let standing: Funding['standing'];
  if (on(awarded)) standing = 'awarded';
  else if (on(p.entered[row * STAGES + CONSTRUCTION])) standing = 'building';
  else if (lost > 0) standing = 'applied';
  else if (on(p.committedOn[row])) standing = 'committed';
  else if (on(p.ready[row])) standing = 'ready';
  else standing = 'site';
  return {
    programmes,
    backing: p.backing[row] === BACKING_CITY ? 'city' : 'own',
    standing,
    lost,
    steps
  };
}
