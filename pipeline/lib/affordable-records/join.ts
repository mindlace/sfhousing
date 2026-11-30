import type { AffordableLink } from '../../enrichment/affordable-links-schema';
import { BuildError } from '../build-error';
import { addressKey } from './address';

export interface Joinable {
  id: string;
  lots: readonly string[];
  address: string | null;
}
export type JoinBy = 'lot' | 'address' | 'link';

function linkedTo(key: string, id: string, links: readonly AffordableLink[]): boolean {
  return links.some((l) => (l.a === key && l.b === id) || (l.b === key && l.a === id));
}

/**
 * The candidate sharing a lot, else the address key, else a link naming probe.key and a
 * candidate id. Never a name. Two candidates on the first key that matches throw, naming both,
 * unless a link decides between them.
 */
export function joinTo(
  candidates: readonly Joinable[],
  probe: { key: string; lots: readonly string[]; address: string | null },
  links: readonly AffordableLink[]
): { id: string; by: JoinBy } | null {
  const lots = new Set(probe.lots);
  const byLot = candidates.filter((c) => c.lots.some((l) => lots.has(l)));
  const probeAddress = addressKey(probe.address);
  const byAddress =
    probeAddress === null ? [] : candidates.filter((c) => addressKey(c.address) === probeAddress);
  for (const [by, found] of [
    ['lot', byLot],
    ['address', byAddress]
  ] as const) {
    if (found.length === 0) continue;
    if (found.length === 1) return { id: found[0].id, by };
    const decided = found.filter((c) => linkedTo(probe.key, c.id, links));
    if (decided.length === 1) return { id: decided[0].id, by: 'link' };
    throw new BuildError(
      `${probe.key} joins ${found.map((c) => c.id).join(' and ')} by ${by}; add a link to decide`
    );
  }
  const byLink = candidates.filter((c) => linkedTo(probe.key, c.id, links));
  if (byLink.length === 0) return null;
  if (byLink.length > 1) {
    throw new BuildError(
      `${probe.key} is linked to ${byLink.map((c) => c.id).join(' and ')}; one link too many`
    );
  }
  return { id: byLink[0].id, by: 'link' };
}
