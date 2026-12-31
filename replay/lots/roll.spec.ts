import { describe, expect, it } from 'vitest';
import { lastSales, rollRows, tallyRoll, type RawRoll } from './roll';

function row(parcel_number: string, o: Partial<RawRoll> = {}): RawRoll {
  return {
    closed_roll_year: '2007',
    parcel_number,
    use_code: 'SRES',
    property_class_code: 'D',
    year_property_built: '1925',
    number_of_stories: '2.0',
    number_of_units: '1.0',
    property_area: '1000.0',
    assessed_improvement_value: '5000.0',
    lot_area: '2500.0',
    current_sales_date: undefined,
    ...o
  };
}

const of = (rows: RawRoll[], landLotOf = new Map<string, string>()) =>
  rollRows(tallyRoll([rows], landLotOf, () => true).rolls.get(2007)!);

describe('the roll', () => {
  it('sums a land lot over its condominium parcels', () => {
    const landLotOf = new Map([
      ['0001101', '0001001'],
      ['0001102', '0001001']
    ]);
    expect(
      of(
        [
          row('0001101', { lot_area: '0.0', year_property_built: '1960' }),
          row('0001102', { number_of_stories: '4.0', lot_area: '3000.0' })
        ],
        landLotOf
      )
    ).toEqual([
      {
        lot: '0001001',
        homes: 2,
        use: 'housing',
        code: 'SRES',
        stories: 4,
        floorAreaSqft: 2000,
        yearBuilt: 1925,
        lotAreaSqft: 3000
      }
    ]);
  });

  it('reads a parking lot with no homes as vacant or parking', () => {
    const parking = {
      use_code: 'COMM',
      property_class_code: 'PL',
      number_of_units: '0.0',
      number_of_stories: '0.0',
      year_property_built: undefined
    };
    expect(of([row('0001001', parking)])).toMatchObject([
      { homes: 0, use: 'vacant-or-parking', stories: null, yearBuilt: null }
    ]);
  });

  it('reads a lot with nothing on it as vacant, and the rest by homes and then use', () => {
    const none = { number_of_units: '0.0', property_class_code: 'X' };
    const rows = of([
      row('0001001', { ...none, property_area: '0.0', assessed_improvement_value: '0.0' }),
      row('0001002', { ...none, use_code: 'MRES' }),
      row('0001003', { ...none, use_code: 'COMO' }),
      row('0001004', { ...none, use_code: 'IND' }),
      row('0001005', { ...none, use_code: 'GOVT' }),
      row('0001006', { ...none, use_code: 'MISC' }),
      row('0001007', { use_code: 'COMM', property_class_code: 'V' })
    ]);
    expect(rows.map((r) => r.use)).toEqual([
      'vacant-or-parking',
      'housing',
      'commercial',
      'industrial',
      'government',
      'other',
      'housing'
    ]);
  });

  it('takes the use and the code of the parcel with the most floor area', () => {
    const none = { number_of_units: '0.0', property_class_code: 'X' };
    const landLotOf = new Map([['0001002', '0001001']]);
    const rows = of(
      [
        row('0001001', { ...none, use_code: 'IND' }),
        row('0001002', { ...none, use_code: 'COMO', property_area: '9000.0' })
      ],
      landLotOf
    );
    expect(rows).toMatchObject([{ use: 'commercial', code: 'COMO' }]);
  });

  it('keeps each year apart, only what is asked for, and counts parcels with no file', () => {
    const got = tallyRoll(
      [[row('0001001'), row('0001002')], [row('0001001', { closed_roll_year: '2015' })]],
      new Map([['0001002', '0001002']]),
      (_year, lot) => lot === '0001001'
    );
    expect([...got.rolls.keys()]).toEqual([2007, 2015]);
    expect(rollRows(got.rolls.get(2007)!)).toHaveLength(1);
    expect(got.unmatched).toBe(2);
  });
});

/** A parcel of the roll of `roll` whose latest sale was on `day`. */
const sold = (parcel: string, day: string, roll = '2007') =>
  row(parcel, { closed_roll_year: roll, current_sales_date: `${day}T00:00:00.000` });

describe('the last sale before a day', () => {
  const landLotOf = new Map([
    ['0001101', '0001001'],
    ['0001102', '0001001']
  ]);
  const of = (rows: RawRoll[]) => lastSales([rows], landLotOf, 2007, '2005-01-01');

  it('gives the last sale before the day, over the parcels of a lot', () => {
    expect(of([sold('0001101', '1999-02-01'), sold('0001102', '2003-07-30')])).toEqual(
      new Map([['0001001', '2003-07-30']])
    );
    expect(of([sold('0001101', '2003-07-30'), sold('0001102', '1999-02-01')])).toEqual(
      new Map([['0001001', '2003-07-30']])
    );
  });

  it('says nothing of a parcel sold again after the day', () => {
    expect(of([sold('0001101', '2006-03-01')])).toEqual(new Map());
    expect(of([sold('0001101', '2005-01-01')])).toEqual(new Map());
  });

  it('gives an earlier day than the last sale of a lot with a parcel sold again', () => {
    expect(of([sold('0001101', '1999-02-01'), sold('0001102', '2006-03-01')])).toEqual(
      new Map([['0001001', '1999-02-01']])
    );
  });

  it('reads only the roll asked for', () => {
    expect(of([sold('0001101', '2003-07-30', '2012')])).toEqual(new Map());
    expect(of([sold('0001101', '1999-02-01'), sold('0001101', '2004-05-05', '2012')])).toEqual(
      new Map([['0001001', '1999-02-01']])
    );
  });

  it('knows nothing of a parcel with no sale day, and takes one with no file as its lot', () => {
    expect(of([row('0001101'), sold('0009001', '2001-01-02')])).toEqual(
      new Map([['0009001', '2001-01-02']])
    );
  });
});
