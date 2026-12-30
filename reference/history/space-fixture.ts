import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Claim, DerivedItem } from '../lib/claim';
import { closure } from '../lib/imports';
import { USES, type FloorUse, type Use } from '../lib/uses';
import type { JevAnswer } from '../group/jev';
import { claim, linkClaim, lot, permit } from '../group/fixture';
import { repoRoot } from '../test/fixture';
import {
  areaWordsItems,
  areaWordsWanted,
  writeAreaWords,
  type AreaMeaning,
  type AreaWordsReply
} from './area-words';
import { historyRepo } from './history-repo';
import { HISTORY_PROJECTS_ENTRIES, HISTORY_THINGS_ENTRIES } from './key';
import { loadAllThings } from './load';
import { HISTORY_RULE_PATHS, readHistoryRules } from './rules';
import { historyCommand } from './run';
import { heldBefore, spaceItem, spaceWanted, writeSpace, type SpaceQuestion } from './space';

/** For tests of floor area and use in the history: a made repository with answers and bars. */

export const USE_SOURCE = 'datasf-permits-use';
const TODAY = '2026-12-28';

/** The chances a permit's made answer gives; those not named are 0.02. */
export type MadeSpace = Partial<Record<SpaceQuestion, number>> & {
  before?: Partial<Record<Use, number>>;
  after?: Partial<Record<Use, number>>;
};
/** What a made answer says of one number, by its text; it counts, at 0.9, unless it says less. */
export interface MadeNumber {
  side: AreaMeaning;
  use: FloorUse | 'parking';
  counts?: number;
  useChance?: number;
}

export const SPACE_BARS = {
  bars: {
    adds_floor_area: 0.5,
    removes_floor_area: 0.5,
    changes_use: 0.5,
    homes_from_garage: 0.5
  },
  unsureFrom: {
    adds_floor_area: 0.2,
    removes_floor_area: 0.2,
    changes_use: 0.2,
    homes_from_garage: 0.2
  },
  useBar: 0.5
};
const WORDS_BARS = { keptBar: 0.5, useBar: 0.5 };
/** The same bars, each null. */
const unset = (bars: object): object =>
  Object.fromEntries(
    Object.entries(bars).map(([k, v]) => [k, v !== null && typeof v === 'object' ? unset(v) : null])
  );

function editJson(path: string, change: object): void {
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...change }));
}

/**
 * A repository in `root` of `claims`, the committed rules with bars at 0.5 (`bars` null: all
 * null), and the answers made for the permits and the numbers named. A thing or a
 * number not named is not answered. Returns the data folder.
 */
export function spaceRepo(
  root: string,
  claims: Claim[],
  o: {
    space?: Record<string, MadeSpace>;
    /** By thing key, then the number as written. */
    words?: Record<string, Record<string, MadeNumber>>;
    bars?: object | null;
  } = {}
): string {
  const lots = Object.fromEntries(
    claims.flatMap((c) => (c.link?.type === 'lot' ? [[c.link.id, c.link.id]] : []))
  );
  const dataDir = historyRepo(root, claims, lots);
  for (const path of Object.values(HISTORY_RULE_PATHS))
    copyFileSync(join(repoRoot, path), join(root, path));
  const none = o.bars === null;
  editJson(
    join(root, HISTORY_RULE_PATHS.space),
    none ? unset(SPACE_BARS) : { ...SPACE_BARS, ...o.bars }
  );
  editJson(join(root, HISTORY_RULE_PATHS.areaWords), none ? unset(WORDS_BARS) : WORDS_BARS);
  const rules = readHistoryRules(root);
  const all = loadAllThings(dataDir);

  const space: DerivedItem[] = [];
  for (const w of spaceWanted(all, heldBefore(all.things), rules.space)) {
    const made = o.space?.[w.thing];
    if (!made) continue;
    const chanceOf = (name: string): number => {
      const [side, use] = name.split('_');
      if (side === 'before' || side === 'after') return made[side]?.[use as Use] ?? 0.02;
      return made[name as SpaceQuestion] ?? 0.02;
    };
    const answers = Object.fromEntries(
      Object.keys(w.request.questions).map((name): [string, JevAnswer] => [
        name,
        { type: 'noul', noul: chanceOf(name) }
      ])
    );
    space.push(spaceItem(w, answers, rules.space, TODAY, false));
  }
  if (space.length > 0) writeSpace(dataDir, space);

  const words: DerivedItem[] = [];
  for (const w of areaWordsWanted(all.index, all.things, rules.areaWords)) {
    const made = o.words?.[w.thing];
    if (!made) continue;
    const replies = w.numbers.map((n): AreaWordsReply => {
      const say = made[n.text];
      if (!say) throw new Error(`${w.thing}: no made answer for "${n.text}"`);
      return {
        counts: say.counts ?? 0.9,
        side: say.side,
        sideChance: 0.9,
        use: say.use,
        useChance: say.useChance ?? 0.9
      };
    });
    words.push(...areaWordsItems(w, replies, rules.areaWords, TODAY, false));
  }
  if (words.length > 0) writeAreaWords(dataDir, words);
  return dataDir;
}

/** The row of the City's extract of permits' uses, for a permit no other source holds. */
export function useRow(
  id: string,
  o: {
    description?: string;
    filed?: string;
    issued?: string;
    completed?: string;
    status?: string;
    statusDay?: string;
    lot?: string;
    permitType?: string;
  } = {}
): Claim[] {
  const values = { permitType: o.permitType ?? '3' };
  const row = (tag: string): string => `${USE_SOURCE}#${id}:${tag}`;
  const dated = (
    event: 'filed' | 'issued' | 'completed',
    field: string,
    day: string | undefined
  ): Claim[] =>
    day === undefined
      ? []
      : [claim(USE_SOURCE, permit(id), event, { id: row(event), field, day, values })];
  return [
    ...dated('filed', 'filed_date', o.filed),
    ...dated('issued', 'issued_date', o.issued),
    ...dated('completed', 'completed_date', o.completed),
    claim(USE_SOURCE, permit(id), 'status', {
      id: row('status'),
      field: 'status_date',
      ...(o.statusDay ? { day: o.statusDay } : {}),
      values: {
        ...values,
        status: o.status ?? 'issued',
        ...(o.description ? { description: o.description } : {})
      }
    }),
    claim(USE_SOURCE, permit(id), 'status', {
      id: row('use'),
      field: 'proposed_use',
      values: { existingUse: 'office', proposedUse: 'office' }
    }),
    ...(o.lot ? [linkClaim(USE_SOURCE, permit(id), lot(o.lot), 'block', { id: row('lot') })] : [])
  ];
}

/** The uses a made answer passes on one side: each at 0.9. */
export const holds = (...uses: Use[]): Partial<Record<Use, number>> =>
  Object.fromEntries(USES.filter((u) => uses.includes(u)).map((u) => [u, 0.9]));

/** Runs `history` in a made repository, which gets the code the history's keys cover; its exit code. */
export function writeHistory(root: string, dataDir: string): number {
  const covered = closure(repoRoot, [...HISTORY_THINGS_ENTRIES, ...HISTORY_PROJECTS_ENTRIES]);
  for (const file of covered) {
    if (existsSync(join(root, file))) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(repoRoot, file), join(root, file));
  }
  const err: string[] = [];
  const code = historyCommand({ repoRoot: root, dataDir, out: () => {}, err: (l) => err.push(l) });
  if (code !== 0) throw new Error(`history failed: ${err.join(' ')}`);
  return code;
}
