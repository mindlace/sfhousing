// Whether a manifest and the lists of its two groups name the same files. Apart from
// `published.ts`, which the record check imports: this reads the map's settings, and the checks'
// key (`checksKey`) covers every file the checks import.
import { manifestFiles, type Manifest } from '../../src/lib/data/manifest';
import { FONT_STACKS } from '../config/map';
import { fontFolderUrl } from '../lib/content-address';
import type { GroupName } from './declare';
import type { GroupList } from './saved';

/**
 * Where the manifest and the lists of its groups do not name the same files by the same addresses,
 * a line a file. A manifest names the fonts by one pattern, the folder's: every file under
 * `fonts/`, the licence too, has to lie in it, and the listed ones have to give its hash, which
 * shows one that is not listed. The record check's files are in the list alone.
 */
export function listProblems(m: Manifest, lists: Record<GroupName, GroupList>): string[] {
  const listed = [...lists.simulation.files, ...lists.map.files];
  const urls = new Map(listed.map((f) => [f.name, f.url]));
  const stacks = Object.values(FONT_STACKS);
  const named = new Map(
    manifestFiles(m, { stacks, ranges: ['0-255'] }).map((f) => [f.name, f.url])
  );
  const glyphs = m.glyphs.replace('{fontstack}/{range}.pbf', '');
  const fontFolder = `${fontFolderUrl(listed)}/`;
  const twice = listed.filter((f, i) => listed.findIndex((g) => g.name === f.name) !== i);
  return [
    ...twice.map((f) => `${f.name}: both groups' lists have it`),
    ...[...named].flatMap(([name, url]) => {
      const own = urls.get(name);
      if (own === url) return [];
      const other = own === undefined ? "it is in neither group's list" : `its group's list ${own}`;
      return [`${name}: the manifest names ${url}, ${other}`];
    }),
    ...listed.flatMap(({ name, url }) => {
      if (named.has(name)) return [];
      const font = name.startsWith('fonts/') ? glyphs + name.slice('fonts/'.length) : null;
      if (font === url) return [];
      const other = font ? `the manifest's glyphs give ${font}` : 'the manifest does not name it';
      return [`${name}: its group's list names ${url}, ${other}`];
    }),
    ...(fontFolder === glyphs
      ? []
      : [
          `fonts/: the manifest names the folder ${glyphs}, the listed files make ${fontFolder}: ` +
            'a font or the licence is missing or is another'
        ])
  ].sort();
}
