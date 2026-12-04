import { normalisedAddress } from '../../project-records/supersede';

const SUFFIXES: readonly (readonly [RegExp, string])[] = [
  [/\bSTREET\b/g, 'ST'],
  [/\bAVENUE\b/g, 'AVE'],
  [/\bBOULEVARD\b/g, 'BLVD'],
  [/\bPLACE\b/g, 'PL'],
  [/\bDRIVE\b/g, 'DR']
];

/**
 * normalisedAddress, then STREET ST, AVENUE AVE, BOULEVARD BLVD, PLACE PL, DRIVE DR, and a
 * leading number range kept whole ('500-520 TURK ST').
 */
export function addressKey(address: string | null): string | null {
  const n = normalisedAddress(address);
  if (n === null) return null;
  return SUFFIXES.reduce((s, [re, to]) => s.replace(re, to), n);
}
