import type { IsoDay, Month } from '../lib/form';

/**
 * The City's yearly limit on new office space (Planning Code sections 320 to 325), as rules with
 * dates, each read at its page in the voter pamphlets locked as replay-office-law. Pages are those
 * of the PDF. `officeLimit` (office-limit.ts) counts a run's approvals under them.
 *
 * Not established:
 * - The days the measures of 1987 to 2024 took legal effect. Each `from` is the day the rule is
 *   applied here.
 * - The wording of Proposition C of June 1987 beyond the pamphlet's scan.
 *
 * The figure of the last reduction, 37,582, and that the reductions of 475,000 began with the first
 * period, are from Planning's office allocation list (sfplanning-office-allocations), which part 1
 * locks.
 *
 * Not counted by `officeLimit`, though the code takes it from the yearly figure: office space that
 * needs no approval but counts all the same (section 321(a)(2): on Port and redevelopment land,
 * governments' own buildings, and structures exempt under section 320(g)(4) or (6)).
 */

/**
 * The law as it stands in a month. Square feet are of new office space, less the office space the
 * work converts or modifies away, and from April 2024 also what it demolishes.
 */
export interface OfficeLaw {
  at: Month;
  yearlySqft: number; // for each period, 17 October to 16 October
  smallReserveSqft: number; // of it, for small projects
  smallFromSqft: number; // below it a project is exempt
  largeFromSqft: number;
  reductionSqft: number; // taken from the large part as a period opens
  /**
   * The large part falls by the share by which affordable homes of the calendar years before fall
   * short. A home counts once it has its first construction document, not once it is finished.
   */
  homesTest: { goalHomes: number; years: 1 | 5 } | null;
  /** From this size, office space converted or demolished comes back to the large part. */
  lostSpaceFromSqft: number | null;
  /** Office space demolished for a project is taken off its new office space, as converted is. */
  demolishedSpaceComesOff: boolean;
  exemptPlaces: string[];
}

export interface OfficeRule {
  id: string;
  from: IsoDay; // in force from this day
  measure: string;
  source: 'replay-office-law';
  file: string;
  page: string;
  what: string; // in plain words
  counted: boolean; // false: held as text, and officeLimit does not count it
  set: Partial<Omit<OfficeLaw, 'at'>>;
}

const source = 'replay-office-law';
const proposition = {
  m: 'Proposition M, 4 November 1986',
  june1987: 'Proposition C, 2 June 1987',
  o: 'Proposition O, 8 November 2016',
  e: 'Proposition E, 3 March 2020',
  march2024: 'Proposition C, 5 March 2024'
};

/** In the order they came into force. */
export const OFFICE_RULES: OfficeRule[] = [
  {
    id: 'yearly-limit',
    from: '1985-10-17',
    measure: proposition.m,
    source,
    file: 'november-2016.pdf',
    page: '276-280',
    what:
      '950,000 square feet of new office space a period, at least 75,000 of it kept for projects ' +
      'of 25,000 to 49,999; what is not approved carries over, and under 25,000 is exempt. 475,000 ' +
      'less each period until the permits given before the limit are made up. Approval of a ' +
      'project whose permit is finally revoked or expired returns its space (section 321(d)(1) ' +
      'says so of the period it was approved in; officeLimit returns it at any time). Voted in ' +
      '1986, and applied from the first period.',
    counted: true,
    set: {
      yearlySqft: 950_000,
      smallReserveSqft: 75_000,
      smallFromSqft: 25_000,
      largeFromSqft: 50_000,
      reductionSqft: 475_000,
      homesTest: null,
      lostSpaceFromSqft: null,
      demolishedSpaceComesOff: false,
      exemptPlaces: []
    }
  },
  {
    id: 'planned-development-exemption',
    from: '1987-07-01',
    measure: proposition.june1987,
    source,
    file: 'june-1987.pdf',
    page: '29, 34, 35',
    what:
      'A planned unit development of 500 or more added homes, first authorised before ' +
      '4 November 1986, needs no approval under the limit, and may not be amended to hold more ' +
      'office space: one project, Executive Park. Section 321(a)(2)(D), as the code is later ' +
      "printed, still counts its space against the yearly figure; the City's table never lists " +
      'it, and officeLimit does not count it.',
    counted: true,
    set: { exemptPlaces: ['executive-park'] }
  },
  {
    id: 'last-reduction',
    from: '1997-10-17',
    measure: proposition.m,
    source,
    file: 'november-2016.pdf',
    page: '278',
    what: 'The last of the reduction, 37,582 square feet (section 321.1(d)).',
    counted: true,
    set: { reductionSqft: 37_582 }
  },
  {
    id: 'no-reduction',
    from: '1998-10-17',
    measure: proposition.m,
    source,
    file: 'november-2016.pdf',
    page: '278',
    what: 'The permits given before the limit are made up: no reduction any more.',
    counted: true,
    set: { reductionSqft: 0 }
  },
  {
    id: 'hunters-point-exemption',
    from: '2016-12-01',
    measure: proposition.o,
    source,
    file: 'november-2016.pdf',
    page: '272, 275',
    what:
      'Hunters Point Shipyard phase 2 and Candlestick Point need no approval, and their office ' +
      'space does not count against the limit (section 324.1).',
    counted: true,
    set: { exemptPlaces: ['executive-park', 'hunters-point-candlestick'] }
  },
  {
    id: 'central-soma-and-reserves',
    from: '2020-04-01',
    measure: proposition.e,
    source,
    file: 'march-2020.pdf',
    page: '79-83',
    what:
      'In Central SoMa, no more than 6,000,000 square feet of large projects until 15,000 homes ' +
      'are begun in South of Market. Over the yearly limit, a reserve of 1,700,000 for named ' +
      'Central SoMa sites, and approvals for projects that bring their own affordable homes; ' +
      'both are taken back in tenths over the next ten periods.',
    counted: false,
    set: {}
  },
  {
    id: 'homes-test-five-years',
    from: '2020-10-17',
    measure: proposition.e,
    source,
    file: 'march-2020.pdf',
    page: '82',
    what:
      'In the period from October 2020, the large part falls by the share by which affordable ' +
      'homes given a first construction document in 2015 to 2019 fall short of 10,210.',
    counted: true,
    set: { homesTest: { goalHomes: 10_210, years: 5 } }
  },
  {
    id: 'homes-test-yearly',
    from: '2021-10-17',
    measure: proposition.e,
    source,
    file: 'march-2020.pdf',
    page: '82',
    what:
      'From October 2021, the same by the last whole calendar year against 2,042, an eighth of ' +
      "the region's allocation of 2015 to 2023.",
    counted: true,
    set: { homesTest: { goalHomes: 2_042, years: 1 } }
  },
  {
    id: 'demolished-space-comes-off',
    from: '2024-04-01',
    measure: proposition.march2024,
    source,
    file: 'march-2024.pdf',
    page: '110',
    what:
      'Office space demolished for a project is taken off its new office space, as space ' +
      'converted or modified already was (section 320(a), which adds "or demolition"). The ' +
      'measure gives no day for this; applied from the first of the month after the election.',
    counted: true,
    set: { demolishedSpaceComesOff: true }
  },
  {
    id: 'homes-goal-2023',
    from: '2024-10-17',
    measure: proposition.e,
    source,
    file: 'housing-need-2023.pdf',
    page: '28',
    what:
      'A higher allocation replaces the goal (march-2020.pdf page 80). That of 16 December 2021 ' +
      'gives 5,825, an eighth of 20,867 + 12,014 + 13,717 homes, and calendar 2023 is the first ' +
      'year held to it.',
    counted: true,
    set: { homesTest: { goalHomes: 5_825, years: 1 } }
  },
  {
    id: 'lost-space-returns',
    from: '2024-10-17',
    measure: proposition.march2024,
    source,
    file: 'march-2024.pdf',
    page: '110-111',
    what:
      'Office space of 10,000 square feet or more in a project, converted or demolished since ' +
      '1 January 1986, comes back to the large part, and the homes test does not reduce it ' +
      '(section 321.4). What has come back is not taken off a later project on the site again ' +
      '(section 321.4(d)).',
    counted: true,
    set: { lostSpaceFromSqft: 10_000 }
  }
];

/** The rules in force on the last day of the month, laid over each other in order. */
export function officeLawOf(at: Month): OfficeLaw | null {
  const inForce = OFFICE_RULES.filter((rule) => rule.counted && rule.from.slice(0, 7) <= at);
  if (inForce.length === 0) return null;
  return structuredClone(Object.assign({ at }, ...inForce.map((rule) => rule.set))) as OfficeLaw;
}
