import { monthAt, yearOf } from '../lib/days';
import type { IsoDay, Month } from '../lib/form';
import { OFFICE_RULES, officeLawOf, type OfficeLaw } from './office-rules';

/**
 * The count one run keeps under the office limit. A period opens in the month of October, not on
 * its 17th.
 */

export interface OfficeLeft {
  smallSqft: number;
  largeSqft: number;
}

/**
 * The balance an engine starts from. `lostSqft`: office space converted or demolished since
 * 1 January 1986, in projects large enough to come back, and not yet back in the balance.
 */
export interface OfficeOpening extends OfficeLeft {
  day: IsoDay;
  lostSqft: number;
  /** Approved before the start and not built; their space is already out of the balance. */
  approved: {
    id: string;
    netSqft: number;
    part: 'small' | 'large';
    /** The id of its project under way; null when it is in none. */
    project: string | null;
  }[];
}

type Part = 'small' | 'large' | 'exempt';

export interface OfficeProject {
  id: string;
  /**
   * Square feet of new office space, less the office space the work converts or modifies away
   * and, under a law with `demolishedSpaceComesOff`, demolishes. Space already returned to the
   * large part (`lose`) is not taken off again (section 321.4(d)).
   */
  netSqft: number;
  place?: string;
}

/** The balance after a period opens, from what the one before left. */
export function openPeriod(
  left: OfficeLeft,
  o: { law: OfficeLaw; affordableHomes: number; lostSqft: number }
): OfficeLeft {
  const { law } = o;
  const rest = law.yearlySqft - law.smallReserveSqft - law.reductionSqft;
  // The shortfall in tenths of a percent, as the City prints it.
  const short = law.homesTest
    ? Math.max(0, Math.round((1 - o.affordableHomes / law.homesTest.goalHomes) * 1000))
    : 0;
  return {
    smallSqft: left.smallSqft + law.smallReserveSqft,
    largeSqft: left.largeSqft + Math.round((rest * (1000 - short)) / 1000) + o.lostSqft
  };
}

/** One run's own count. */
export interface OfficeLimit {
  /**
   * Once a month, in order, from the opening's month. An October opens a period.
   * `affordableHomes`: those this run gave a first construction document in a calendar year, so
   * homes permitted, not homes finished.
   */
  month(law: OfficeLaw, affordableHomes: (year: number) => number): void;
  left(): OfficeLeft;
  partOf(project: OfficeProject): Part;
  hasRoom(project: OfficeProject): boolean;
  /** Throws when there is no room, or the id is approved already. */
  approve(project: OfficeProject): void;
  /** Gives the space back; throws for an id not approved. */
  revoke(id: string): void;
  /**
   * One project's office space lost: called for a conversion at its first certificate of
   * occupancy, and for a demolition at its completed permit.
   *
   * All space passed here, of any year, waits for the period of October 2024, the first in which
   * space lost comes back. If it was also taken off its project's `netSqft`, it is then credited a
   * second time: a conversion of any year, and a demolition for a project approved from April 2024,
   * since none was taken off before. Nothing here sees it: the caller chooses one.
   */
  lose(sqft: number): void;
}

export function officeLimit(opening: OfficeOpening): OfficeLimit {
  if (opening.day < OFFICE_RULES[0].from) {
    throw new Error(`office limit: there is none on ${opening.day}`);
  }
  let left: OfficeLeft = { smallSqft: opening.smallSqft, largeSqft: opening.largeSqft };
  let next = opening.day.slice(0, 7);
  // The law of the last month stepped, or of the opening's before the first.
  let law = officeLawOf(next)!;
  const approved = new Map<string, { part: Part; sqft: number }>();
  for (const { id, part, netSqft } of opening.approved) {
    if (approved.has(id)) throw new Error(`office limit: ${id} is approved already`);
    approved.set(id, { part, sqft: netSqft });
  }
  // Lost space not yet back: the opening's, and each project's since.
  let openingLost = opening.lostSqft;
  let lost: number[] = [];

  const partOf = (project: OfficeProject): Part => {
    if (project.netSqft < law.smallFromSqft) return 'exempt';
    if (project.place !== undefined && law.exemptPlaces.includes(project.place)) return 'exempt';
    return project.netSqft < law.largeFromSqft ? 'small' : 'large';
  };
  const hasRoom = (project: OfficeProject): boolean => {
    const part = partOf(project);
    return part === 'exempt' || project.netSqft <= left[`${part}Sqft`];
  };
  const add = (part: Part, sqft: number): void => {
    if (part !== 'exempt') left = { ...left, [`${part}Sqft`]: left[`${part}Sqft`] + sqft };
  };

  const open = (at: Month, affordableHomes: (year: number) => number): void => {
    let homes = 0;
    const years = law.homesTest?.years ?? 0;
    for (let year = yearOf(at) - years; year < yearOf(at); year++) homes += affordableHomes(year);
    let back = 0;
    const from = law.lostSpaceFromSqft;
    if (from !== null) {
      back = lost.filter((sqft) => sqft >= from).reduce((sum, sqft) => sum + sqft, openingLost);
      openingLost = 0;
      lost = [];
    }
    left = openPeriod(left, { law, affordableHomes: homes, lostSqft: back });
  };

  return {
    month(monthLaw, affordableHomes) {
      const { at } = monthLaw;
      if (at !== next) throw new Error(`office limit: ${at} is out of order, ${next} is next`);
      next = monthAt(at, 1);
      law = monthLaw;
      // An opening balance on or after 17 October already holds that year's period.
      if (at.endsWith('-10') && opening.day < `${at}-17`) open(at, affordableHomes);
    },
    left: () => ({ ...left }),
    partOf,
    hasRoom,
    approve(project) {
      const { id, netSqft } = project;
      if (approved.has(id)) throw new Error(`office limit: ${id} is approved already`);
      if (!hasRoom(project)) throw new Error(`office limit: no room for ${id}`);
      const part = partOf(project);
      approved.set(id, { part, sqft: netSqft });
      add(part, -netSqft);
    },
    revoke(id) {
      const was = approved.get(id);
      if (!was) throw new Error(`office limit: ${id} is not approved`);
      approved.delete(id);
      add(was.part, was.sqft);
    },
    lose(sqft) {
      lost.push(sqft);
    }
  };
}
