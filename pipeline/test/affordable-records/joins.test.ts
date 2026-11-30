import { describe, expect, it } from 'vitest';
import { addressKey } from '../../lib/affordable-records/address';
import { joinTo, type Joinable } from '../../lib/affordable-records/join';

const cand = (id: string, lots: string[], address: string | null): Joinable => ({
  id,
  lots,
  address
});
const probe = (o: { lots?: string[]; address?: string | null } = {}) => ({
  key: 'state:CA-21-760',
  lots: o.lots ?? [],
  address: o.address ?? null
});

describe('addressKey', () => {
  it('abbreviates suffixes and keeps a number range whole', () => {
    expect(addressKey('1950 Mission Street')).toBe('1950 MISSION ST');
    expect(addressKey('1950 MISSION ST, San Francisco, CA 94103')).toBe('1950 MISSION ST');
    expect(addressKey('500-520 Turk Street')).toBe('500-520 TURK ST');
    expect(addressKey('10 Van Ness Avenue')).toBe('10 VAN NESS AVE');
    expect(addressKey(null)).toBeNull();
  });
});

describe('joinTo', () => {
  const cs = [
    cand('AFF:1', ['0161015'], '1 MAIN ST'),
    cand('AFF:2', ['3580004'], '1950 MISSION ST, San Francisco, CA 94103')
  ];
  it('joins by lot', () => {
    expect(joinTo(cs, probe({ lots: ['0161015'] }), [])).toEqual({ id: 'AFF:1', by: 'lot' });
  });
  it('joins by address when no lot matches', () => {
    expect(joinTo(cs, probe({ lots: ['9999999'], address: '1950 Mission Street' }), [])).toEqual({
      id: 'AFF:2',
      by: 'address'
    });
  });
  it('joins by the links file when neither does', () => {
    const links = [{ a: 'AFF:2', b: 'state:CA-21-760', reason: 'same building' }];
    expect(joinTo(cs, probe({ address: '7 Elsewhere St' }), links)).toEqual({
      id: 'AFF:2',
      by: 'link'
    });
  });
  it('never joins on a name alone', () => {
    expect(joinTo(cs, { ...probe({ lots: ['1111111'], address: '5 Other St' }) }, [])).toBeNull();
  });
  it('throws naming both candidates when two share the lot and no link decides', () => {
    const two = [cand('AFF:1', ['0161015'], null), cand('AFF:3', ['0161015'], null)];
    expect(() => joinTo(two, probe({ lots: ['0161015'] }), [])).toThrow(/AFF:1.*AFF:3/);
  });
  it('lets a link decide between two on the lot', () => {
    const two = [cand('AFF:1', ['0161015'], null), cand('AFF:3', ['0161015'], null)];
    const links = [{ a: 'state:CA-21-760', b: 'AFF:3', reason: 'r' }];
    expect(joinTo(two, probe({ lots: ['0161015'] }), links)).toEqual({ id: 'AFF:3', by: 'link' });
  });
});
