import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { OfficeOpening } from '../law/office-limit';
import { lastDayOf } from '../lib/days';
import { refuseDuringRun } from '../lib/during-run';
import type { IsoDay, Project } from '../lib/form';
import { cmp } from '../lib/order';
import {
  approvedWhen,
  countedLater,
  FIRST_PERIOD,
  OFFICE_LIST_PATH,
  partBySize,
  projectsOfThings,
  readOfficeList,
  statusesOf,
  type ListRow,
  type ListStatus,
  type OfficeList
} from '../record/office';

/**
 * The balance of the office limit as it stood on 1 January 2005. The City's list, last printed in
 * 2026, leaves the approvals taken back since out of its yearly balances, and counts one of 2002 in
 * a row of 2008. That day they held their space, so it comes off here, and an engine is not told
 * which they are.
 */

export const HELD_PATH = 'replay/hand/office-approvals-2005.json';
export const LOST_PATH = 'reference/hand/offices-lost.json';

const DAY: IsoDay = '2005-01-01';
const YEAR = 2005;

/**
 * One of the 31 approvals before 2005 that the City no longer counts. Two agents read them, each
 * without the other's marks; where they differ and no document settles it, the row is `not-said`.
 */
export interface HeldApproval {
  /** As the City's list has it. */
  case: string;
  /** The case it means, where that number is a slip and is another project's. */
  caseMeant?: string;
  address: string;
  part: 'small' | 'large';
  squareFeet: number;
  /** Whether it held its space on 1 January 2005. */
  heldOnTheDay: 'yes' | 'no' | 'not-said';
  /** The words of the City's list, or of the case, that say so. */
  why: string;
}

const heldSchema: z.ZodType<HeldApproval[]> = z.array(
  z.strictObject({
    case: z.string().min(1),
    caseMeant: z.string().min(1).optional(),
    address: z.string().min(1),
    part: z.enum(['small', 'large']),
    squareFeet: z.number().int().positive(),
    heldOnTheDay: z.enum(['yes', 'no', 'not-said']),
    why: z.string().min(1)
  })
);

const lostSchema = z.object({
  rows: z.array(
    z.object({ day: z.string().optional(), year: z.number().optional(), squareFeet: z.number() })
  )
});

const readJsonFile = (repoRoot: string, path: string): unknown => {
  refuseDuringRun(path);
  return JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));
};

/** The statuses that count no more, of approvals before the day. */
const noLongerCounted = (list: OfficeList) =>
  list.statuses.filter((s) => s.status === 'does-not-count' && s.period < FIRST_PERIOD);

/** The file's rows, held to the City's list: each of its cases once, with its size and address. */
export function heldApprovals(
  repoRoot: string,
  list: OfficeList = readOfficeList(repoRoot)
): HeldApproval[] {
  const held = heldSchema.parse(readJsonFile(repoRoot, HELD_PATH));
  const statuses = new Map(noLongerCounted(list).map((s) => [s.caseId, s]));
  const seen = new Set<string>();
  for (const h of held) {
    if (seen.has(h.case)) throw new Error(`${HELD_PATH}: ${h.case} is there twice`);
    seen.add(h.case);
    const status = statuses.get(h.case);
    if (status?.squareFeet !== h.squareFeet || status.address !== h.address) {
      throw new Error(`${HELD_PATH}: ${h.case} is not as the list has it`);
    }
    if (h.part !== partBySize(h.squareFeet)) {
      throw new Error(
        `${HELD_PATH}: ${h.case} is in the ${h.part} part, with ${h.squareFeet} square feet`
      );
    }
  }
  for (const id of statuses.keys()) {
    if (id === null || !seen.has(id)) throw new Error(`${HELD_PATH}: ${id} has no row`);
  }
  return held;
}

/** The balance the City prints for the period of October 2004, before any approval in it. */
function printed(list: OfficeList, part: 'small' | 'large'): number {
  const year = list.years.find((y) => y.cap === part && y.period === FIRST_PERIOD);
  if (!year) throw new Error(`${OFFICE_LIST_PATH}: no ${part} balance for ${FIRST_PERIOD}`);
  return year.adjusted;
}

/**
 * How much of an approval of several buildings was finished before the day: the sizes its comment
 * gives beside their permits, '216,000 gsf office - 200006172952', of those the list has in an
 * earlier year. The list has a year for each permit, in their order.
 */
function finishedBefore({ caseId, completed, permits, comment }: ListStatus): number {
  const early = completed.flatMap((year, i) => (year < YEAR ? [permits[i]] : []));
  if (early.length === 0) return 0;
  const sizes = new Map(
    [...(comment ?? '').matchAll(/([\d,]+) gsf office - (\d{12})/g)].map(
      ([, size, permit]) => [permit, Number(size.replaceAll(',', ''))] as const
    )
  );
  if (completed.length !== permits.length || early.some((permit) => !sizes.has(permit))) {
    throw new Error(
      `${OFFICE_LIST_PATH}: ${caseId} was built in part by ${YEAR}, and nothing says how much`
    );
  }
  return early.reduce((sum, permit) => sum + sizes.get(permit)!, 0);
}

/** `underWay`: the projects under way on the day; one that holds an approval's case is named. */
export function officeOpening(repoRoot: string, underWay: Project[]): OfficeOpening {
  const list = readOfficeList(repoRoot);
  const projectOf = projectsOfThings(underWay);
  // An id says when an approval was given and to which case, the same for all: another form for
  // those taken back since would tell which they are. So would their place, hence the order by id.
  const approvalOf = (
    o: { period: string; caseId: string | null; address: string },
    netSqft: number,
    part: 'small' | 'large'
  ): OfficeOpening['approved'][number] => ({
    id: `office:${o.period}:${o.caseId ?? o.address}`,
    netSqft,
    part,
    project: projectOf.get(`case:${o.caseId}`)?.id ?? null
  });

  const statuses = new Map(noLongerCounted(list).map((s) => [s.caseId, s]));
  const held = heldApprovals(repoRoot, list)
    .filter((h) => h.heldOnTheDay !== 'no')
    .map((h) => {
      const status = statuses.get(h.case)!;
      return approvalOf({ ...status, caseId: h.caseMeant ?? h.case }, h.squareFeet, h.part);
    });
  const heldIn = (part: 'small' | 'large'): number =>
    held.filter((h) => h.part === part).reduce((sum, h) => sum + h.netSqft, 0);

  const beforeTheDay = (r: ListRow): boolean => lastDayOf(approvedWhen(r).when) < DAY;
  const notComplete = (r: ListRow): ListStatus[] =>
    statusesOf(list, r).filter(
      (s) => s.status !== 'complete' || s.completed.some((year) => year >= YEAR)
    );
  const partOf = (r: ListRow): 'small' | 'large' => (r.cap === 'small' ? 'small' : 'large');
  // Approved by the day, and counted by the City only in a later row: not yet out of the balance.
  const notYetCounted = countedLater(list).filter(
    ({ row, later }) => beforeTheDay(row) && later.period >= FIRST_PERIOD
  );
  const notYetCountedIn = (part: 'small' | 'large'): number =>
    notYetCounted
      .filter(({ row }) => partOf(row) === part)
      .reduce((sum, { netSqft }) => sum + netSqft, 0);
  // The others are out of it already, with those of their buildings that were finished by the day.
  const notBuilt = [
    ...list.rows
      .filter((r) => r.entry === 'approved' && beforeTheDay(r))
      .map((row) => ({ row, netSqft: row.squareFeet })),
    ...notYetCounted
  ].flatMap(({ row, netSqft }) => {
    const open = notComplete(row);
    const finished = open.reduce((sum, s) => sum + finishedBefore(s), 0);
    return open.length > 0 ? [approvalOf(row, netSqft - finished, partOf(row))] : [];
  });

  const { rows: lost } = lostSchema.parse(readJsonFile(repoRoot, LOST_PATH));
  return {
    day: DAY,
    smallSqft: printed(list, 'small') - heldIn('small') - notYetCountedIn('small'),
    largeSqft: printed(list, 'large') - heldIn('large') - notYetCountedIn('large'),
    lostSqft: lost
      .filter((r) => lastDayOf(r.day ?? String(r.year)) < DAY)
      .reduce((sum, r) => sum + r.squareFeet, 0),
    approved: [...held, ...notBuilt].sort((a, b) => cmp(a.id, b.id))
  };
}
