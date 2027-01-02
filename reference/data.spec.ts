import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupInputs } from './group/key';
import { readAnswerFolder } from './history/answer-folder';
import { historyProjectsInputs, historyThingsInputs } from './history/key';
import { readProjectsManifest, readThingsManifest } from './history/store';
import { readGroupsManifest } from './group/run';
import { loadInputs } from './lib/build';
import { thingKey } from './lib/claim';
import { allClaims, evidenceDir, readEvidenceManifest } from './lib/evidence';
import { evidenceInputs, keyOf } from './lib/key';
import { redactText } from './lib/redact';
import { NAME_MARK, readPrivateNames, type NameEntry } from './lib/redact-names';
import { redactProse } from './lib/redact-prose';
import { READERS } from './lib/registry';
import { dataDir, readJson, unpack, type FileEntry } from './lib/store';
import { lotsInputs } from './lots/key';
import { readLotsManifest } from './lots/run';
import { repoRoot } from './test/fixture';

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** Each file the manifest under `rel` names, as [path under reference/data, sha256 named]. */
function named(rel: string): [string, string][] {
  const m = readJson<{ files: FileEntry[] | Record<string, FileEntry[] | FileEntry> }>(
    join(dataDir(repoRoot), rel, 'manifest.json')
  );
  if (!m) return [[`${rel}/manifest.json`, 'a manifest']];
  if (Array.isArray(m.files)) return m.files.map((f) => [`${rel}/${f.bucket}.ndjson.br`, f.sha256]);
  return Object.entries(m.files).flatMap(([kind, v]): [string, string][] =>
    Array.isArray(v)
      ? v.map((f) => [`${rel}/${kind}/${f.bucket}.ndjson.br`, f.sha256])
      : [[`${rel}/${kind}.json.br`, v.sha256]]
  );
}

/** The folders of answers to the sizes' questions; none while nothing was asked. */
function sizesAnswers(): string[] {
  const dir = join(dataDir(repoRoot), 'sizes-answers');
  return existsSync(dir) ? readdirSync(dir).map((name) => `sizes-answers/${name}`) : [];
}

/**
 * The places in a file where a contact detail stands, or a name beside one, by the rules the
 * evidence is redacted by. A document's address is left out.
 */
function contactsIn(value: unknown, place: string): string[] {
  if (typeof value === 'string')
    return redactProse(redactText(value).text).text === value ? [] : [place];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value)
    .filter(([key]) => key !== 'url')
    .flatMap(([key, v]) => contactsIn(v, `${place}.${key}`));
}

// Reads the committed manifests, the notice and the buckets outside the evidence, never the
// evidence itself.
describe('the committed data', () => {
  it('holds evidence built from this tree', () => {
    const m = readEvidenceManifest(dataDir(repoRoot));
    expect(m.key, 'stale: run npx tsx reference/cli.ts build (needs the raw cache)').toBe(
      keyOf(evidenceInputs(repoRoot, loadInputs(repoRoot)))
    );
  });

  it('holds lots mapped from the committed evidence by this tree', () => {
    const m = readLotsManifest(dataDir(repoRoot));
    expect(m.inputs.evidence).toBe(readEvidenceManifest(dataDir(repoRoot)).key);
    expect(
      m.key,
      'stale: run npx tsx reference/cli.ts lots (needs the lot file in the raw cache)'
    ).toBe(keyOf(lotsInputs(repoRoot, m.inputs.evidence, loadInputs(repoRoot).buildLock)));
  });

  it('holds groups made by this tree from the committed evidence, lots, judgments and findings', () => {
    const m = readGroupsManifest(dataDir(repoRoot));
    expect(m.key, 'stale: run npx tsx reference/cli.ts group').toBe(
      keyOf(groupInputs(repoRoot, dataDir(repoRoot)))
    );
  });

  it('holds the history made by this tree from the committed evidence, lots, answers and groups', () => {
    const dir = dataDir(repoRoot);
    expect(readThingsManifest(dir).key, 'stale: run npx tsx reference/cli.ts history').toBe(
      keyOf(historyThingsInputs(repoRoot, dir))
    );
    expect(readProjectsManifest(dir).key, 'stale: run npx tsx reference/cli.ts history').toBe(
      keyOf(historyProjectsInputs(repoRoot, dir))
    );
  });

  it('holds the evidence and the lots this pass may not move', () => {
    // the permits' uses, the alterations since 2000, Planning's floor area and the office lists
    expect(readEvidenceManifest(dataDir(repoRoot)).key).toBe('4798fdd5e0b9d879');
    expect(readLotsManifest(dataDir(repoRoot)).key).toBe('bbc448f29488503b');
  });

  it('keeps free text only where the contact and the names rules run, or where it was read', () => {
    // Free text is known by its length: a value of six words or more, a word being two letters or
    // more, that is no web address. The rules work on `description` alone.
    const free = (v: string): boolean =>
      (v.match(/[a-z]{2,}/gi)?.length ?? 0) >= 6 && !/^https?:/.test(v);
    // Read by an agent, and holding no private person's name: the State's notes and names, the
    // pipeline's names, addresses, a State law's label, and what was keyed by hand for this record.
    const read = [
      'datasf-dev-pipeline name',
      'datasf-planning-projects address',
      'hand-housing-inventory-2025-table2 column',
      'hand-imagery note',
      'hand-imagery siteElsewhere',
      'hand-office-allocations dayFrom',
      'hand-outside-permits documentTitle',
      'hand-outside-permits permittedBy',
      'hand-outside-permits quote',
      'hand-partner-checks note',
      'hand-site-documents quote',
      'hand-site-documents title',
      'hcd-apr-table-a notes',
      'hcd-apr-table-a2 notes',
      'hcd-apr-table-a2 projectName',
      'hcd-apr-table-a2 sb35'
    ];
    const ruled = new Set(READERS.filter((r) => r.contacts && r.names).map((r) => r.id));
    const keeping = new Set<string>();
    for (const c of allClaims(dataDir(repoRoot)))
      for (const [key, value] of Object.entries(c.values)) {
        if (key === 'description' ? !ruled.has(c.row.source) : free(value))
          keeping.add(`${c.row.source} ${key}`);
      }
    expect([...keeping].sort()).toEqual(read);
  }, 60_000);

  it('holds nothing but the mark at each listed place of a private name', () => {
    const thing = (e: NameEntry): string =>
      e.case === undefined ? `permit:${e.permit}` : `case:${e.case}`;
    const entries = readPrivateNames(repoRoot);
    const listed = new Set(entries.map(thing));
    const texts = new Map<string, string[]>();
    const sources = READERS.filter((r) => r.names).map((r) => r.id);
    for (const c of allClaims(dataDir(repoRoot), { sources })) {
      const d = c.values.description;
      const key = thingKey(c.about);
      if (d !== undefined && listed.has(key)) texts.set(key, [...(texts.get(key) ?? []), d]);
    }
    // A place counts in the text before the replacements: each earlier one shifts it.
    const marked = (text: string, spans: [number, number][]): boolean => {
      let shift = 0;
      return spans.every(([start, end]) => {
        const found = text.startsWith(NAME_MARK, start + shift);
        shift += NAME_MARK.length - (end - start);
        return found;
      });
    };
    const unmarked = entries.filter((e) => !texts.get(thing(e))?.some((t) => marked(t, e.spans)));
    expect(entries.length).toBeGreaterThan(0);
    expect(unmarked.map(thing)).toEqual([]);
    for (const [key, ds] of texts) {
      const own = entries.filter((e) => thing(e) === key);
      expect(
        ds.filter((t) => !own.some((e) => marked(t, e.spans))),
        key
      ).toEqual([]);
    }
  }, 60_000);

  it("holds no contact detail, nor a name beside one, in the sizes' readings and answers", () => {
    const made = { why: 'call pat q example, 415-555-0123', url: 'https://example.org/555-0123' };
    expect(contactsIn([{ why: 'The case names the permit.' }, made], 'set')).toEqual(['set.1.why']);
    const known = join(repoRoot, 'reference/known');
    const sets = readdirSync(known).filter((name) => /^sizes-.*\.json$/.test(name));
    const hand = join(repoRoot, 'reference/hand');
    const found = [
      ...sets.flatMap((name) => contactsIn(readJson<object>(join(known, name)), name)),
      ...['sizes.json', 'same-floor.json'].flatMap((name) =>
        contactsIn(readJson<object>(join(hand, name)), name)
      ),
      ...sizesAnswers().flatMap((rel) =>
        contactsIn(readAnswerFolder(join(dataDir(repoRoot), rel)), rel)
      )
    ];
    expect(found).toEqual([]);
  });

  it('names only files that exist, and holds no clock time', () => {
    const dir = evidenceDir(dataDir(repoRoot));
    const m = readEvidenceManifest(dataDir(repoRoot));
    const missing = m.sources.flatMap((s) =>
      s.files.map((f) => `${s.id}/${f.bucket}.ndjson.br`).filter((p) => !existsSync(join(dir, p)))
    );
    expect(m.sources.length).toBeGreaterThan(0);
    expect(missing).toEqual([]);
    const text = readFileSync(join(dir, 'manifest.json'), 'utf8');
    expect(text).not.toMatch(/builtAt/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
  });

  it('has a notice that names every catalogue source', () => {
    const notice = readFileSync(join(dataDir(repoRoot), 'NOTICE.md'), 'utf8');
    const ids = loadInputs(repoRoot).catalogue.sources.map((s) => s.id);
    expect(ids.filter((id) => !notice.includes(`\`${id}\``))).toEqual([]);
  });

  const HOLDS =
    'holds every file the lots, judgments, repeats, checks, groups, not-homes, new-structure, ' +
    'history and sizes-answers manifests name, as hashed';
  it(HOLDS, () => {
    const differ: string[] = [];
    let n = 0;
    // No new-structure manifest is no answers yet, not a missing file.
    const optional = (rel: string): boolean =>
      rel === 'new-structure' && !existsSync(join(dataDir(repoRoot), rel, 'manifest.json'));
    for (const rel of [
      'lots',
      'judgments',
      'repeats',
      'checks',
      'groups',
      'not-homes',
      'new-structure',
      'history/things',
      'history/projects',
      ...sizesAnswers()
    ].filter((r) => !optional(r)))
      for (const [path, want] of named(rel)) {
        n++;
        const file = join(dataDir(repoRoot), path);
        if (!existsSync(file)) differ.push(`${path}: missing`);
        else if (sha(unpack(readFileSync(file), file)) !== want)
          differ.push(`${path}: does not hash to ${want}`);
      }
    expect(n).toBeGreaterThan(5);
    expect(differ).toEqual([]);
  });
});
