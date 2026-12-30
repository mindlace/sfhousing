import { describe, expect, it } from 'vitest';
import { evidenceSchema } from '../lib/claim';
import type { LotRow, Outline } from './file';
import { lotFile, mapLot, mappingItem } from './map';

const row = (
  blklot: string,
  mapblklot: string,
  active: boolean,
  at?: [number, number]
): LotRow => ({ blklot, mapblklot, active, lon: at ? at[0] : null, lat: at ? at[1] : null });
const sq = (
  blklot: string,
  mapblklot: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Outline => ({
  blklot,
  mapblklot,
  bbox: [x0, y0, x1, y1],
  polygons: [[[x0, y0, x1, y0, x1, y1, x0, y1, x0, y0]]]
});

const f = lotFile(
  [
    row('0001001', '0001001', true),
    row('0002001', '0002001', true),
    row('3702392', '3702392', true),
    row('3702803', '3702392', true),
    row('0004002', '0001001', false, [5, 5]),
    row('0009009', '0009009', false, [1, 0.5]),
    row('0005005', '0005005', false, [0.5, 0.5]),
    row('0008008', '0008008', false, [50, 50]),
    row('0007007', '0007007', false),
    row('0123045', '0123045', true),
    row('0600004A', '', true),
    row('0006006', '', false),
    row('0011001', '0011001', false),
    row('0011002', '0011001', true),
    row('0012001', '0012001', false, [20.5, 20.5])
  ],
  [
    sq('0001001', '0001001', 0, 0, 1, 1),
    sq('0002002', '0002001', 1, 0, 2, 1),
    sq('0013001', '', 20, 20, 21, 21)
  ]
);

describe('mapLot', () => {
  it('maps an active lot to itself', () => {
    expect(mapLot('0001001', f)).toMatchObject({
      current: '0001001',
      how: 'active',
      rows: ['0001001'],
      restored: false
    });
  });

  it('maps a condominium sub-lot to the lot it stands on', () => {
    expect(mapLot('3702803', f)).toMatchObject({ current: '3702392', how: 'sub-lot' });
  });

  it('maps a retired lot whose base lot still stands to that lot', () => {
    expect(mapLot('0004002', f)).toMatchObject({ current: '0001001', how: 'retired-stated' });
  });

  it('maps a retired lot to the lot that holds its centre', () => {
    const m = mapLot('0005005', f);
    expect(m).toMatchObject({ current: '0001001', how: 'retired-inside' });
    expect(m.rows).toEqual(['0005005', '0001001']);
  });

  it('takes the smallest id when a centre is on the edge of two current lots', () => {
    expect(mapLot('0009009', f).current).toBe('0001001');
    expect(mapLot('0009009', f).how).toBe('retired-inside');
  });

  it('leaves a retired lot inside no outline, and an id the file does not hold, as themselves', () => {
    expect(mapLot('0008008', f)).toMatchObject({ current: '0008008', how: 'unmatched' });
    expect(mapLot('0007007', f)).toMatchObject({ current: '0007007', how: 'unmatched' });
    expect(mapLot('0000000', f)).toMatchObject({ current: '0000000', how: 'unmatched', rows: [] });
  });

  it('gives an active lot the file states no lot for as not mapped, and says so', () => {
    expect(mapLot('0600004A', f)).toEqual({
      raw: '0600004A',
      read: '0600004A',
      restored: false,
      current: '0600004A',
      how: 'unmatched',
      rows: ['0600004A'],
      noLotStated: true
    });
  });

  it('never maps a retired lot to the empty lot of such a row', () => {
    expect(mapLot('0006006', f)).toMatchObject({ current: '0006006', how: 'unmatched' });
  });

  it('maps a sub-lot of a retired lot as the file states, and says so', () => {
    expect(mapLot('0011002', f)).toEqual({
      raw: '0011002',
      read: '0011002',
      restored: false,
      current: '0011001',
      how: 'sub-lot',
      rows: ['0011002'],
      baseRetired: true
    });
    expect(mapLot('3702803', f).baseRetired).toBeUndefined();
  });

  it('passes over an outline that states no lot', () => {
    expect(mapLot('0012001', f)).toMatchObject({ current: '0012001', how: 'unmatched' });
  });

  it('restores a lost leading zero and keeps the text as written', () => {
    expect(mapLot('123045', f)).toMatchObject({ raw: '123045', read: '0123045', restored: true });
    expect(mapLot(' 123045 ', f).current).toBe('0123045');
  });

  it('does not put a zero in front of an id the file holds', () => {
    const g = lotFile([row('123045', '123045', true), row('0123045', '0123045', true)], []);
    expect(mapLot('123045', g)).toMatchObject({ read: '123045', restored: false });
  });

  it('reads the id upper-cased', () => {
    const g = lotFile([row('0001A01', '0001A01', true)], []);
    expect(mapLot('0001a01', g)).toMatchObject({ read: '0001A01', current: '0001A01' });
  });
});

describe('mappingItem', () => {
  it('names the claim and the lot rows it rests on, in the form', () => {
    const item = mappingItem(mapLot('0009009', f), 'datasf-permits-newcon#201910073782:link:lot');
    expect(evidenceSchema.safeParse(item).success).toBe(true);
    expect(item.from[0]).toBe('datasf-permits-newcon#201910073782:link:lot');
    expect(item.from).toContain('datasf-parcel-attrs#0009009:row');
    expect(item.rule).toEqual({ id: 'lots/retired-inside', version: 1 });
    expect(item).toMatchObject({
      id: 'lot#0009009',
      about: { type: 'lot', id: '0009009' },
      event: 'link',
      link: { type: 'lot', id: '0001001' },
      when: null,
      figures: {},
      values: { how: 'retired-inside' }
    });
  });

  it('records the read form when a zero was restored', () => {
    const item = mappingItem(mapLot('123045', f), 'c');
    expect(item.values).toEqual({ how: 'active', read: '0123045' });
    expect(evidenceSchema.safeParse(item).success).toBe(true);
  });
});
