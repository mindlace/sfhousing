/**
 * MOHCD's printed procurement sources, one line per value: `call` for a named funding call (an
 * RFQ, RFP, NOFA, a multi-site call, a State or City programme's solicitation), `site` for a
 * development agreement, public land or a dedicated site. Each names the report and page it was
 * first seen on (the reports' ids in mohcd-reports.json). A value not in the table fails the build.
 * The values the reports do not make plain are entered as their printed words say and listed in
 * the Task 11 report: the programme names (PASS, SSP, Homekey, the 9% credit expression of
 * interest, the Coop Living programme) as calls, the HSH bond loan for a site the City bought as
 * a site.
 */
export const PROCUREMENT: Readonly<Record<string, { origin: 'call' | 'site'; firstSeen: string }>> =
  {
    '2007 Family NOFA': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    '2016 GO Bond NOFA': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    '2017 RED C40 Reinventing Cities Competition': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q1 p. 3'
    },
    '2017 RFP': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    '2018 RFP': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    '2018 RFQ': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    '2019 GO Bond NOFA': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    '2019 RFQ': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    '2019 Site Acquisition NOFA': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q2 p. 6' },
    '2020 Multi-site RFQ': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 4' },
    '2021 Coop Living for Mental Health Program': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q2 p. 6'
    },
    '2022 Homeless Family NOFA': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 6' },
    '2023 Existing Nonprofit Owned Rental Housing Capital Repairs NOFA': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q1 p. 6'
    },
    '2023 Existing Nonprofit Owned Rental Housing Capital Repairs NOFA/ PASS': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q3 p. 7'
    },
    '2023 Existing Nonprofit Owned Rental Housing Capital Repairs NOFA; PASS': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q3 p. 7'
    },
    '2023 Site Acquisition NOFA': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 4' },
    '9% Credit Expression of Interest': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q1 p. 7'
    },
    '9% Credit Expression of Interest; PASS': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q3 p. 8'
    },
    'Development Agreement': { origin: 'site', firstSeen: 'mohcd-109-3-cy2024-q1 p. 3' },
    'HCD Surplus Land Procurement': { origin: 'site', firstSeen: 'mohcd-109-3-cy2024-q1 p. 4' },
    'HSH SF Health & Recovery GO Bond Loan': {
      origin: 'site',
      firstSeen: 'mohcd-109-3-cy2024-q2 p. 3'
    },
    'Homekey Acquisition and Rehabilitation': {
      origin: 'call',
      firstSeen: 'mohcd-109-3-cy2024-q2 p. 6'
    },
    'MTA Procurement': { origin: 'site', firstSeen: 'mohcd-109-3-cy2024-q1 p. 5' },
    PASS: { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q2 p. 6' },
    'PASS/SSP': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 6' },
    'Project RFQ': { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q2 p. 4' },
    RFQ: { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q1 p. 7' },
    SSP: { origin: 'call', firstSeen: 'mohcd-109-3-cy2024-q3 p. 4' }
  };
