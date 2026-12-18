/**
 * The lots where a new building is a small part of what stands there (ruling R81, 17 December
 * 2026): kept by hand, each with its reason. The build counts each shared (`shapes.lots[lot].shared`),
 * so its new buildings show by the shared mark and its tile buildings stand throughout; it refuses
 * an entry whose lot is not in the file, so the list cannot go stale unseen.
 */
export interface CampusLot {
  lot: string;
  address: string;
  reason: string;
}

export const CAMPUS_LOTS: CampusLot[] = [
  {
    lot: '1107008',
    address: '2500 Turk Blvd',
    reason: "USF's Lone Mountain campus: two dorms (155 homes) among the campus's halls."
  },
  {
    lot: '1107009',
    address: '2500 Turk Blvd',
    reason: "USF's Lone Mountain campus: the same two dorms on the campus's second lot."
  },
  {
    lot: '2540102',
    address: '2701 15th Av',
    reason: 'Eight houses of one home each on a lot of 29,000 m² with older buildings.'
  },
  {
    lot: '5281020',
    address: '901 Rankin St',
    reason: 'One home in a building on an industrial lot of 14,000 m².'
  }
];
