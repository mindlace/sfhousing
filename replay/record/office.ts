import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { refuseDuringRun } from '../lib/during-run';
import { isWholeDay, yearOf } from '../lib/days';
import { eventOf, finishedOf, type OfficeApproval, type Project, type When } from '../lib/form';
import { cmp } from '../lib/order';

/**
 * The City's list of the yearly office limit as the replay reads it: each approval, and what became
 * of it. `rows` are the approvals period by period, `statuses` what the City says of each since.
 */

export const OFFICE_LIST_PATH = 'reference/hand/office-allocations.json';

/** What is read of the file; reference/readers/office-lists.ts holds the whole of it to its form. */
const listSchema = z.object({
  rows: z.array(
    z.object({
      id: z.string(),
      cap: z.enum(['small', 'large', 'central-soma-reserve', 'housing-balance-reserve']),
      period: z.string(), // '2004-2005', from 17 October to 16 October
      address: z.string(),
      caseId: z.string().nullable(),
      squareFeet: z.number(), // below zero for space given back
      entry: z.enum(['approved', 'revoked', 'moved-to-large', 'deduction', 'counted-elsewhere']),
      comment: z.string().nullable(),
      day: z.object({ day: z.string() }).nullable()
    })
  ),
  years: z.array(
    z.object({ cap: z.enum(['small', 'large']), period: z.string(), adjusted: z.number() })
  ),
  statuses: z.array(
    z.object({
      page: z.number(),
      period: z.string(),
      address: z.string(),
      caseId: z.string().nullable(),
      squareFeet: z.number().nullable(),
      status: z.enum(['complete', 'approved', 'under-construction', 'does-not-count']),
      completed: z.array(z.number()),
      comment: z.string().nullable()
    })
  )
});
export type OfficeList = z.infer<typeof listSchema>;
export type ListRow = OfficeList['rows'][number];
export type ListStatus = OfficeList['statuses'][number];

export function readOfficeList(repoRoot: string): OfficeList {
  refuseDuringRun(OFFICE_LIST_PATH);
  return listSchema.parse(JSON.parse(readFileSync(join(repoRoot, OFFICE_LIST_PATH), 'utf8')));
}

/** The first period whose approvals the replay may hold. */
export const FIRST_PERIOD = '2004-2005';

/** The day an entry has, else the second year of its period with the first in `also`. */
export function approvedWhen(entry: { period: string; day?: ListRow['day'] }): {
  when: When;
  also: When[];
} {
  if (entry.day) return { when: entry.day.day, also: [] };
  const [first, second] = entry.period.split('-');
  return { when: second, also: [first] };
}

/**
 * The approvals that a later row adds up. The City prints each at 0 in its own period, with its
 * size in the comment, and their sum as one row of the period in which it put them together: no
 * approval of its own. The later row's address is what their comments begin with.
 */
export function countedLater(
  list: OfficeList
): { row: ListRow; netSqft: number; later: ListRow }[] {
  const named = list.rows.flatMap((row) => {
    const size = /\(([\d,]+)\)$/.exec(row.comment ?? '')?.[1];
    if (row.entry !== 'counted-elsewhere' || !size) return [];
    return [{ row, netSqft: Number(size.replaceAll(',', '')) }];
  });
  return list.rows
    .filter((later) => later.entry === 'approved')
    .flatMap((later) => {
      const parts = named.filter(
        ({ row }) => row.period < later.period && row.comment!.startsWith(`${later.address} `)
      );
      const sum = parts.reduce((total, part) => total + part.netSqft, 0);
      return sum === later.squareFeet ? parts.map((part) => ({ ...part, later })) : [];
    });
}

/** The project of each thing, by the thing's id. */
export function projectsOfThings(projects: Project[]): Map<string, Project> {
  return new Map(projects.flatMap((p) => p.things.map((thing) => [thing.id, p] as const)));
}

/**
 * What the City says since of an approval: of the statuses of its case, those of its size, and of
 * these those of its period, where there are any. Several without a case are told by size alone.
 */
export function statusesOf(list: OfficeList, row: ListRow): ListStatus[] {
  const ofCase = list.statuses.filter((s) => s.caseId === row.caseId);
  const ofSize = ofCase.filter((s) => s.squareFeet === row.squareFeet);
  if (ofSize.length === 0 && row.caseId === null) return [];
  const near = ofSize.length > 0 ? ofSize : ofCase;
  const ofPeriod = near.filter((s) => s.period === row.period);
  return ofPeriod.length > 0 ? ofPeriod : near;
}

/**
 * The first year a status says it was complete, or the first day in that year a building or an
 * alteration of the project was finished. A status complete with no year says nothing of when.
 */
function builtWhen(statuses: ListStatus[], project: Project | undefined): When | null {
  const years = statuses.flatMap((s) => s.completed);
  if (years.length === 0) return null;
  const year = Math.min(...years);
  const [first] = (project?.things ?? [])
    .filter((thing) => thing.kind === 'building' || thing.kind === 'alteration')
    .flatMap((thing) => finishedOf(thing)?.when ?? [])
    .filter((when) => isWholeDay(when) && yearOf(when) === year)
    .sort(cmp);
  return first ?? String(year);
}

/** The last 'on 12/30/09' of a comment. */
function lastDayIn(comment: string): When | null {
  const found = [...comment.matchAll(/\bon (\d{1,2})\/(\d{1,2})\/(\d{2})\b/g)].at(-1);
  if (!found) return null;
  const [month, day, year] = found.slice(1).map((n) => n.padStart(2, '0'));
  return `20${year}-${month}-${day}`;
}

/**
 * The day an entry printed without one was approved: its case's, or that of the office case under
 * it, if it is inside the entry's period.
 */
function dayOfCase(row: ListRow, projectOf: Map<string, Project>): ListRow['day'] {
  const [first, second] = row.period.split('-');
  for (const id of [`case:${row.caseId}`, `case:${row.caseId}B`]) {
    const thing = projectOf.get(id)?.things.find((t) => t.id === id);
    const day = thing && eventOf(thing, 'entitled')?.when;
    if (day && isWholeDay(day) && day >= `${first}-10-17` && day <= `${second}-10-16`) {
      return { day };
    }
  }
  return null;
}

/**
 * Every approval from the period of October 2004 on, those later taken back among them.
 *
 * - One that went from the small part to the large with the same address is one, with the day of the
 *   first and the size of the second. Taken in by an approval of a larger place, it stands, and the
 *   larger one is what it added.
 * - Those that a later row adds up stand, each in its own period, and that row does not.
 * - One rescinded and given anew is the new one.
 */
export function officeApprovals(repoRoot: string, projects: Project[]): OfficeApproval[] {
  const list = readOfficeList(repoRoot);
  const projectOf = projectsOfThings(projects);
  const approved = list.rows.filter((r) => r.entry === 'approved');
  const revoked = list.rows.filter((r) => r.entry === 'revoked');

  // By the id of the large approval, the small one that went into it. The entry that moves it has
  // the case of the large one, and the address and size of the small.
  const movedFrom = new Map<string, ListRow>();
  for (const move of list.rows.filter((r) => r.entry === 'moved-to-large')) {
    const large = approved.find(
      (r) => r.cap === 'large' && r.caseId === move.caseId && r.period === move.period
    );
    const small = approved.find(
      (r) => r.cap === 'small' && r.address === move.address && r.squareFeet === -move.squareFeet
    );
    if (!large || !small) throw new Error(`${OFFICE_LIST_PATH}: ${move.id} moves no approval`);
    movedFrom.set(large.id, small);
  }
  const isAnew = (large: ListRow, small: ListRow): boolean => large.address === small.address;
  const addedUp = countedLater(list);
  const left = new Set(addedUp.map(({ later }) => later.id));
  for (const large of approved) {
    const small = movedFrom.get(large.id);
    if (small && isAnew(large, small)) left.add(small.id);
  }

  const made = (o: {
    id: string;
    cases: (string | null)[];
    given: ReturnType<typeof approvedWhen>;
    netSqft: number;
    part: 'small' | 'large';
    statuses: ListStatus[];
    givenBack: When | null;
  }): OfficeApproval => {
    const project = o.cases.flatMap((id) => projectOf.get(`case:${id}`) ?? [])[0];
    return {
      id: o.id,
      project: project?.id ?? null,
      when: { name: 'entitled', ...o.given },
      netSqft: o.netSqft,
      part: o.part,
      built: builtWhen(o.statuses, project),
      givenBack: o.givenBack,
      becameHomes:
        o.givenBack !== null && o.statuses.some((s) => /residential/i.test(s.comment ?? ''))
    };
  };

  const fromRows = approved
    .filter((row) => row.period >= FIRST_PERIOD && !left.has(row.id))
    .map((row) => {
      const moved = movedFrom.get(row.id);
      const small = moved && isAnew(row, moved) ? moved : undefined;
      const back = revoked.find(
        (r) => r.caseId !== null && r.caseId === row.caseId && r.period > row.period
      );
      return made({
        id: row.id,
        cases: [row.caseId, small?.caseId ?? null],
        given: approvedWhen(small ?? row),
        netSqft: row.squareFeet - (moved && !small ? moved.squareFeet : 0),
        part: row.cap === 'small' ? 'small' : 'large',
        statuses: [row, ...(small ? [small] : [])].flatMap((r) => statusesOf(list, r)),
        givenBack: back ? approvedWhen(back).when : null
      });
    });

  const fromParts = addedUp
    .filter(({ row }) => row.period >= FIRST_PERIOD)
    .map(({ row, netSqft }) =>
      made({
        id: row.id,
        cases: [row.caseId],
        given: approvedWhen({ period: row.period, day: dayOfCase(row, projectOf) }),
        netSqft,
        part: row.cap === 'small' ? 'small' : 'large',
        statuses: statusesOf(list, row),
        givenBack: null
      })
    );

  // One the City counts no more is out of the years' tables, unless the case was approved again.
  const cases = new Set(approved.map((r) => r.caseId));
  const fromStatuses = list.statuses
    .filter(
      (s) => s.status === 'does-not-count' && s.period >= FIRST_PERIOD && !cases.has(s.caseId)
    )
    .map((s) => {
      const givenBack = lastDayIn(s.comment ?? '');
      if (s.squareFeet === null || givenBack === null) {
        throw new Error(
          `${OFFICE_LIST_PATH}: ${s.caseId} has no size, or no day it was given back`
        );
      }
      return made({
        id: `does-not-count-${s.caseId}`,
        cases: [s.caseId],
        given: approvedWhen(s),
        netSqft: s.squareFeet,
        part: s.squareFeet < 50_000 ? 'small' : 'large',
        statuses: [s],
        givenBack
      });
    });
  return [...fromRows, ...fromParts, ...fromStatuses].sort((a, b) => cmp(a.id, b.id));
}
