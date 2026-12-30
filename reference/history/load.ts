import type { Claim } from '../lib/claim';
import { allClaims, claimsBeforeSpace, readEvidenceManifest, SPACE_SOURCES } from '../lib/evidence';
import { buildIndex, type Index } from '../group/things';
import { readLots } from '../lots/run';
import { gather, type ThingClaims } from './gather';

const BATCH = 20_000;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Loaded {
  index: Index;
  things: Map<string, ThingClaims>;
}

/** The things that sources but those of floor area and use hold, by those sources' claims alone. */
function withoutSpace(all: Map<string, ThingClaims>): Map<string, ThingClaims> {
  const things = new Map<string, ThingClaims>();
  for (const [key, t] of all) {
    const claims = t.claims.filter((c) => !SPACE_SOURCES.includes(c.source));
    if (claims.length > 0) things.set(key, { ...t, claims });
  }
  return things;
}

/** The index and the held claims by thing key, each thing's claims sorted by id, in one pass. */
function loadFrom(claims: Iterable<Claim>, dataDir: string, onClaim?: (c: Claim) => void): Loaded {
  const things = new Map<string, ThingClaims>();
  let batch: Claim[] = [];
  const flush = (): void => {
    for (const [key, t] of gather(batch)) {
      const have = things.get(key);
      if (have) have.claims.push(...t.claims);
      else things.set(key, t);
    }
    batch = [];
  };
  function* feed(): Generator<Claim> {
    for (const c of claims) {
      onClaim?.(c);
      batch.push(c);
      if (batch.length >= BATCH) flush();
      yield c;
    }
  }
  const index = buildIndex(feed(), readLots(dataDir));
  flush();
  for (const t of things.values()) t.claims.sort((a, b) => cmp(a.id, b.id));
  return { index, things };
}

/**
 * The committed evidence but the sources of floor area and use: the grouping's index and the held
 * claims by thing key. `history ask` and `history` both read it here, so the requests the one sends
 * are the ones the other looks answers up for. `onClaim` sees every claim read once. With `all`,
 * what `loadAllThings` held, the things share its claims, so that no claim is in memory twice.
 */
export function loadThings(
  dataDir: string,
  onClaim?: (c: Claim) => void,
  all?: Map<string, ThingClaims>
): Loaded {
  readEvidenceManifest(dataDir);
  if (!all) return loadFrom(claimsBeforeSpace(dataDir), dataDir, onClaim);
  function* seen(): Generator<Claim> {
    for (const c of claimsBeforeSpace(dataDir)) {
      onClaim?.(c);
      yield c;
    }
  }
  return { index: buildIndex(seen(), readLots(dataDir)), things: withoutSpace(all) };
}

/** Every claim: the index and the held claims, the space sources' among them. */
export function loadAllThings(dataDir: string): Loaded {
  readEvidenceManifest(dataDir);
  return loadFrom(allClaims(dataDir), dataDir);
}
