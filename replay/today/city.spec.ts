import { beforeAll, describe, expect, it } from 'vitest';
import type { ScenarioParcels } from '../../src/lib/data/scenario-codec';
import type { LotChange } from '../lots/facts';
import { cityOf } from './city';
import { emptyLot, lotOf, miniCity, startOf } from './mini';

const COMBINED: LotChange = {
  day: '2012-05-01',
  dropped: ['3512901', '3512902'],
  added: ['3512014'],
  combined: true
};

describe('the start on the lots of today', () => {
  let today: ScenarioParcels;
  let at: number;
  beforeAll(async () => {
    ({ parcels: today } = (await miniCity()).today);
    // 40 homes built in 2015.
    at = today.index.get('3512014')!;
  });

  it('gives a lot combined since 2005 the homes of the lots it came from', () => {
    const start = startOf([
      lotOf('3512901', { homes: 3, stories: 2, yearBuilt: 1925, floorAreaSqft: 3000 }),
      lotOf('3512902', { homes: 1, stories: 3, yearBuilt: 1908, floorAreaSqft: 1000 })
    ]);
    const { parcels, changed } = cityOf(start, today, [COMBINED]);
    expect(changed).toContain(at);
    expect({
      homes: parcels.existingUnits[at],
      stories: parcels.existingStories[at],
      year: parcels.yearBuilt[at],
      floor: parcels.existingFloorAreaM2[at],
      area: parcels.lotAreaM2[at],
      rent: parcels.rentControlLikely[at]
    }).toEqual({ homes: 4, stories: 3, year: 1908, floor: 372, area: 465, rent: 1 });
  });

  it("writes nothing to the dataset's own arrays", () => {
    const before = structuredClone(today);
    cityOf(startOf([emptyLot('3512901'), emptyLot('3512902')]), today, [COMBINED]);
    expect(today).toEqual(before);
  });

  it('leaves today where the start does not know, and says on how many lots', () => {
    const start = startOf([
      lotOf('3512014', { homes: null, stories: null, yearBuilt: null, floorAreaSqft: null })
    ]);
    const { parcels, notes } = cityOf(start, today, []);
    expect(parcels.existingUnits[at]).toBe(40);
    expect(parcels.existingStories[at]).toBe(6);
    expect(parcels.yearBuilt[at]).toBe(2015);
    expect(notes[0]).toContain(
      'homes on 1, floor area on 1, stories on 1, year built on 1, of 25. On 1 of them the homes ' +
        'are of a building put up since: 40 homes'
    );
    expect(notes[1]).toMatch(/^24 lots came from no lot/);
  });

  it('does not know the homes of a site when those of one of its lots are not known', () => {
    const start = startOf([lotOf('3512901', { homes: null }), lotOf('3512902')]);
    expect(cityOf(start, today, [COMBINED]).parcels.existingUnits[at]).toBe(40);
  });

  it('knows that nothing stood on a vacant lot', () => {
    const start = startOf([emptyLot('3512901'), emptyLot('3512902')]);
    const { parcels } = cityOf(start, today, [COMBINED]);
    expect({
      homes: parcels.existingUnits[at],
      stories: parcels.existingStories[at],
      year: parcels.yearBuilt[at],
      floor: parcels.existingFloorAreaM2[at],
      worth: parcels.improvementShare[at],
      vacant: parcels.landUseClass[at]
    }).toEqual({ homes: 0, stories: 0, year: 0, floor: 0, worth: 0, vacant: 4 });
  });

  it('shares the homes of a lot parted since, so that none counts twice', () => {
    const [a, b] = [today.id[0], today.id[1]];
    const start = startOf([lotOf('0026099', { homes: 7 })]);
    const parted = { day: '2010-01-01', dropped: ['0026099'], added: [a, b], combined: false };
    const { parcels, rowsOn } = cityOf(start, today, [parted]);
    expect(rowsOn.get('0026099')).toEqual([0, 1]);
    expect(parcels.existingUnits[0] + parcels.existingUnits[1]).toBe(7);
  });

  it('shares the area of a parted lot only when its parts make up the whole', () => {
    const [a, b] = [today.id[0], today.id[1]];
    const parted = { day: '2010-01-01', dropped: ['0026099'], added: [a, b], combined: false };
    const own = [today.lotAreaM2[0], today.lotAreaM2[1]];
    const areas = (m2: number) => {
      const start = startOf([lotOf('0026099', { lotAreaSqft: m2 / 0.09290304 })]);
      const { parcels } = cityOf(start, today, [parted]);
      return [parcels.lotAreaM2[0], parcels.lotAreaM2[1]];
    };
    const whole = own[0] + own[1];
    const shared = areas(whole * 1.05);
    expect(shared[0] + shared[1]).toBeCloseTo(whole * 1.05, -1);
    expect(shared).not.toEqual(own);
    // Two lots of today on the same ground, and one of which a part became a street.
    expect(areas(whole / 2)).toEqual(own);
    expect(areas(whole * 1.5)).toEqual(own);
  });

  it('does not know a lot area too small to build on', () => {
    const start = startOf([lotOf('3512014', { lotAreaSqft: 1 })]);
    expect(cityOf(start, today, []).parcels.lotAreaM2[at]).toBe(today.lotAreaM2[at]);
  });
});
