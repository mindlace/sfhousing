/**
 * Find an address: project names matched as the file writes them ("30 Van Ness Av", "230 07th
 * St"), forgiving case, "Street" for "St", "Avenue" for "Av" and leading zeros. Pure.
 */
import type { ProjectEntry } from './protocol';

/** Words a reader may type for the file's short forms; a word begun far enough counts too. */
const LONG_FORMS: [short: string, long: string, from: number][] = [
  ['st', 'street', 3],
  ['av', 'avenue', 3],
  ['blvd', 'boulevard', 4],
  ['dr', 'drive', 3],
  ['rd', 'road', 3],
  ['ln', 'lane', 3],
  ['ct', 'court', 3],
  ['pl', 'place', 3],
  ['ter', 'terrace', 4],
  ['wy', 'way', 3]
];

function wordOf(word: string): string {
  if (/^0+\d/.test(word)) word = word.replace(/^0+/, '');
  if (word === 'ave') return 'av';
  for (const [short, long, from] of LONG_FORMS)
    if (word.length >= from && long.startsWith(word)) return short;
  return word;
}

/** A name or a query in one form: lower case, words only, short forms, no leading zeros. */
export function addressForm(text: string): string {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '')
    .map(wordOf)
    .join(' ');
}

export interface AddressIndex {
  entries: ProjectEntry[];
  forms: string[];
}

export function addressIndex(projects: ProjectEntry[]): AddressIndex {
  return { entries: projects, forms: projects.map((p) => ` ${addressForm(p.name)}`) };
}

/**
 * The projects whose names hold the query from the start of a word, those whose names begin with
 * it first, then shorter names, at most `limit`.
 */
export function findAddress(index: AddressIndex, query: string, limit = 8): ProjectEntry[] {
  const q = addressForm(query);
  if (q === '') return [];
  const hits: { i: number; starts: boolean }[] = [];
  for (let i = 0; i < index.forms.length; i++) {
    const at = index.forms[i].indexOf(` ${q}`);
    if (at >= 0) hits.push({ i, starts: at === 0 });
  }
  hits.sort(
    (a, b) =>
      Number(b.starts) - Number(a.starts) ||
      index.forms[a.i].length - index.forms[b.i].length ||
      index.forms[a.i].localeCompare(index.forms[b.i])
  );
  return hits.slice(0, limit).map((h) => index.entries[h.i]);
}
