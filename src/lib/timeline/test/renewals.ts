import type { FundingPreset } from '$lib/sim-page/funding-presets';
import type { Calibration } from '$lib/timelapse/types';

/**
 * A hand-built renewal of `cal`'s baseline pool `poolId`, shaped as renewalPresets shapes one:
 * id `renew-<poolId>`, one pool and one programme under the placeholder `u-renew-<poolId>-1`,
 * paying `dollarsPerYear` from the day after the dataset's date, with no end.
 */
export function renewalOf(cal: Calibration, poolId: string, dollarsPerYear = 1_000_000) {
  const bf = cal.baselineFunding!;
  const pool = bf.pools.find((p) => p.id === poolId)!;
  const prog = bf.programmes.find((g) => g.pool === poolId)!;
  const id = `renew-${poolId}`;
  const placeholder = `u-${id}-1`;
  const from = cal.asOf + 1;
  const preset: FundingPreset = {
    id,
    label: `Renew: ${pool.label}`,
    description: `${pool.label}, continued after its money ends.`,
    group: pool.kind === 'state' ? 'state' : 'city',
    dates: 'fixed',
    baselineScale: [],
    pools: [
      {
        id: placeholder,
        kind: pool.kind,
        label: pool.label,
        inflows: [{ kind: 'yearly', from, to: null, dollarsPerYear }],
        debt: null,
        leverage: pool.leverage
      }
    ],
    programmes: [{ ...structuredClone(prog), id: placeholder, pool: placeholder, from, to: null }],
    provenance: [bf.provenance[bf.pools.indexOf(pool)]],
    available: true,
    earliest: { after: 'now', lagMonths: 0, provenance: bf.provenance[0] }
  };
  return preset;
}
