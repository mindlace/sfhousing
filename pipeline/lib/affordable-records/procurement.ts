/**
 * MOHCD's printed procurement sources, one line per value: `call` for a named funding call, `site`
 * for a development agreement, public land or a dedicated site, null for a value that is no
 * procurement source (the City's money printed in that column, as at 1633 Valencia): it gives no
 * origin, and the record's origin follows R1's other rules. Each names the report and page it
 * was first seen on (the reports' ids in mohcd-reports.json). A value not in the table fails the
 * build. Where the reports do not make a value's class plain (PASS, SSP and their pairings, Homekey
 * Acquisition and Rehabilitation, the 9% Credit Expression of Interest, the 2021 Coop Living
 * programme), `call` is the model's own reading: no ruling settled it, and no record reads it today,
 * since every entry printing one is a rehabilitation the Rehabilitation heading leaves out.
 */
export const PROCUREMENT: Readonly<
  Record<string, { origin: 'call' | 'site' | null; firstSeen: string }>
> = {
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
    origin: null,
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
