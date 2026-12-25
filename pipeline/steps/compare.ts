// `build --fresh --compare`: the files of a build from nothing beside those a group was saved or
// published with, or those of a published version.
import { DATASET_VERSION_RE } from '../../src/lib/data/dataset-version';
import {
  manifestFiles,
  manifestUrl,
  parseManifest,
  type Manifest
} from '../../src/lib/data/manifest';
import { FONT_STACKS } from '../config/map';
import type { GroupName } from '../groups/declare';
import { publishedJson, publishedList, type Site } from '../groups/published';
import { DamagedGroupError, savedGroup, type GroupList } from '../groups/saved';
import { BuildError } from '../lib/build-error';
import { isContentUrl, type AddressedFile } from '../lib/content-address';

export type GroupLists = Record<GroupName, GroupList>;
const NAMES: readonly GroupName[] = ['simulation', 'map'];

/** What a build is compared with, and how it is called. */
export type Compared =
  | { kind: 'groups'; called: string; lists: GroupLists }
  | { kind: 'version'; called: string; manifest: Manifest };

const ONLY_HERE = '(only in this build)';
const ONLY_THERE = '(only in what it is compared with)';

function differing(
  built: readonly AddressedFile[],
  other: readonly { name: string; url: string }[]
): string[] {
  const there = new Map(other.map((f) => [f.name, f.url]));
  const here = new Set(built.map((f) => f.name));
  return [
    ...built
      .filter((f) => there.get(f.name) !== f.url)
      .map((f) => (there.has(f.name) ? f.name : `${f.name} ${ONLY_HERE}`)),
    ...other.filter((f) => !here.has(f.name)).map((f) => `${f.name} ${ONLY_THERE}`)
  ].sort();
}

/**
 * The files whose bytes differ between the group `a` just built and the copy `b`, its check files
 * too, and those only one of them has, marked so.
 */
export function differingFiles(a: GroupList, b: GroupList): string[] {
  // The address of a font is its folder's: the hash tells which of them changed.
  const byHash = (list: GroupList) =>
    [...list.files, ...list.checkFiles].map((f) => ({ ...f, url: f.sha256 }));
  return differing(byHash(a), byHash(b));
}

/** Each name that `a` and `b` give other values, or only one of them has, after `what`. */
function otherValues(what: string, a: Record<string, unknown>, b: Record<string, unknown>) {
  const text = (value: unknown) => JSON.stringify(value);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((name) => {
    if (text(a[name]) === text(b[name])) return [];
    if (a[name] === undefined) return [`${what} ${name}: ${text(b[name])} ${ONLY_THERE}`];
    if (b[name] === undefined) return [`${what} ${name}: ${text(a[name])} ${ONLY_HERE}`];
    return [`${what} ${name}: ${text(a[name])}, not ${text(b[name])}`];
  });
}

/** The items of `a` that are not in `b`, one that comes more often in `a` too; sorted. */
function notIn(a: readonly string[], b: readonly string[]): string[] {
  const left = [...b];
  return a
    .filter((item) => {
      const at = left.indexOf(item);
      if (at >= 0) left.splice(at, 1);
      return at < 0;
    })
    .sort();
}

/**
 * What the group `a` just built reports otherwise than the copy `b`: each count, warning, check
 * and list of the decks, with what `b` has. What a group reads without its key covering it may show
 * in no file.
 */
export function differingResults(a: GroupList, b: GroupList): string[] {
  const checksOf = ({ part }: GroupList) =>
    'checks' in part
      ? {
          'V12 (the chunks encoded twice)': part.reencodeIdentical,
          ...Object.fromEntries(part.checks.map((check) => [check.id, check]))
        }
      : {};
  const decksOf = ({ part }: GroupList) =>
    'decks' in part && part.decks ? { bounds: part.decks.bounds, ...part.decks.lists } : {};
  return [
    ...otherValues('decks', decksOf(a), decksOf(b)),
    ...otherValues('check', checksOf(a), checksOf(b)),
    ...otherValues('count', a.part.counts, b.part.counts),
    ...notIn(a.part.warnings, b.part.warnings).map((w) => `warning ${ONLY_HERE}: ${w}`),
    ...notIn(b.part.warnings, a.part.warnings).map((w) => `warning ${ONLY_THERE}: ${w}`)
  ];
}

/** The same against the files a published version's manifest names, by their addresses. */
export function differingFromVersion(lists: GroupLists, m: Manifest): string[] {
  // One range of each font stands for the folder, whose hash is in the address of all.
  const stacks = Object.values(FONT_STACKS);
  const named = manifestFiles(m, { stacks, ranges: ['0-255'] }).filter((f) => !f.optional);
  const names = new Set(named.map((f) => f.name));
  const built = NAMES.flatMap((group) => lists[group].files).filter(
    (f) => names.has(f.name) || !f.name.startsWith('fonts/')
  );
  return differing(built, named);
}

/** The copy of a group kept here, else the published one's list. */
async function copyOf(
  group: GroupName,
  key: string,
  a: Site & { log: (line: string) => void }
): Promise<{ from: string; list: GroupList }> {
  let why = 'none is saved and none is published';
  try {
    const saved = await savedGroup(group, key);
    if (saved) return { from: 'saved', list: saved.list };
  } catch (e) {
    if (!(e instanceof DamagedGroupError)) throw e;
    a.log(e.message);
    why = 'the saved one is damaged and none is published';
  }
  let list: GroupList | null;
  try {
    list = await publishedList(group, key, a);
  } catch (e) {
    throw new BuildError(
      `nothing to compare ${group} ${key} with: none is saved, and the published one cannot be ` +
        `read: ${(e as Error).message}`,
      { cause: e }
    );
  }
  if (list) return { from: 'published', list };
  throw new BuildError(`nothing to compare ${group} ${key} with: ${why}`);
}

/**
 * What to compare a build of `keys` with: `true` is each group's saved copy, else the published
 * one; a version is that published dataset. Throws a `BuildError` when there is nothing.
 */
export async function comparedWith(
  what: true | string,
  keys: Record<GroupName, string>,
  a: Site & { log: (line: string) => void }
): Promise<Compared> {
  if (what === true) {
    const simulation = await copyOf('simulation', keys.simulation, a);
    const map = await copyOf('map', keys.map, a);
    return {
      kind: 'groups',
      called: `the ${simulation.from} simulation and the ${map.from} map`,
      lists: { simulation: simulation.list, map: map.list }
    };
  }
  if (!DATASET_VERSION_RE.test(what)) throw new BuildError(`${what} is no dataset version`);
  let json: unknown;
  try {
    json = await publishedJson(manifestUrl(what), a);
  } catch (e) {
    throw new BuildError(`nothing to compare with: ${(e as Error).message}`, { cause: e });
  }
  if (json === null) throw new BuildError(`nothing to compare with: ${what} is not published`);
  const manifest = parseManifest(json);
  if (!manifestFiles(manifest).every((f) => isContentUrl(f.url))) {
    throw new BuildError(
      `nothing to compare with: ${what} names its files by path, not by content`
    );
  }
  return { kind: 'version', called: what, manifest };
}

/**
 * Names every file of the build that differs from `other`, and against a group's copy every count,
 * warning, check and list of the decks too, and what to do; null when none does.
 * `where` is the folder that has the built ones.
 */
export function differenceProblem(
  lists: GroupLists,
  other: Compared,
  where: string
): string | null {
  const names =
    other.kind === 'version'
      ? differingFromVersion(lists, other.manifest)
      : [
          ...NAMES.flatMap((group) => differingFiles(lists[group], other.lists[group])),
          ...NAMES.flatMap((group) => differingResults(lists[group], other.lists[group]))
        ];
  if (names.length === 0) return null;
  return (
    `${names.length} difference(s) from ${other.called}:\n  ${names.join('\n  ')}\n` +
    `The built files are in ${where}, and nothing was saved. When an upgraded package made ` +
    "them differ and they are right, raise the group's revision, which gives it a new key: " +
    'SIMULATION_REVISION in pipeline/config/simulation.ts for the simulation, MAP_REVISION in ' +
    'pipeline/config/map.ts for the map.' +
    (other.kind === 'groups'
      ? ' Without an upgrade, the group read something its key does not cover.'
      : '')
  );
}

/** What the build says when `differenceProblem` finds nothing: what was compared, and what not. */
export const sameAs = (other: Compared): string =>
  other.kind === 'groups'
    ? `no file, count, warning, check or list of the decks differs from ${other.called}`
    : `no file differs from ${other.called}, whose manifest does not tell its counts, warnings, ` +
      "checks, lists of the decks and the record check's files";
