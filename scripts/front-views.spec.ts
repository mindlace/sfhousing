import { describe, expect, it } from 'vitest';
import {
  changeViews,
  detailViews,
  FRONT_DETAILS,
  FRONT_STREETS,
  frontViews,
  jumpLine,
  optionsOf,
  READ_BLOCKS,
  renderFrontsHtml,
  streetsNamed,
  type FrontView
} from './front-views';

const NAMES = [
  'Waller',
  'Palm Avenue',
  'Grove',
  '11th Avenue',
  '16th Avenue',
  'Buena Vista Terrace',
  'Castro',
  'Lunado Way',
  'Orizaba',
  'Thrift',
  'Marina, block 0928',
  'Marina, block 1138'
];

const count = (html: string, what: RegExp): number => html.match(what)?.length ?? 0;

describe('FRONT_STREETS', () => {
  it('names the twelve streets, each with its assessor blocks and a place in the city', () => {
    expect(FRONT_STREETS.map((s) => s.name)).toEqual(NAMES);
    for (const { name, center, blocks } of [...FRONT_STREETS, ...READ_BLOCKS]) {
      expect(blocks.length, name).toBeGreaterThan(0);
      for (const block of blocks) expect(block).toMatch(/^\d{4}$/);
      expect(center[0], name).toBeGreaterThan(-122.52);
      expect(center[0], name).toBeLessThan(-122.35);
      expect(center[1], name).toBeGreaterThan(37.7);
      expect(center[1], name).toBeLessThan(37.82);
    }
  });
});

describe('frontViews', () => {
  const views = frontViews(FRONT_STREETS);

  it('gives 144 views: twelve streets, two themes, three zooms, read and guessed', () => {
    expect(views).toHaveLength(144);
    const own = views.filter((v) => v.street === 'Waller');
    expect(own.map((v) => `${v.theme} ${v.zoom} ${v.side}`)).toEqual(
      ['light', 'dark'].flatMap((theme) =>
        [15.5, 17, 18].flatMap((zoom) => ['read', 'guessed'].map((s) => `${theme} ${zoom} ${s}`))
      )
    );
  });

  it('tilts every view by 60 degrees and turns it to the fronts', () => {
    const bearings = new Map(FRONT_STREETS.map((s) => [s.name, s.bearing]));
    for (const v of views) {
      expect(v.pitch).toBe(60);
      expect(v.bearing, v.id).toBe(bearings.get(v.street));
    }
  });

  it('holds the camera still between the read view and the guessed one', () => {
    const camera = ({ center, zoom, pitch, bearing }: FrontView) =>
      JSON.stringify({ center, zoom, pitch, bearing });
    for (let i = 0; i < views.length; i += 2) {
      expect([views[i].side, views[i + 1].side]).toEqual(['read', 'guessed']);
      expect(camera(views[i])).toBe(camera(views[i + 1]));
    }
  });

  it('gives each view a file of its own', () => {
    const all = [...views, ...changeViews(FRONT_STREETS), ...frontViews(READ_BLOCKS)];
    expect(new Set(all.map((v) => v.id)).size).toBe(all.length);
    for (const { id } of all) expect(id).toMatch(/^[a-z0-9.-]+$/);
  });
});

it('has a pair a street for the change between tiles: zoom 14.4 and 15.1, as read, light', () => {
  const views = changeViews(FRONT_STREETS);
  expect(views).toHaveLength(24);
  expect(views.slice(0, 2).map((v) => v.zoom)).toEqual([14.4, 15.1]);
  expect(new Set(views.map((v) => `${v.side} ${v.theme}`))).toEqual(new Set(['read light']));
});

describe('detailViews', () => {
  const views = detailViews(FRONT_DETAILS);

  it('sees each named point as near as the map goes, as read', () => {
    expect(views).toHaveLength(FRONT_DETAILS.length);
    expect(new Set(views.map((v) => `${v.zoom} ${v.pitch} ${v.side}`))).toEqual(
      new Set(['18 60 read'])
    );
    expect(new Set(views.map((v) => v.id)).size).toBe(views.length);
    expect(new Set(views.map((v) => v.theme))).toEqual(new Set(['light', 'dark']));
    for (const { id } of views) expect(id).toMatch(/^detail-[a-z0-9-]+$/);
  });

  it('is a part of the page, each picture cut to its middle, with its line', () => {
    const html = renderFrontsHtml('r', 'g', []);
    expect(count(html, /<figure/g)).toBe(FRONT_DETAILS.length);
    for (const v of views) {
      expect(html).toContain(`src="${v.id}.png"`);
      expect(html).toContain(jumpLine(v));
    }
  });
});

it('writes the line that opens a view', () => {
  expect(jumpLine({ center: [-122.4339, 37.7705], zoom: 17, pitch: 60, bearing: 171 })).toBe(
    '__sfhMap.map.jumpTo({ center: [-122.4339, 37.7705], zoom: 17, pitch: 60, bearing: 171 })'
  );
});

describe('streetsNamed', () => {
  it('gives every street, or those named, whatever their case', () => {
    expect(streetsNamed()).toEqual([...FRONT_STREETS, ...READ_BLOCKS]);
    expect(streetsNamed('castro,Waller').map((s) => s.name)).toEqual(['Waller', 'Castro']);
    expect(streetsNamed('0928, 1558').map((s) => s.name)).toEqual([
      'Marina, block 0928',
      '16th Avenue, block 1558'
    ]);
  });

  it('refuses a name it does not know', () => {
    expect(() => streetsNamed('Waller,Lombard')).toThrow('Lombard');
  });
});

describe('optionsOf', () => {
  it('reads the two versions, the folder and the streets', () => {
    expect(optionsOf(['a', 'b', '--out', 'd'])).toEqual({ read: 'a', guessed: 'b', out: 'd' });
    expect(optionsOf(['a', 'b', '--out', 'd', '--only', 'castro'])).toMatchObject({
      only: 'castro'
    });
  });

  it('is none for a line it cannot run, an --only with no street among them', () => {
    for (const line of ['a b', 'a --out d', '--out d a b', 'a b --out', 'a b --out d --only'])
      expect(optionsOf(line.split(' ')), line).toBeNull();
    expect(optionsOf(['a', 'b', '--only', '--out', 'd'])).toBeNull();
  });
});

describe('renderFrontsHtml', () => {
  const html = renderFrontsHtml('2026-01-01-read', '2026-01-01-guess', FRONT_STREETS);

  it('has a part a street, and a row a view with read beside guessed and its line', () => {
    expect(count(html, /<section class="street"/g)).toBe(12);
    expect(count(html, /<tr class="pair"/g)).toBe(12 * 6);
    expect(count(html, /<tr class="change"/g)).toBe(12);
    expect(count(html, /<img /g)).toBe(144 + 24 + FRONT_DETAILS.length);
    for (const v of [...frontViews(FRONT_STREETS), ...changeViews(FRONT_STREETS)]) {
      expect(html).toContain(`src="${v.id}.png"`);
      expect(html).toContain(jumpLine(v));
    }
    const row = html.split('<tr class="pair"')[1];
    expect(row.indexOf('-read.png')).toBeLessThan(row.indexOf('-guessed.png'));
  });

  it('leaves out a street and a named point with a picture that was never taken', () => {
    const missing = [
      frontViews(FRONT_STREETS.slice(0, 1))[3].id,
      changeViews(FRONT_STREETS.slice(1, 2))[0].id,
      detailViews(FRONT_DETAILS)[2].id
    ];
    const some = renderFrontsHtml('r', 'g', FRONT_STREETS, (id) => !missing.includes(id));
    expect(count(some, /<section class="street"/g)).toBe(FRONT_STREETS.length - 2);
    expect(count(some, /<a href="#/g)).toBe(FRONT_STREETS.length - 2 + 1);
    expect(count(some, /<figure/g)).toBe(FRONT_DETAILS.length - 1);
    for (const id of missing) expect(some).not.toContain(id);
    const none = renderFrontsHtml('r', 'g', FRONT_STREETS, () => false);
    expect(none).not.toMatch(/<img|<section|<a /);
  });

  it('says which dataset is which and how many of the houses were read', () => {
    expect(html).toContain('2026-01-01-read');
    expect(html).toContain('2026-01-01-guess');
    expect(html).toContain('21 of 23 houses');
    expect(html).toContain('None of the 23 houses');
  });
});
