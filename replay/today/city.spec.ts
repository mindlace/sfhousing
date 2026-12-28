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
    expect(parcels.lotAreaM2[0]).toBeGreaterThan(0);
  });

  it('takes no height from the roll that no building has', () => {
    const start = startOf([lotOf('3512014', { stories: 963 })]);
    expect(cityOf(start, today, []).parcels.existingStories[at]).toBe(6);
  });
});
