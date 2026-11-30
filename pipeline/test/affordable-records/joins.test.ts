import { describe, expect, it } from 'vitest';
import { addressKey } from '../../lib/affordable-records/address';
import { cityNames, joinByName, joinTo, type Joinable } from '../../lib/affordable-records/join';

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

  // 2970 16th Street's award (CA-25-634) is on the lot of 2970 16th Street and 1979 Mission.
  const shared = [
    cand('AFF:2970', ['3553052'], '2970 16th Street'),
    cand('AFF:1979', ['3553052'], '1979 Mission Street')
  ];
  const award = (key: string, address: string | null) => ({
    key,
    lots: ['3553052'],
    address
  });
  it('takes the one of two on the lot at the probe address, with no link', () => {
    expect(joinTo(shared, award('state:CA-25-634', '2970 16TH ST'), [])).toEqual({
      id: 'AFF:2970',
      by: 'address'
    });
    // CA-26-598 (506 China Basin) on its own lot 8711029B, shared with another record.
    const china = [
      cand('AFF:506', ['8711029B'], '506 China Basin Street'),
      cand('AFF:OTHER', ['8711029B'], '9 Other Street')
    ];
    const at506 = '506 China Basin Street, San Francisco, CA 94158';
    expect(
      joinTo(china, { key: 'state:CA-26-598', lots: ['8711029B'], address: at506 }, [])
    ).toEqual({ id: 'AFF:506', by: 'address' });
  });
  it("gives the link's when neither of two on the lot is at the address, else throws naming both", () => {
    const links = [{ a: 'state:CA-25-634', b: 'AFF:1979', reason: 'r' }];
    expect(joinTo(shared, award('state:CA-25-634', '5 Elsewhere St'), links)).toEqual({
      id: 'AFF:1979',
      by: 'link'
    });
    expect(() => joinTo(shared, award('state:CA-25-634', '5 Elsewhere St'), [])).toThrow(
      /AFF:2970 and AFF:1979/
    );
    expect(() => joinTo(shared, award('state:CA-25-634', null), [])).toThrow(
      /AFF:2970 and AFF:1979/
    );
  });
  it("gives the link's when both on the lot are at the address, else throws naming both", () => {
    const both = [
      cand('AFF:1', ['0161015'], '1 Main St'),
      cand('AFF:3', ['0161015'], '1 Main Street')
    ];
    const p = { ...probe({ lots: ['0161015'], address: '1 Main St' }) };
    expect(() => joinTo(both, p, [])).toThrow(/AFF:1 and AFF:3/);
    const links = [{ a: 'state:CA-21-760', b: 'AFF:3', reason: 'r' }];
    expect(joinTo(both, p, links)).toEqual({ id: 'AFF:3', by: 'link' });
  });
  it("gives the link's when two share the address and none the lot, else throws naming both", () => {
    const two = [cand('AFF:1', [], '1 Main St'), cand('AFF:3', [], '1 Main Street')];
    const p = probe({ lots: ['9999999'], address: '1 Main St' });
    expect(() => joinTo(two, p, [])).toThrow(/AFF:1 and AFF:3/);
    const links = [{ a: 'AFF:1', b: 'state:CA-21-760', reason: 'r' }];
    expect(joinTo(two, p, links)).toEqual({ id: 'AFF:1', by: 'link' });
  });
});

describe('joinByName', () => {
  const names = cityNames([
    { id: 'AFF:P1', name: 'Transbay Block 4W (Family)' },
    { id: 'AFF:P1', name: ' Transbay Block 4W (Family) ' },
    { id: 'AFF:P2', name: 'Twin' },
    { id: 'AFF:D9', name: 'Twin' }
  ]);
  it('joins the one project a name is given to, trimmed at its ends', () => {
    expect(joinByName(names, 'Transbay Block 4W (Family)')).toBe('AFF:P1');
    expect(joinByName(names, '  Transbay Block 4W (Family)')).toBe('AFF:P1');
  });
  it('joins none where the lists give the name to two projects', () => {
    expect(joinByName(names, 'Twin')).toBeNull();
  });
  it('joins none on a name that differs by case or inner spacing', () => {
    expect(joinByName(names, 'transbay block 4w (family)')).toBeNull();
    expect(joinByName(names, 'Transbay Block  4W (Family)')).toBeNull();
    expect(joinByName(names, 'Transbay Block 4W')).toBeNull();
  });
});
