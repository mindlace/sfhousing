/**
 * New buildings that a neighbour's demolition does not end (ruling R85, 17 December 2026): kept by
 * hand, each with the demolition and the reason. The dates cannot tell what a demolition took down
 * from a new building beside it on the same lot. `demolitions` names the demolition's project by
 * its address, or one demolition by its id, among the demolitions on the building's lots. The
 * build writes each into the file (`shapes.outlives`), so the building stands on while the
 * demolitions count and show as before; it refuses an entry whose building or demolition is not in
 * the file, which names another number of demolitions than its `count`, or whose demolitions end
 * nothing, so the list cannot go stale unseen.
 */
export interface Outlives {
  /** The building's thing id. */
  building: string;
  address: string;
  demolitions: string;
  /** How many demolitions `demolitions` names: a name another project shares is refused. */
  count: number;
  reason: string;
  /**
   * It stays drawn in its own shape and never hands over to the tile building (ruling R87): the
   * survey's parts on its lot are not it. The build writes `staysDrawn` on its shape.
   */
  staysDrawn?: true;
}

export const OUTLIVES: Outlives[] = [
  {
    building: 'permit:201608296272',
    address: '2800 Arelious Walker Dr',
    demolitions: '200 Cameron Wy',
    count: 34,
    reason:
      'The 34 demolitions of 2020 took down old buildings on its lot; it was delivered in 2019.',
    staysDrawn: true
  },

  {
    building: 'permit:8401156',
    address: '3251 26th St',
    demolitions: 'permit:202407237064',
    count: 1,
    reason:
      'The demolition of 2024 took down the building beside it on 6571053; it was delivered in 1986.'
  }
];
