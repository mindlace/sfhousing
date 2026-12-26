import { afterAll, beforeAll, expect, it } from 'vitest';
import { BBOX } from '../config';
import { openDuck, type Duck } from '../lib/duck';
import { lngLatOf } from '../lib/fronts/place';

let db: Duck;
beforeAll(async () => {
  db = await openDuck();
});
afterAll(() => db.close());

it('puts a point of the city where the database does', async () => {
  const points = await db.all<{ x: number; y: number; lng: number; lat: number }>(`
    SELECT ST_X(p) AS x, ST_Y(p) AS y, lng, lat FROM (
      SELECT lng, lat, ST_Transform(ST_Point(lng, lat), 'EPSG:4326', 'EPSG:7131',
                                    always_xy := true) AS p
      FROM (SELECT ${BBOX.w} + (${BBOX.e - BBOX.w}) * i / 20.0 AS lng FROM range(21) r(i)),
           (SELECT ${BBOX.s} + (${BBOX.n - BBOX.s}) * j / 20.0 AS lat FROM range(21) s(j)))`);
  expect(points).toHaveLength(441);
  const off = points.map(({ x, y, lng, lat }) => {
    const [ownLng, ownLat] = lngLatOf([x, y]);
    // A degree is about 88 km along a parallel here, and 111 along a meridian.
    return Math.hypot((ownLng - lng) * 88_000, (ownLat - lat) * 111_000);
  });
  expect(Math.max(...off)).toBeLessThan(1e-4);
});
