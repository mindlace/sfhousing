/** The R2 programme ids a recorded application may carry, and the rule for riders. */

/** The five pool ids of rounds.json, in its order. */
export const R2_POOLS: readonly string[] = [
  'federal-tax-credits',
  'state-tax-credits',
  'state-ahsc',
  'state-prop-1-2026',
  'state-mhp-general-fund-2026'
];

/** A rider's applications carry the round of the programme it rides on. */
export const RIDES_ON: Readonly<Record<string, string>> = {
  'state-tax-credits': 'federal-tax-credits',
  'state-mhp-general-fund-2026': 'state-prop-1-2026'
};

/** An R2 pool id, or 'other:' and a non-empty name. */
export function isProgrammeId(s: string): boolean {
  if (R2_POOLS.includes(s)) return true;
  return s.startsWith('other:') && s.slice('other:'.length).trim().length > 0;
}

/**
 * An awarded federal-tax-credits application with no day on a new construction record not yet in
 * construction; a rehabilitation needs none (R1). The one predicate the schema check and the build
 * check share: the schema knows a rehabilitation entry by its heading or its leftOut listing, the
 * build a rehabilitation record by `newConstruction`.
 */
export function awardedBondWithoutDay(
  a: { programme: string; outcome: string; day: unknown },
  stage: 'preConstruction' | 'construction' | 'complete',
  rehabilitation = false
): boolean {
  return (
    !rehabilitation &&
    stage === 'preConstruction' &&
    a.programme === 'federal-tax-credits' &&
    a.outcome === 'awarded' &&
    (a.day === null || a.day === undefined)
  );
}
