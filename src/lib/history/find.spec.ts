import { describe, expect, it } from 'vitest';
import { addressForm, addressIndex, findAddress } from './find';

const index = addressIndex(
  [
    '30 Van Ness Av',
    '1030 Van Ness Av',
    '230 07th St',
    '878 La Salle Av',
    '655 Brotherhood Wy'
  ].map((name, i) => ({ id: `p${i}`, name, bucket: 0, at: null, year: null, detail: null }))
);
const names = (q: string) => findAddress(index, q).map((p) => p.name);

describe('Find an address', () => {
  it('forgives case, long forms and leading zeros', () => {
    expect(addressForm('30 VAN NESS AVENUE')).toBe('30 van ness av');
    expect(addressForm('230 7th Street')).toBe('230 7th st');
    expect(names('30 van ness avenue')).toEqual(['30 Van Ness Av']);
    expect(names('230 7th street')).toEqual(['230 07th St']);
    expect(names('230 07th st')).toEqual(['230 07th St']);
    expect(names('brotherhood way')).toEqual(['655 Brotherhood Wy']);
  });

  it('matches from the start of a word, names that begin with it first', () => {
    expect(names('van ness')).toEqual(['30 Van Ness Av', '1030 Van Ness Av']);
    expect(names('30 van')).toEqual(['30 Van Ness Av']);
    expect(names('an ness')).toEqual([]);
    expect(names('  ')).toEqual([]);
    expect(names('878 la sal')).toEqual(['878 La Salle Av']);
  });
});
