import { beforeAll, describe, expect, it } from 'vitest';
import { encodeOptionPayload } from '../../src/lib/data/option-table';
import { cityOf, type City } from './city';
import { emptyLot, miniCity, startOf } from './mini';
import { optionsFor, optionsOfRow, withEligible, withHostable } from './options';

describe('the buildings a lot could have had', () => {
  let mini: Awaited<ReturnType<typeof miniCity>>;
  let city: City;
  let at: number;
  beforeAll(async () => {
    mini = await miniCity();
    city = cityOf(startOf([emptyLot('3512014')]), mini.today.parcels, []);
    at = city.parcels.index.get('3512014')!;
  });
  const made = () => optionsFor(city.changed, city.parcels, mini.today.options, mini.records);

  it('offers a lot built since 2005 the buildings it could have had then', () => {
    expect(optionsOfRow(mini.today.options, at)).toEqual([]);
    const homes = optionsOfRow(made(), at).map((o) => o.homes);
    expect(Math.min(...homes)).toBeLessThanOrEqual(40);
  });

  it('leaves the options of an unchanged lot byte for byte', () => {
    const { options } = mini.today;
    expect(city.changed).toEqual([at]);
    const other = city.parcels.id.map((_, i) => i).filter((i) => i !== at);
    expect(other.map((i) => optionsOfRow(made(), i))).toEqual(
      other.map((i) => optionsOfRow(options, i))
    );
    const same = optionsFor([], city.parcels, options, mini.records);
    expect(encodeOptionPayload(same)).toEqual(encodeOptionPayload(options));
  });

  it('makes again the options the build made, from the same lot', () => {
    // The table's own rows are the build's: every row made again gives them back.
    const { parcels, options } = mini.today;
    const all = parcels.id.map((_, i) => i);
    expect(encodeOptionPayload(optionsFor(all, parcels, options, mini.records))).toEqual(
      encodeOptionPayload(options)
    );
  });

  it('works out again which lots can take a building, as the build does', () => {
    const { parcels, options } = mini.today;
    const all = parcels.id.map((_, i) => i);
    const again = withHostable(withEligible(parcels, all, mini.records), options, all);
    expect(again.eligible).toEqual(parcels.eligible);
    expect(again.hostable).toEqual(parcels.hostable);
    expect(again.hostableBase).toEqual(parcels.hostableBase);

    expect(parcels.hostableBase[at]).toBe(0);
    expect(withHostable(city.parcels, made(), city.changed).hostableBase[at]).toBe(1);
  });
});
