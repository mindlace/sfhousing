/** How a hotel's rooms are let, by the night or as homes: its form lists both, and says neither. */
import type { Subject } from '../lib/claim';
import { USES, type Use } from '../lib/uses';
import { pairState, recordView } from '../group/state';
import type { Index } from '../group/things';
import type { ThingClaims } from '../history/gather';
import { atOrAbove } from '../history/new-structure';
import { formOf } from '../history/space';
import type { ThingSummary } from '../history/summary';
import { altersFloor } from './case-of-work';
import { readHistory, readRecords } from './inputs';
import {
  answerOf,
  readSizesAnswers,
  sizesJob,
  type SizesJob,
  type SizesQuestion
} from './question';
import { swept } from './known';
import type { SizesTable } from './rules';

export type Rooms = 'night' | 'homes' | 'both' | 'none' | 'not-said';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const HOTEL_FORM = /hotel|motel/i;

/** Whether the history's uses of the work, or a use its form states, name a hotel or a motel. */
function namesHotel({ thing: { values } }: ThingSummary, claims: ThingClaims): boolean {
  const listed = `${values.usesBefore ?? ''},${values.usesAfter ?? ''}`.split(',');
  return (
    listed.includes('hotel') ||
    formOf(claims).some(({ use }) => use.some((u) => u !== null && HOTEL_FORM.test(u)))
  );
}

/** Each permit held whose form or whose uses name a hotel, a motel or a residential hotel. */
export function roomsWanted(dataDir: string): string[] {
  const { things } = readRecords(dataDir);
  return [...readHistory(dataDir).things]
    .filter(
      ([key, s]) => s.thing.values.kind !== 'planning-case' && namesHotel(s, things.get(key)!)
    )
    .map(([key]) => key)
    .sort(cmp);
}

export interface RoomsJob extends SizesJob {
  /** Whether the history lets the work in as a change. */
  letIn: boolean;
  unresolved: boolean;
}

/** The request's two questions and when each asks about; `rooms_1` is the rooms before the work. */
export const WHEN = {
  rooms_1: "Before this permit's work",
  rooms_2: "When this permit's work is done"
} as const;

function jobOf(
  key: string,
  summary: ThingSummary,
  claims: ThingClaims,
  index: Index,
  table: SizesTable
): RoomsJob {
  const thing = index.things.get(key)!;
  const { rooms } = table.questions;
  const about: Subject = claims.subject;
  const useRows = claims.claims.filter((c) => c.field === 'proposed_use').map((c) => c.id);
  const job = sizesJob({
    thing: key,
    about,
    from: [...new Set([thing.firstClaim, ...useRows])],
    state: {
      permit: recordView(thing),
      form: formOf(claims),
      // The records tied to it, as the grouping shows them; it reads no other argument for them.
      with: pairState(index, { pairs: [] } as never, key, key).earlier.with
    },
    questions: Object.fromEntries(
      Object.entries(WHEN).map(([asked, when]) => [
        asked,
        { ...rooms, instructions: rooms.instructions.replace('{when}', () => when) }
      ])
    ),
    table
  });
  return {
    ...job,
    letIn: altersFloor(summary),
    unresolved: summary.thing.values.kind === 'unresolved'
  };
}

function wantedOf(dataDir: string, table: SizesTable): RoomsJob[] {
  const { things, index } = readRecords(dataDir);
  const history = readHistory(dataDir).things;
  return roomsWanted(dataDir).map((key) =>
    jobOf(key, history.get(key)!, things.get(key)!, index, table)
  );
}

/**
 * By thing, of each permit asked that has a current answer: how its rooms are let before the work
 * and after it. `not-said` where the answer says so, is under the bar, or there is no bar. A permit
 * with no current answer is left out: `unanswered` (question.ts) counts those.
 */
export function roomsOf(
  dataDir: string,
  table: SizesTable
): Map<string, { before: Rooms; after: Rooms }> {
  const out = new Map<string, { before: Rooms; after: Rooms }>();
  const answers = readSizesAnswers(dataDir, 'rooms');
  // With no answer there is nothing to look up, and the evidence is slow to read.
  if (answers.size === 0) return out;
  const { bar } = table.bars;
  for (const job of wantedOf(dataDir, table)) {
    const item = answers.get(job.hash);
    if (!item) continue;
    const said = (asked: keyof typeof WHEN): Rooms => {
      const { chance, option } = answerOf(item, asked);
      const taken = bar !== null && atOrAbove(chance, bar) && option !== 'not_said';
      return taken ? (option as Rooms) : 'not-said';
    };
    out.set(job.thing, { before: said('rooms_1'), after: said('rooms_2') });
  }
  return out;
}

/** The uses with `hotel` and `housing` as the rooms say; the others as they were. */
export function usesByRooms(uses: Use[], rooms: Rooms): Use[] {
  if (rooms === 'not-said') return uses;
  const lets: Partial<Record<Use, boolean>> = {
    hotel: rooms === 'night' || rooms === 'both',
    housing: rooms === 'homes' || rooms === 'both'
  };
  return USES.filter((u) => lets[u] ?? uses.includes(u));
}

const idsOf =
  (letIn: boolean) =>
  (wanted: RoomsJob[]): string[] =>
    wanted.filter((w) => w.letIn === letIn).map((w) => w.thing);

export const ROOMS: SizesQuestion<RoomsJob> = {
  name: 'rooms',
  table: 'rooms',
  wanted: wantedOf,
  counts: (wanted) =>
    `let in as a change ${wanted.filter((w) => w.letIn).length}` +
    ` unresolved ${wanted.filter((w) => w.unresolved).length}`,
  draws: [
    { name: 'let in as a change', take: 50, ids: idsOf(true) },
    { name: 'not let in as a change', take: 50, ids: idsOf(false) }
  ],
  // An answer of `not_said` is `not-said` at any bar, so it moves none. A reader's `not_said`
  // against another answer does.
  bars: [
    {
      name: 'bar',
      question: 'rooms',
      leaves: (option) => option === 'not_said',
      choose: swept('least-wrong')
    }
  ]
};
