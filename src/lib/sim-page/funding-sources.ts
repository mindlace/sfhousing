// Sourced constants for the /sim funding presets and the starting values of a pool added by hand
// (finance-levers spec 2026-11-09 section 4.7). Every number a preset presents as a fact is a
// `Sourced` constant here, with its tier and where it was read; a number the user is left to
// choose is a starting value at tier 4, labelled "custom, not sourced". `funding-presets.ts` reads
// these by name, and `valueSource` reads the same names to say where a stored value came from.
import { dayOf } from '$lib/sim/world/dates';
import type { Day } from '$lib/timelapse/time';
import type { Dollars, Inflow, PoolKind, Provenance } from '$lib/timelapse/types';
import type { Evidence, Sourced } from './timing-sources';

export type { Evidence, Sourced, Unsourced } from './timing-sources';

const VERIFIED = 'verified 2026-11-09';

const BLA = {
  label:
    'Budget and Legislative Analyst, "Financing Affordable Housing", report to the Board of ' +
    'Supervisors, 2026',
  url: 'https://media.api.sf.gov/documents/BLA_Financing_Affordable_Housing_060526.pdf'
};
const CONTROLLER_PROP_C = {
  label: 'Controller, Proposition C: Contributions to the Housing Fund, statement of 2026-08-10',
  url: 'https://media.api.sf.gov/documents/Proposition_C__Contributions_to_the_Housing_Fund_-_Signed.pdf'
};
const HRA_CORPORATION = {
  label: 'HR&A Advisors, Municipal Finance Corporation Business and Governance Plan, 2023-05-10',
  url: 'https://lafco.archive.sf.gov/sites/default/files/rwg051823_MFC-Final.pdf'
};
const HRA_BANK = {
  label:
    'HR&A Advisors, San Francisco Public Bank Business and Governance Plan and Viability Study, ' +
    '2023',
  url: 'https://lafco.archive.sf.gov/sites/default/files/rwg051823_PublicBankFinal.pdf'
};
export const LAO_PROP_1 = {
  label: 'Legislative Analyst, Proposition 1 (November 2026), ballot analysis',
  url: 'https://lao.ca.gov/BallotAnalysis/Proposition?number=1&year=2026'
};

/** What a starting value the user is left to choose is labelled. Tier 4. */
const customStart = (label: string, method: string): Provenance => ({
  tier: 4,
  label: `${label} (custom, not sourced)`,
  sources: [],
  method: `Custom, not sourced: ${method}`
});

/** City and County funding per home in 2024 tax-credit projects: the City's part of a home. */
export const CITY_PER_HOME: Sourced<Dollars> = {
  value: 300_027,
  provenance: {
    tier: 1,
    label: 'City and County funding per affordable home, 2024 tax-credit projects',
    sources: [BLA],
    method: `BLA 2026 Exhibit F, p. 7 (${VERIFIED}; digest [V]).`
  }
};

/** `cityGrant`'s share: CITY_PER_HOME over the uncovered cost of an affordable home. */
export const CITY_GRANT_SHARE_PROVENANCE: Provenance = {
  tier: 2,
  label: "The City's share of an affordable home's uncovered cost",
  sources: [BLA],
  method:
    '$300,027 (tier 1, BLA 2026 Exhibit F, p. 7) divided by the uncovered cost of an affordable ' +
    "home in finance-model's constants (tier 1 inputs), rounded to six decimals: tier 2 arithmetic."
};

/** The principal that 0.01 point on the bond property-tax rate supports. */
export const BOND_PRINCIPAL: Sourced<Dollars> = {
  value: 410_442_573,
  provenance: {
    tier: 2,
    label: 'A bond of what 0.01 point on the bond tax rate supports',
    sources: [BLA],
    method:
      `BLA 2026 Exhibit 40, p. 106 (${VERIFIED}): the Budget Analyst's estimate of the principal ` +
      '0.01 point on the bond property-tax rate supports, "Assumes 6.0 percent interest rate on ' +
      '20-year bonds" (ruling R19). Its size and date are starting values you can change.'
  }
};

/** General Fund spending on multifamily grants and loans, FY2024-25. */
export const GENERAL_FUND_FY25: Sourced<Dollars> = {
  value: 36_700_000,
  provenance: {
    tier: 1,
    label: 'As much again as the General Fund spent on multifamily grants and loans in 2024-25',
    sources: [BLA],
    method: `BLA 2026 Exhibit E, p. 6 (digest [V]). The yearly amount is a starting value.`
  }
};

const PROP_C_METHOD =
  'Controller\'s statement, 2026-08-10, p. 1 (verified 2026-11-09): "+$6 million in FY2028-29 ' +
  'and $13 million in FY2029-30", then "grow by an additional $9 million annually, reaching ' +
  'approximately $60 million … by FY2034-35"; the mandate is extended "from 2043 to 2058". The ' +
  '2030-31 to 2033-34 amounts are that rule (tier 1 arithmetic); FY2034-35 uses the stated $60 ' +
  'million; the last arrival is FY2057-58 (tier 2 reading of "2058"). These are the ' +
  "Controller's projected dollars, used as constant dollars (tier 2 approximation). The Fund " +
  'may also pay for down-payment loans and infrastructure (p. 2), so counting it all as ' +
  'building money is an upper bound.';

/** Proposition C (November 2026): six rising amounts, then $60 million a year to 2057. */
export const PROP_C_SCHEDULE: Sourced<Inflow[]> = {
  value: [
    ...[6, 13, 22, 31, 40, 49].map((m, k): Inflow => ({
      kind: 'once',
      day: dayOf(2028 + k, 7, 1),
      dollars: m * 1_000_000
    })),
    { kind: 'yearly', from: dayOf(2034, 7, 1), to: dayOf(2057, 7, 1), dollarsPerYear: 60_000_000 }
  ],
  provenance: {
    tier: 2,
    label: 'Housing Trust Fund increase, Proposition C (2026)',
    sources: [CONTROLLER_PROP_C],
    method: PROP_C_METHOD
  }
};

/** The fund's size: Montgomery County's Housing Production Fund as the BLA describes it. */
export const REVOLVING_FUND_SIZE: Sourced<Dollars> = {
  value: 100_000_000,
  provenance: {
    tier: 1,
    label: "A $100 million revolving construction-loan fund, as in Montgomery County's",
    sources: [BLA],
    method:
      "BLA 2026 pp. 78-79 (verified 2026-11-09): Montgomery County's Housing Production Fund, " +
      'five-year construction loans to mixed-income projects. Tier 1 for the description; the ' +
      "fund is the County's. No completed revolve has been reported. Its 30% affordable " +
      'condition cannot be expressed (a market programme has no tiers). Neither the BLA nor the ' +
      'County figures it cites give a rate or a share of cost lent.'
  }
};
/** The fund's loan rate: the City's own borrowing rate. A starting value. */
export const REVOLVING_RATE: Sourced<number> = {
  value: 0.06,
  provenance: customStart(
    'Lends at what the City pays to borrow',
    "the City's own borrowing rate (BLA 2026 p. 106, 6.0 percent on 20-year bonds), chosen as " +
      "the fund's rate because no source gives one."
  )
};
/** The share of cost the fund lends. A starting value. */
export const REVOLVING_COST_SHARE: Sourced<number> = {
  value: 0.1,
  provenance: customStart('A tenth of the building cost', 'no source gives a share of cost lent.')
};

/** The public bank's housing share of City money, by year, years 1 to 5. Dollars. */
export const PUBLIC_BANK_HOUSING: Sourced<number[]> = {
  value: [8_666_667, 11_333_333, 10_000_000, 26_666_667, 13_333_333],
  provenance: {
    tier: 3,
    label: "The public bank's City money for housing, years 1 to 5",
    sources: [HRA_CORPORATION, HRA_BANK],
    method:
      'HR&A Advisors, Municipal Finance Corporation plan pp. 54-58 (verified): City capital ' +
      '$20M, $10M, $10M and funding $6M, $24M, $20M in years 1 to 3; lending "70% through ' +
      'participations and 10% to affordable housing, 10% to local enterprise, and 10% to green ' +
      'investments directly", participation loans split across the three lending areas, so the ' +
      'housing share is 0.10 + 0.70 / 3 = 1/3 (tier 2: the even split is an inference). Years 4 ' +
      'and 5: HR&A bank plan, Table 10 (PDF p. 68, verified 2026-11-09), City money added $80M ' +
      'and $40M (tier 3 projection, tier 2 differences), the housing share staying one third ' +
      '(same plan, PDF p. 32: "a roughly equal share" across the three lending areas, ' +
      'verified). The table gives year 1 capital as $19.5M where the corporation plan gives ' +
      "$20M; the corporation plan is kept for years 1 to 3. The bank plan's years 6 to 8 are " +
      'left out. "Proposition B (November 2026) authorises it but carries no money, and was not ' +
      'certified on 2026-11-09."'
  }
};
/** The share of cost the bank lends. A starting value. */
export const PUBLIC_BANK_COST_SHARE: Sourced<number> = {
  value: 0.1,
  provenance: customStart('A tenth of the building cost', 'the plan gives no loan-to-cost.')
};

/** Federal support's yearly amount: the user's; its start is the State's continuing money. */
export const FEDERAL_SUPPORT_AMOUNT_PROVENANCE: Provenance = customStart(
  "A federal grant as large as the State's continuing money",
  'no enacted programme gives an amount (digest section 6: the 2026 ROAD to Housing Act ' +
    "appropriates nothing). The start is the sum of the yearly amounts of the dataset's state " +
    'streams with no end, each at tier 2, with bond money and one-time money left out because ' +
    'they end.'
);
/** The first year federal support starts: the partner's example, ruling R5. A starting value. */
export const FEDERAL_SUPPORT_START_PROVENANCE: Provenance = customStart(
  'Federal support from 2028 at the earliest',
  "the year follows the partner's example (ruling R5)."
);
/** The default date of a bond, a fund or a bank's first inflow. A starting value. */
export const NEXT_FISCAL_START_PROVENANCE: Provenance = customStart(
  'From the start of the next fiscal year',
  'the date is yours to change.'
);

/** A General Fund set-aside's term: that of the Housing Trust Fund's General Fund allocation. */
export const GENERAL_FUND_TERM_YEARS: Sourced<number> = {
  value: 30,
  provenance: {
    tier: 2,
    label: "Thirty years, as the Housing Trust Fund's General Fund allocation",
    sources: [BLA],
    method:
      'BLA 2026 p. 44: the Housing Trust Fund "was launched in 2013 after San Francisco voters ' +
      'approved Proposition C to amend the City Charter in November 2012 which established ' +
      'baseline annual funding until 2043": 30 yearly allocations, FY2013-14 to FY2042-43. ' +
      "A new set-aside is given the same term: tier 2, an inference from the City's " +
      'one General Fund allocation for housing whose term is set in law.'
  }
};

/** Federal support's number of yearly payments. A starting value. */
export const FEDERAL_SUPPORT_TERM_YEARS: Sourced<number> = {
  value: 10,
  provenance: customStart(
    'Ten yearly payments of federal support',
    'no enacted programme gives a term; ten years is a round term.'
  )
};

/** How long state money stays doubled. A starting value. */
export const STATE_DOUBLE_TERM_YEARS: Sourced<number> = {
  value: 10,
  provenance: customStart(
    'State money doubled for ten years',
    'no measure gives a term; ten years is a round term.'
  )
};

/** The first date of a measure the player starts. */
export const PLAYER_START_PROVENANCE: Provenance = customStart(
  'From the start you choose',
  'the measure starts when its policy starts.'
);

const READ_BAHFA = 'read 2026-11-29 at the saved copy';
const BAHFA_BOND_REPORT = {
  label:
    'Bay Area Housing Finance Authority, "2024 Bay Area Affordable Housing Bond: Regional ' +
    'Funding for Local Solutions", June 2024',
  url: 'https://mtc.ca.gov/sites/default/files/documents/2024-07/BAHFA_Bond_Report.pdf'
};
const BAHFA_MEASURE_TEXT = {
  label:
    'Bay Area Housing Finance Authority, Resolution No. 34 Attachment A, Ballot Measure, ' +
    '18 June 2024',
  url: 'https://mtc.ca.gov/sites/default/files/documents/2024-07/2024_Housing_Bond_Language_6-18-2024.pdf'
};
const BAHFA_TECHNICAL_FAQ = {
  label:
    'Bay Area Housing Finance Authority, Technical Frequently Asked Questions - for Housing ' +
    'Professional and Jurisdictions, May 2024',
  url: 'https://mtc.ca.gov/sites/default/files/documents/2024-05/Technical_FAQ_Update_05-2024.pdf'
};
const BAHFA_TAX_RATE_STATEMENT = {
  label:
    'Bay Area Housing Finance Authority, Resolution No. 34 Attachment B, Tax Rate Statement, ' +
    '26 June 2024',
  url: 'https://mtc.ca.gov/sites/default/files/meetings/attachments/6036/7c_Resolution_0034_Attachment_B_Tax_Rate_Statement.pdf'
};
const BAHFA_EXPENDITURE_PLAN = {
  label:
    'Bay Area Housing Finance Authority, Resolution No. 0032 adopting the Regional Expenditure ' +
    'Plan, 26 June 2024',
  url: 'https://mtc.ca.gov/sites/default/files/documents/2024-07/BAHFA-Resolution-Number-0032.pdf'
};
const MTC_BOND_PAGE = {
  label: 'Metropolitan Transportation Commission, "Bay Area Affordable Housing Bond"',
  url: 'https://mtc.ca.gov/about-mtc/authorities/bay-area-housing-finance-authority/bay-area-affordable-housing-bond'
};
const BAHFA_STRATEGIC_PLANNING = {
  label: 'Bay Area Housing Finance Authority, "BAHFA Strategic Planning", 12 March 2025',
  url: 'https://mtc.ca.gov/sites/default/files/meetings/attachments/6250/07a_1_Summary_Sheet_BAHFA_Strategic_Planning_v3.pdf'
};

/** San Francisco's allotment of the regional authority's 2024 bond. */
export const REGIONAL_BOND_ALLOTMENT: Sourced<Dollars> = {
  value: 2_351_200_000,
  provenance: {
    tier: 1,
    label: "San Francisco's allotment of the Bay Area's 2024 regional housing bond",
    sources: [BAHFA_BOND_REPORT, MTC_BOND_PAGE, BAHFA_STRATEGIC_PLANNING],
    method:
      `Bond report, Appendix B, p. 22 (PDF p. 24; ${READ_BAHFA}): "Bond Proceeds Expected in ` +
      'San Francisco", "Bond Amount $20 billon", "Total Allocation for San Francisco ' +
      '$2,351,200,000"; p. 3: "$16 billion will return to the nine counties to fund the highest ' +
      'local affordable housing priorities, in proportion to the amount each county contributes ' +
      `to the Bond." The measure never went to the voters. MTC's page (${READ_BAHFA}): "On ` +
      'August 14, 2024, the BAHFA Board voted to remove the bond from the ballot." The ' +
      'authority\'s strategic planning sheet of 12 March 2025, p. 3: "staff believe that 2028 ' +
      'is likely the best next opportunity to pursue a regional housing revenue measure." The ' +
      "policy's premise is that a measure of the 2024 one's size and terms passes, its money " +
      'shared as the bond report shares it; taken off the ballot on 14 August 2024, it is not law.'
  }
};

/** The least part of San Francisco's allotment the measure puts to new homes: 52%. */
export const REGIONAL_BOND_PRODUCTION: Sourced<Dollars> = {
  value: 1_222_624_000,
  provenance: {
    tier: 2,
    label: "The least part of San Francisco's allotment for new homes: 52%",
    sources: [BAHFA_MEASURE_TEXT, BAHFA_TECHNICAL_FAQ],
    method:
      `Ballot measure, section IV, its page 2 of 3 (PDF p. 3; ${READ_BAHFA}): "Each county and ` +
      'any city receiving a direct allocation of bond proceeds shall allocate a minimum of its ' +
      'bond proceeds as follows: 52% to Production, 15% to Preservation, and 5% to Tenant ' +
      `Protections, if allowed by state law." Technical FAQ, C.Q1, p. 4 (${READ_BAHFA}): "A ` +
      'minimum of 52% of the distribution is allocated towards construction of new affordable ' +
      'housing", and "the remaining 28% of unallocated funds, referred to as Flexible Funds". ' +
      "52% of $2,351,200,000 is $1,222,624,000 (tier 2, the model's arithmetic on the " +
      "measure's numbers): the least San Francisco would put to new homes. It is before the " +
      "bond's costs of issuance and the county's administration, which the documents give no " +
      'San Francisco figure for; the 28% left to the county could add to it.'
  }
};

/** The share of the money in each of the bond's seven series, two years apart. */
export const REGIONAL_BOND_SERIES: Sourced<number[]> = {
  value: [0.15, 0.15, 0.14, 0.14, 0.14, 0.14, 0.14],
  provenance: {
    tier: 4,
    label: 'Seven series two years apart: 15% in each of the first two, 14% in each of the rest',
    sources: [BAHFA_TAX_RATE_STATEMENT, BAHFA_EXPENDITURE_PLAN],
    method:
      `The count is tier 1: Tax Rate Statement, p. 2 (${READ_BAHFA}), "BAHFA expects to issue ` +
      'the bonds in seven series." and "The dates of sale and the amount of bonds sold at any ' +
      'given time will be determined by BAHFA based on need for construction funds and other ' +
      'factors." The first two\'s 30% is tier 2: Regional Expenditure Plan, Page 4 of 12 ' +
      `(Resolution 0032 PDF p. 10; ${READ_BAHFA}), "describes spending for the first two of ` +
      'the seven issuances, or 30% of total Regional Housing Revenue", the region\'s own part, ' +
      "read as the county's. The other 70% is shared evenly over the five later series. The two " +
      "years between series are tier 4, the model's own and a stated limit: the documents give " +
      'no year and no size for any series. They put the seventh twelve years after the first, ' +
      'inside the plan\'s (same page) "Full expenditure of all bond funds is anticipated to ' +
      'occur over, approximately, a 15-year period."'
  }
};

/** What `loanRate` says when no source gives a rate for a kind of money. */
export const NO_LOAN_RATE =
  'No source gives the rate a public loan programme funded from this kind of money charges in ' +
  'San Francisco; a rate you type is custom, not sourced.';

const unsourcedRate: Evidence<number> = { value: null, reason: NO_LOAN_RATE };

const BLA_COP_METHOD =
  'BLA 2026 p. 108, "This model assumes that COPs are issued at a 6.5 percent interest rate ' +
  `for a term of 20 years" (${VERIFIED} in the local copy of the report; tier 2, the Budget ` +
  "Analyst's assumption; ruling R19)";

/** One starting value for a debt term, a bank's leverage and a loan rate, by pool kind. */
export const POOL_KIND_DEFAULTS: Record<
  PoolKind,
  {
    /** Non-null exactly for goBond and cop (F5). */
    debt: Evidence<{ rate: number; termYears: number }> | null;
    /** Null where F5 fixes leverage at 1 (every kind but bank): a definition, not a choice. */
    leverage: Evidence<number> | null;
    /** The rate a loan programme on this kind of pool starts at. */
    loanRate: Evidence<number>;
  }
> = {
  goBond: {
    debt: {
      value: { rate: 0.06, termYears: 20 },
      provenance: {
        tier: 2,
        label: 'Bond interest rate and term',
        sources: [BLA],
        method:
          `BLA 2026 Exhibit 40, p. 106, "Assumes 6.0 percent interest rate on 20-year bonds" ` +
          `(${VERIFIED}; tier 2, the Budget Analyst's assumption; ruling R19).`
      }
    },
    leverage: null,
    loanRate: unsourcedRate
  },
  cop: {
    debt: {
      value: { rate: 0.065, termYears: 20 },
      provenance: {
        tier: 2,
        label: 'Certificates of participation interest rate and term',
        sources: [BLA],
        method: `${BLA_COP_METHOD}.`
      }
    },
    leverage: null,
    loanRate: unsourcedRate
  },
  bank: {
    debt: null,
    leverage: {
      value: 0.67,
      provenance: {
        tier: 2,
        label: 'Dollars lent per City dollar received, the public bank plan',
        sources: [HRA_CORPORATION],
        method:
          'HR&A 2023 plan pp. 54-58 (verified): $59,948,000 of loans at the end of year 3 on ' +
          '$90 million of City money. Tier 2 arithmetic on a tier 3 projection.'
      }
    },
    loanRate: {
      value: 0.0613,
      provenance: {
        tier: 3,
        label: 'Rate on affordable-housing loans, year 1 of the public bank plan',
        sources: [HRA_CORPORATION],
        method:
          'HR&A 2023 plan pp. 54-58 (verified): 6.13% on affordable-housing loans in year 1, ' +
          'falling to 5.38% by year 3. A consultant projection, so tier 3.'
      }
    }
  },
  generalRevenue: { debt: null, leverage: null, loanRate: unsourcedRate },
  dedicatedTax: { debt: null, leverage: null, loanRate: unsourcedRate },
  state: { debt: null, leverage: null, loanRate: unsourcedRate },
  federal: { debt: null, leverage: null, loanRate: unsourcedRate }
};

/** What must happen before a preset's first money, and the months from it to that money. */
export interface EarliestStart {
  after: 'election' | 'city-budget' | 'state-budget' | 'federal-year' | 'now';
  lagMonths: number;
  provenance: Provenance;
}

const READ = 'read 2026-11-27';

const elec = (section: number) => ({
  label: `California Elections Code section ${section}`,
  url: `https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=ELEC&sectionNum=${section}`
});
const GOB_SUMMARY = {
  label:
    'City and County of San Francisco, General Obligation Bonds Project Summary, 30 September 2026',
  url: 'https://media.api.sf.gov/documents/08c._GOB_Project_Summary_2027_September_2026.pdf'
};
const SF_CHARTER_9_100 = {
  label: 'San Francisco Charter section 9.100, Budget Process Ordinances',
  url: 'https://codelibrary.amlegal.com/codes/san_francisco/latest/sf_charter/0-0-0-882'
};
const GOV_13290 = {
  label: 'California Government Code section 13290',
  url: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=13290'
};
const USC_31_1102 = {
  label: '31 U.S.C. section 1102, Fiscal year',
  url: 'https://www.law.cornell.edu/uscode/text/31/1102'
};
const SOS_SOV_2018 = {
  label: 'California Secretary of State, General Election - Statement of Vote, November 6, 2018',
  url: 'https://www.sos.ca.gov/elections/prior-elections/statewide-election-results/general-election-november-6-2018/statement-vote'
};
const HCD_MHP_AWARDS_2019 = {
  label:
    'California Department of Housing and Community Development, "Announces $262 Million in ' +
    'Awards for Affordable Multifamily Housing Developments", 20 December 2019',
  url: 'https://www.hcd.ca.gov/about-hcd/newsroom/california-department-of-housing-and-community-development-announces-262-million-awards-affordable-multifamily-housing-developments'
};
const HCD_MHP_NOFA_2019 = {
  label: 'California Department of Housing and Community Development, 2019 Amended MHP NOFA',
  url: 'https://www.hcd.ca.gov/grants-funding/active-funding/mhp/docs/2019-AMENDED-MHP-NOFA.pdf'
};
const SF_BUDGET_TIMELINE = {
  label: 'City and County of San Francisco, Budget process timeline',
  url: 'https://www.sf.gov/step-by-step--budget-process-timeline'
};

const BAHFA_BUSINESS_PLAN = {
  label: 'Bay Area Housing Finance Authority, Business Plan, Final Draft, January 2024',
  url: 'https://www.mtc.ca.gov/sites/default/files/documents/2024-01/BAHFA%20Business%20Plan%20Final%20Draft%20Jan%202024.pdf'
};
const MULTCO_METRO_NOTICE = {
  label: 'Multnomah County Elections, "Notice of Measure Election - Metro - Housing Bonds", 2018',
  url: 'https://www.multco.us/elections/notice-measure-election-metro-housing-bonds'
};
const METRO_PAFR_2022 = {
  label: 'Oregon Metro, Popular Annual Financial Report, fiscal year ended June 30, 2022',
  url: 'https://www.oregonmetro.gov/sites/default/files/2025-11/popular-annual-financial-report-fy2021-22.pdf'
};

const SIX_MONTH_RULE =
  "The six months before a budget or an election can count are invented: the City's budget " +
  `timeline (sf.gov, ${READ}) says "Departments submit their proposed budgets by February 21" ` +
  'and "By June 1 every year, the Mayor will submit a full proposed budget", the process ' +
  'beginning in December, but states no deadline for new spending or a measure before 1 July ' +
  "or a ballot. Tier 4, and so the entry is tier 4 (the worse of the lag's tier and this " +
  "rule's).";

/** An entry whose `after` is not 'now': its lag's source and the six-month rule, folded. */
const earliest = (
  after: Exclude<EarliestStart['after'], 'now'>,
  lagMonths: number,
  lagLabel: string,
  sources: { label: string; url: string }[],
  lagMethod: string
): EarliestStart => ({
  after,
  lagMonths,
  provenance: {
    tier: 4,
    label:
      `${lagLabel}; six months to decide first, which the City's budget timeline does not ` +
      'state (invented)',
    sources: [...sources, SF_BUDGET_TIMELINE],
    method: `${lagMethod} ${SIX_MONTH_RULE}`
  }
});

const CITY_YEAR =
  `San Francisco Charter section 9.100(a) (${READ}): "The fiscal year for the City and County ` +
  'shall commence on the first day of July of each year". The appropriation is the budget\'s, ' +
  'so the lag is 0 (tier 0, law).';

const HOUSING_BOND_LAG_MONTHS = 11;
const HOUSING_BOND_LAG_LABEL =
  'Eleven months from election day to the first bond sale, the median of the 2015, 2019 ' +
  "and 2024 housing bonds in the City's General Obligation Bonds Project Summary";

/** By preset id. A preset with no entry starts at once. */
export const EARLIEST: Record<string, EarliestStart> = {
  'housing-bond': earliest(
    'election',
    HOUSING_BOND_LAG_MONTHS,
    HOUSING_BOND_LAG_LABEL,
    [GOB_SUMMARY],
    `GOB Project Summary, 30 September 2026 (${READ}): row [10] 2015 Affordable Housing Bonds, ` +
      'authorised 11/03/15, first series 2016F issued 11/1/16 (11 whole months); row [13] 2019 ' +
      'Affordable Housing Bonds, authorised 11/05/19, first series 2021A issued 3/30/21 (16); ' +
      'row [16] 2024 Affordable Housing Bonds, authorised 03/05/24, first series 2025D issued ' +
      '1/30/2025 (10). The median of 10, 11 and 16 is 11 (tier 2: arithmetic on tier 1 ' +
      'records, read as the lag of a future bond).'
  ),
  'regional-bond': earliest(
    'election',
    HOUSING_BOND_LAG_MONTHS,
    `${HOUSING_BOND_LAG_LABEL}, the housing bond's lag`,
    [GOB_SUMMARY, MULTCO_METRO_NOTICE, METRO_PAFR_2022, BAHFA_BUSINESS_PLAN],
    "The housing bond's lag and record: from the vote to the first bonds sold, the day the " +
      "money can reach the City's accounts, the median of 10, 11 and 16 months for the City's " +
      '2015, 2019 and 2024 housing bonds in the GOB Project Summary (as the housing-bond ' +
      "entry). No regional housing bond has been voted or sold in California. The City's are " +
      'California bonds for the same recipient, three of them, sold in series as projects need ' +
      'the money, and the authority says it will sell its own "based on need for construction ' +
      'funds" (Tax Rate Statement, p. 2). The 2018 State bond\'s thirteen months are not this ' +
      "lag: they run to a State programme's first awards to projects, while here the City's " +
      "commitments follow the money in the model's own steps. Two checks, quoted and not used. " +
      `Oregon Metro's 2018 bond: Multnomah County Elections' notice (${READ_BAHFA}) says "the ` +
      'Metro Council has referred the following measure to voters in the Metro District, at ' +
      'the Nov. 6, 2018, General Election", "Measure authorizes $652.8 million in general ' +
      `obligation bonds"; Metro's annual financial report for 2021-22, PDF p. 15 (${READ_BAHFA}), ` +
      'lists "Affordable Housing 2019 Series 652,800,000 5/15/2019", the whole bond sold at ' +
      'once under Oregon law: 6 whole calendar months from 2018-11-06 to 2019-05-15. The ' +
      `authority's Business Plan, January 2024, section 1.3 (PDF p. 7; ${READ_BAHFA}): "Should ` +
      'a GO bond measure be approved by voters in 2024, funding likely would become available ' +
      'to BAHFA and local jurisdictions as soon as 2025." (tier 2: the City\'s records read as ' +
      'the lag of a regional bond.)'
  ),
  'general-revenue': earliest(
    'city-budget',
    0,
    "The appropriation is the budget's, from 1 July (San Francisco Charter section 9.100(a))",
    [SF_CHARTER_9_100],
    CITY_YEAR
  ),
  'revolving-fund': earliest(
    'city-budget',
    0,
    "The appropriation is the budget's, from 1 July (San Francisco Charter section 9.100(a))",
    [SF_CHARTER_9_100],
    CITY_YEAR
  ),
  'federal-support': earliest(
    'federal-year',
    0,
    "The appropriation is the fiscal year's, from 1 October (31 U.S.C. section 1102)",
    [USC_31_1102],
    `31 U.S.C. section 1102 (${READ}): "The fiscal year of the Treasury begins on October 1 of ` +
      'each year and ends on September 30 of the following year." The appropriation is the ' +
      "fiscal year's, so the lag is 0 (tier 0, law)."
  ),
  'state-bond-next': earliest(
    'election',
    13,
    'Thirteen months from election day to the first Multifamily Housing Program awards, the ' +
      "2018 state housing bond's, in the Secretary of State's Statement of Vote and the " +
      "Department of Housing and Community Development's award announcement",
    [SOS_SOV_2018, HCD_MHP_AWARDS_2019, HCD_MHP_NOFA_2019],
    `Secretary of State, Statement of Vote (${READ}): "General Election - Statement of Vote, ` +
      'November 6, 2018"; its State Ballot Measures table gives Proposition 1, "Bonds to Fund ' +
      'Veteran & Affordable Housing", State Totals Yes 6,751,018 (56.2%), No 5,258,157 ' +
      `(43.8%). HCD announcement (${READ}), dated "December 20, 2019", "Second Awards from ` +
      'Voter-Approved, Proposition 1": HCD "awarded more than $262 million from the Multifamily ' +
      'Housing Program"; "The Multifamily Housing Program awards are funded from Proposition 1 ' +
      '- the Veterans and Affordable Housing Bond Act of 2018 - which California voters ' +
      'approved on November 6, 2018". The 2019 Amended MHP NOFA (HCD, August 1, 2019) calls ' +
      'that round "the first funding round (Round 1) under the Guidelines", funded by ' +
      'Proposition 1, with "Award Announcements December 2019". The first awards from the ' +
      'bond, on July 17, 2019, were from the separate Supportive Housing Multifamily Housing ' +
      'Program, which the NOFA lists apart from MHP. From 2018-11-06 to 2019-12-20 is 13 whole ' +
      'calendar months (tier 1 records, one past bond read as the lag of a future one).'
  ),
  'state-double': earliest(
    'state-budget',
    0,
    "The appropriation is the budget's, from 1 July (Government Code section 13290)",
    [GOV_13290],
    `Government Code section 13290 (${READ}): "The fiscal year shall commence on the first day ` +
      'of July." The appropriation is the budget\'s, so the lag is 0 (tier 0, law).'
  ),
  'public-bank': earliest(
    'city-budget',
    2,
    "Two months, the Municipal Finance Corporation plan's organizational phase after the " +
      "City's approval",
    [HRA_CORPORATION],
    `HR&A Municipal Finance Corporation plan (${READ}), p. 57: pre-opening costs "assuming a ` +
      'two-month organizational phase after approval by the City", paid "with the capital ' +
      'appropriated by the City for the MFC". The lag is read from that phase, after the ' +
      "City's approval and before the corporation lends. The plan dates no first loan more " +
      'finely. Its pp. 34-35 add that the partner network is built before opening, "to ' +
      'generate the required loan volume from the MFC\'s commencement of operations" (tier ' +
      '3, a consultant projection). The lender in years 1 to 3 is the non-depository ' +
      'corporation, as in PUBLIC_BANK_HOUSING; the depository bank follows in year 4.'
  )
};

/** The scheduled statewide election days through 2040, ascending. */
export const ELECTION_DAYS: Sourced<Day[]> = {
  value: [
    dayOf(2026, 6, 2),
    dayOf(2026, 11, 3),
    dayOf(2028, 3, 7),
    dayOf(2028, 11, 7),
    dayOf(2030, 6, 4),
    dayOf(2030, 11, 5),
    dayOf(2032, 3, 2),
    dayOf(2032, 11, 2),
    dayOf(2034, 6, 6),
    dayOf(2034, 11, 7),
    dayOf(2036, 3, 4),
    dayOf(2036, 11, 4),
    dayOf(2038, 6, 8),
    dayOf(2038, 11, 2),
    dayOf(2040, 3, 6),
    dayOf(2040, 11, 6)
  ],
  provenance: {
    tier: 0,
    label:
      'Statewide primary and general election days, 2026 to 2040, as the Elections Code sets them',
    sources: [elec(1000), elec(1001), elec(1201), elec(1202)],
    method:
      `Elections Code, ${READ} (each as amended by Stats. 2020, Ch. 111). Section 1001: the ` +
      'statewide elections are "An election held in November of an even-numbered year" and "An ' +
      'election held in June of an even-numbered year that is not evenly divisible by four and ' +
      'in March of each even-numbered year that is evenly divisible by four." Section 1201: the ' +
      'statewide direct primary is "on the first Tuesday after the first Monday in June of each ' +
      'even-numbered year that is not evenly divisible by four and on the first Tuesday after ' +
      'the first Monday in March in each even-numbered year that is evenly divisible by four." ' +
      'Section 1202: in a year divisible by four the presidential primary is consolidated with ' +
      'it, "held on the first Tuesday after the first Monday in March." Section 1000(e): the ' +
      'November election is "The first Tuesday after the first Monday in November". No section ' +
      'sets a year-specific primary for 2026 to 2040. Each day is that Tuesday in its year. ' +
      'Special statewide elections are called case by case and are not listed.'
  }
};

/** `d` moved `n` calendar months on, the day of month kept (held to the month's last day). */
export function calendarMonthsOn(d: Day, n: number): Day {
  const at = new Date(d * 86_400_000);
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Math.round(Date.UTC(y, m, Math.min(at.getUTCDate(), last)) / 86_400_000);
}

/**
 * The day an earliest start's money could first arrive: its event's day (the first 1 July, or 1
 * October for `federal-year`, or the first of `electionDays` on or after, at least six months
 * after `asOf`) plus `lagMonths` calendar months, day of month kept. `asOf` for a preset that
 * starts at once; `null` when no listed election day is far enough out.
 */
export function earliestStartDay(
  earliest: EarliestStart,
  asOf: Day,
  electionDays: readonly Day[] = ELECTION_DAYS.value
): Day | null {
  if (earliest.after === 'now') return asOf;
  const six = calendarMonthsOn(asOf, 6);
  const onOrAfter = (month: number, day: number): Day => {
    const y = new Date(six * 86_400_000).getUTCFullYear();
    const c = dayOf(y, month, day);
    return c >= six ? c : dayOf(y + 1, month, day);
  };
  let event: Day | undefined;
  if (earliest.after === 'federal-year') event = onOrAfter(10, 1);
  else if (earliest.after === 'election') event = electionDays.find((d) => d >= six);
  else event = onOrAfter(7, 1);
  return event === undefined ? null : calendarMonthsOn(event, earliest.lagMonths);
}

/** `earliestStartDay`, `null` for a preset that starts at once (it has no line to show). */
export function earliestDay(earliest: EarliestStart, asOf: Day): Day | null {
  return earliest.after === 'now' ? null : earliestStartDay(earliest, asOf);
}
