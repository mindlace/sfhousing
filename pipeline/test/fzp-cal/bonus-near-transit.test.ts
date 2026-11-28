// Major transit stops and the lots within half a mile of one (bonus-fit spec, lots near a major
// transit stop).
import { describe, expect, it } from 'vitest';
import { encodeLotSet, majorStopPoints, nearTransitBits } from '../../lib/fzp-cal/bonus';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import type { ModeId, Pattern, TransitNetwork } from '../../../src/lib/data/transit';
import { LAT0, LNG0, M_PER_DEG_LNG } from '../../../src/lib/plan/geometry';

/** Row i east of the origin by metres[i]. */
function lotsAt(metres: number[]): ScenarioParcels {
  const labelPoint = new Float64Array(2 * metres.length);
  metres.forEach((m, i) => {
    labelPoint[2 * i] = LNG0 + m / M_PER_DEG_LNG;
    labelPoint[2 * i + 1] = LAT0;
  });
  return { count: metres.length, labelPoint } as unknown as ScenarioParcels;
}

function pattern(
  mode: ModeId,
  operatorId: string,
  routeId: string,
  stops: [number, number][]
): Pattern {
  return {
    id: `${operatorId}:${routeId}:${mode}`,
    operatorId,
    routeId,
    routeName: routeId,
    mode,
    direction: 0,
    vehicle: 'v',
    cars: 1,
    stops: stops.map(([stop, tph]) => ({ stop, tph, tpd: tph * 18 }))
  };
}

const bus = (operatorId: string, routeId: string, tph: number): Pattern =>
  pattern('bus', operatorId, routeId, [[0, tph]]);

/** Stop 0 at the origin, stop 1 ten kilometres north of it. */
function network(patterns: Pattern[]): TransitNetwork {
  return {
    peak: { start: '07:00', end: '09:00' },
    operators: [],
    vehicles: { v: { label: 'v', seats: null, capacity: 60 } },
    stops: [
      { id: 's:0', name: 'zero', lngLat: [LNG0, LAT0], stationId: null, placeId: 's:0' },
      { id: 's:1', name: 'one', lngLat: [LNG0, LAT0 + 0.09], stationId: null, placeId: 's:1' }
    ],
    patterns
  };
}

/** The rows a base64 bit set holds: row i in bit (i mod 8) of byte floor(i ÷ 8). */
function rowsOf(s: string): number[] {
  const bytes = Buffer.from(s, 'base64');
  const rows: number[] = [];
  for (let i = 0; i < bytes.length * 8; i++) if ((bytes[i >> 3] >> (i & 7)) & 1) rows.push(i);
  return rows;
}

describe('near-transit lots', () => {
  it('a lot 800 metres from a metro stop is in the set and one 810 metres away is not', () => {
    const net = network([pattern('light-rail', 'metro', 'K', [[0, 4]])]);
    expect(rowsOf(encodeLotSet(nearTransitBits(net, lotsAt([800, 810]), 20)))).toEqual([0]);
  });
  it('two bus routes at three trips an hour each make a major stop at 20 minutes', () =>
    expect(majorStopPoints(network([bus('muni', '1', 3), bus('muni', '2', 3)]), 20)).toHaveLength(
      1
    ));
  it('two bus routes at two trips an hour each do not', () =>
    expect(majorStopPoints(network([bus('muni', '1', 2), bus('muni', '2', 2)]), 20)).toHaveLength(
      0
    ));
  it('one bus route at eight trips an hour does not', () =>
    expect(majorStopPoints(network([bus('muni', '1', 8)]), 20)).toHaveLength(0));
  it('a stop on a streetcar pattern counts, and one on a cable car pattern', () => {
    expect(
      majorStopPoints(network([pattern('streetcar', 'muni', 'F', [[0, 1]])]), 20)
    ).toHaveLength(1);
    expect(
      majorStopPoints(network([pattern('cable-car', 'muni', 'PH', [[0, 1]])]), 20)
    ).toHaveLength(1);
  });
  it('the interval is the argument: at 30 minutes two routes at two trips count', () =>
    expect(majorStopPoints(network([bus('muni', '1', 2), bus('muni', '2', 2)]), 30)).toHaveLength(
      1
    ));
  // review focus 3
  it('two patterns of one route at two trips an hour each are one route at four', () => {
    expect(
      majorStopPoints(network([bus('muni', '1', 2), bus('muni', '1', 2), bus('muni', '2', 3)]), 20)
    ).toHaveLength(1);
    expect(majorStopPoints(network([bus('muni', '1', 2), bus('muni', '1', 2)]), 20)).toHaveLength(
      0
    );
  });
  it('routes are told apart by operator as well as route', () =>
    expect(majorStopPoints(network([bus('muni', '1', 3), bus('ac', '1', 3)]), 20)).toHaveLength(1));
  it('each major stop once, as [lng, lat], in stop order', () =>
    expect(
      majorStopPoints(
        network([
          pattern('light-rail', 'muni', 'N', [
            [1, 4],
            [0, 4]
          ]),
          pattern('heavy-rail', 'bart', 'Y', [[0, 4]])
        ]),
        20
      )
    ).toEqual([
      [LNG0, LAT0],
      [LNG0, LAT0 + 0.09]
    ]));
  it('no network gives an empty set of ceil(count ÷ 8) bytes', () => {
    const bits = nearTransitBits(null, lotsAt(Array(20).fill(0)), 20);
    expect(bits).toHaveLength(3);
    expect([...bits].every((b) => b === 0)).toBe(true);
  });
  it('the bit set decodes to the same lots', () => {
    expect(encodeLotSet(Uint8Array.of(0b10000001, 0b00100001))).toBe('gSE=');
    expect(rowsOf('gSE=')).toEqual([0, 7, 8, 13]);
    const metres = Array.from({ length: 20 }, (_, i) => ([0, 7, 8, 13].includes(i) ? 100 : 5000));
    const net = network([pattern('light-rail', 'muni', 'N', [[0, 4]])]);
    expect(rowsOf(encodeLotSet(nearTransitBits(net, lotsAt(metres), 20)))).toEqual([0, 7, 8, 13]);
  });
  // review focus 5
  it('the encoding of 160,000 lots is 20,000 bytes in 26,668 characters, no whitespace', () => {
    const s = encodeLotSet(new Uint8Array(20000));
    expect(s).toHaveLength(26668);
    expect(s).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});
