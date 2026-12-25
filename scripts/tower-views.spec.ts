import proj4 from 'proj4';
import { describe, expect, it } from 'vitest';
import { readShapeFiles, TOWERS_DIR, type ShapeFile } from '../pipeline/lib/towers/shape';
import { renderTowersHtml, shapesNamed, towerHeightM, towerViews, zoomsNamed } from './tower-views';

const EPSG_7131 =
  '+proj=tmerc +lat_0=37.75 +lon_0=-122.45 +k=1.000007 +x_0=48000 +y_0=24000 +ellps=GRS80 +units=m +no_defs';

const files = [...readShapeFiles(TOWERS_DIR).values()].sort((a, b) =>
  a.lots[0].localeCompare(b.lots[0])
);
const eleven = files.slice(0, 11);
const [SUTRO, SALESFORCE] = ['2724003', '3720009'].map((lot) =>
  files.find((f) => f.lots[0] === lot)!
);

type TowerView = ReturnType<typeof towerViews>[number];

/**
 * CSS px down from the middle of an 800 px frame to a point over the view's centre, as a camera
 * 1.5 frames from that centre sees it. Infinity when the point is level with the camera or behind.
 */
function downFromMiddle(v: TowerView, heightM: number): number {
  const metresPerPx =
    (40_075_016.686 * Math.cos((v.center[1] * Math.PI) / 180)) / 512 / 2 ** v.zoom;
  const pitch = (v.pitch * Math.PI) / 180;
  const up = (heightM - (v.raiseM ?? 0)) / metresPerPx;
  const depth = 1200 - up * Math.cos(pitch);
  if (depth <= 0) return Infinity;
  return (v.paddingTop ?? 0) / 2 - (1200 * up * Math.sin(pitch)) / depth;
}

describe('towerViews', () => {
  const views = towerViews(eleven);

  it('gives each tower 20 views: five zooms, level and tilted, light and dark', () => {
    expect(views).toHaveLength(220);
    const own = towerViews([SUTRO]).map((v) => `${v.zoom} ${v.pitch} ${v.theme}`);
    const expected = ['light', 'dark'].flatMap((theme) =>
      [0, 60].flatMap((pitch) =>
        [13, 14.5, 15.5, 16.6, 18].map((zoom) => `${zoom} ${pitch} ${theme}`)
      )
    );
    expect(own).toEqual(expected);
  });

  it('takes other zooms, in the page as in the views', () => {
    const own = towerViews([SUTRO], [12.5, 14]);
    expect([...new Set(own.map((v) => v.zoom))]).toEqual([12.5, 14]);
    expect(own).toHaveLength(8);
    const html = renderTowersHtml('v1', [SUTRO], [12.5, 14]);
    expect(html.match(/<img /g)).toHaveLength(8);
    expect(html).toContain('zoom 12.5, tilted, dark');
  });

  it('gives every view its own id', () => {
    expect(new Set(views.map((v) => v.id)).size).toBe(views.length);
  });

  it('looks at the origin of the frame the tower is drawn in', () => {
    for (const [i, file] of eleven.entries())
      for (const { center } of views.slice(20 * i, 20 * (i + 1))) {
        const [x, y] = proj4('EPSG:4326', EPSG_7131, center);
        expect(Math.hypot(x - file.frame.origin[0], y - file.frame.origin[1])).toBeLessThan(0.01);
      }
  });

  it('has the top of every tower in the frame, before the camera', () => {
    for (const [i, file] of eleven.entries()) {
      const heightM = towerHeightM(file);
      for (const v of views.slice(20 * i, 20 * (i + 1)))
        expect(Math.abs(downFromMiddle(v, heightM)), v.id).toBeLessThanOrEqual(341);
    }
  });

  it('leaves the centre on the ground, the foot in the frame, wherever the whole tower fits', () => {
    const tilted = views.filter((v) => v.pitch > 0);
    for (const v of tilted.filter(({ zoom }) => zoom < 18)) {
      expect(v.raiseM, v.id).toBe(0);
      expect(downFromMiddle(v, 0), v.id).toBeLessThanOrEqual(341);
    }
    const close = towerViews([SALESFORCE]).filter((v) => v.zoom === 18);
    expect(close.map((v) => v.raiseM! > 100)).toEqual([true, true, true, true]);
  });
});

it('measures a tower to its top', () => {
  expect(towerHeightM(SUTRO)).toBeCloseTo(297.8, 1);
});

describe('shapesNamed', () => {
  const bids = (only?: string) => shapesNamed(files, only).map((f) => f.bid);

  it('gives every file, or those on the lots named, each once', () => {
    expect(bids()).toEqual(files.map((f) => f.bid));
    const both = [SUTRO, SALESFORCE].map((f) => f.lots[0]);
    const onBoth = files.filter((f) => f.lots.some((l) => both.includes(l))).map((f) => f.bid);
    expect(onBoth).toEqual(expect.arrayContaining([SUTRO.bid, SALESFORCE.bid]));
    expect(bids('3720009,2724003,3720009')).toEqual(onBoth);
    // A shape is found by any of its lots, with every other shape on that lot.
    const lot = files.find((f) => f.lots.length > 1)!.lots[1];
    const onLot = files.filter((f) => f.lots.includes(lot)).map((f) => f.bid);
    expect(bids(lot)).toEqual(onLot);
  });

  it('refuses a lot no file stands on', () => {
    expect(() => bids('2724003,0000000')).toThrow('0000000');
  });
});

it('reads --zooms, and refuses what is not a zoom', () => {
  expect(zoomsNamed()).toEqual([13, 14.5, 15.5, 16.6, 18]);
  expect(zoomsNamed('12.5,13,12.5')).toEqual([12.5, 13]);
  for (const bad of ['', '13,', 'near', '30']) expect(() => zoomsNamed(bad)).toThrow('--zooms');
});

it('the page has a row a tower, a picture a view', () => {
  const named: ShapeFile[] = [
    { ...SUTRO, name: { text: 'A & B', source: 'https://example.org' } },
    { ...SALESFORCE, name: undefined }
  ];
  const html = renderTowersHtml('v1', named);
  expect(html.match(/<tr class="tower">/g)).toHaveLength(2);
  expect(html.match(/<img /g)).toHaveLength(40);
  for (const { id } of towerViews(named)) expect(html).toContain(`src="${id}.png"`);
  expect(html).toContain('A &amp; B');
  expect(html).toContain(SALESFORCE.lots.join(', '));
});
