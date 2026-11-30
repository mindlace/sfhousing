import type { AffordableLink } from '../../enrichment/affordable-links-schema';
import { BuildError } from '../build-error';
import { addressKey } from './address';

export interface Joinable {
  id: string;
  lots: readonly string[];
  address: string | null;
}
export type JoinBy = 'lot' | 'address' | 'name' | 'link';

export function linkedTo(key: string, id: string, links: readonly AffordableLink[]): boolean {
  return links.some((l) => (l.a === key && l.b === id) || (l.b === key && l.a === id));
}

/** One of `found` a link names with the probe, else a throw naming them all. */
function decide(
  found: readonly Joinable[],
  probeKey: string,
  by: 'lot' | 'address',
  links: readonly AffordableLink[]
): { id: string; by: JoinBy } {
  const decided = found.filter((c) => linkedTo(probeKey, c.id, links));
  if (decided.length === 1) return { id: decided[0].id, by: 'link' };
  throw new BuildError(
    `${probeKey} joins ${found.map((c) => c.id).join(' and ')} by ${by}; add a link to decide`
  );
}

/**
 * The candidate sharing a lot, else the address key; null when neither matches. Where several
 * share the lot, the one of them at the probe's address is taken; where the address picks none of
 * them or several, or several share the address and none the lot, a link decides between them,
 * and with none this throws naming them.
 */
export function joinByKey(
  candidates: readonly Joinable[],
  probe: { key: string; lots: readonly string[]; address: string | null },
  links: readonly AffordableLink[]
): { id: string; by: JoinBy } | null {
  const lots = new Set(probe.lots);
  const byLot = candidates.filter((c) => c.lots.some((l) => lots.has(l)));
  const probeAddress = addressKey(probe.address);
  const atAddress = (cs: readonly Joinable[]): Joinable[] =>
    probeAddress === null ? [] : cs.filter((c) => addressKey(c.address) === probeAddress);
  if (byLot.length === 1) return { id: byLot[0].id, by: 'lot' };
  if (byLot.length > 1) {
    const there = atAddress(byLot);
    if (there.length === 1) return { id: there[0].id, by: 'address' };
    return decide(there.length > 1 ? there : byLot, probe.key, 'lot', links);
  }
  const byAddress = atAddress(candidates);
  if (byAddress.length === 1) return { id: byAddress[0].id, by: 'address' };
  if (byAddress.length > 1) return decide(byAddress, probe.key, 'address', links);
  return null;
}

/** The one candidate a link names with the probe; null with none, a throw with several. */
export function joinByLink(
  candidates: readonly Joinable[],
  key: string,
  links: readonly AffordableLink[]
): { id: string; by: JoinBy } | null {
  const byLink = candidates.filter((c) => linkedTo(key, c.id, links));
  if (byLink.length === 0) return null;
  if (byLink.length > 1) {
    throw new BuildError(
      `${key} is linked to ${byLink.map((c) => c.id).join(' and ')}; one link too many`
    );
  }
  return { id: byLink[0].id, by: 'link' };
}

/**
 * The candidate sharing a lot, else the address key (joinByKey), else a link naming probe.key and
 * a candidate id. Never a name: the one name rule is MOHCD's, in joinByName.
 */
export function joinTo(
  candidates: readonly Joinable[],
  probe: { key: string; lots: readonly string[]; address: string | null },
  links: readonly AffordableLink[]
): { id: string; by: JoinBy } | null {
  return joinByKey(candidates, probe, links) ?? joinByLink(candidates, probe.key, links);
}

/**
 * The City lists' projects by name: each name trimmed of spaces at its ends and otherwise as
 * printed, to the ids it is given. A project both lists carry under one id is one project.
 */
export function cityNames(
  projects: readonly { id: string; name: string }[]
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const p of projects) {
    const name = p.name.trim();
    if (name === '') continue;
    const ids = out.get(name) ?? new Set<string>();
    ids.add(p.id);
    out.set(name, ids);
  }
  return out;
}

/**
 * The one City project a MOHCD entry's printed name names: whole, trimmed at its ends, letter for
 * letter, where the City's two lists give that name to exactly one project; else null.
 */
export function joinByName(
  names: ReadonlyMap<string, Set<string>>,
  printed: string
): string | null {
  const ids = names.get(printed.trim());
  return ids !== undefined && ids.size === 1 ? [...ids][0] : null;
}
