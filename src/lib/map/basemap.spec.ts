import { layers, namedFlavor } from '@protomaps/basemaps';
import { describe, expect, it } from 'vitest';
import { basemapLayers, LC_CLONE_SUFFIX } from './basemap';

const FLAVORS = ['light', 'dark', 'white', 'grayscale', 'black'];
const MOVED = 'landuse_pedestrian';

describe('basemapLayers', () => {
  for (const name of FLAVORS)
    for (const splitRoads of [false, true])
      it(`paints pedestrian areas under the water: ${name}, split roads ${splitRoads}`, () => {
        const ids = basemapLayers(namedFlavor(name), splitRoads).map((l) => l.id);
        expect(ids.indexOf(MOVED)).toBeGreaterThan(0);
        expect(ids.indexOf(MOVED)).toBe(ids.indexOf('water') - 1);
        expect(ids.indexOf('landuse_pier')).toBeGreaterThan(ids.indexOf('water'));

        // every other layer but the house numbers, in the package's own order
        const theirs = layers('protomaps', namedFlavor(name), { lang: 'en' })
          .filter((l) => !('layout' in l && l.layout && 'icon-image' in l.layout))
          .map((l) => l.id)
          .filter((id) => !['pois', 'buildings', 'address_label', MOVED].includes(id));
        const others = ids.filter((id) => id !== MOVED);
        expect(others.filter((id) => !id.endsWith(LC_CLONE_SUFFIX))).toEqual(theirs);
        const clones = others.filter((id) => id.endsWith(LC_CLONE_SUFFIX));
        const roads = theirs.filter((id) => id.startsWith('roads_'));
        expect(clones).toEqual(splitRoads ? roads.map((id) => id + LC_CLONE_SUFFIX) : []);
        expect(new Set(ids).size).toBe(ids.length);
      });
});
