import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Lock } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import { repoRoot } from '../test/fixture';
import { buildEvidence, loadInputs, unmatched, type BuildOptions, type Inputs } from './build';
import { CannotRun } from './cannot-run';
import type { Catalogue, SourceSpec } from './catalogue';
import { sourceClaim } from './claim';
import type { ReaderEntry, ReadInput, ReadResult } from './reader';
import { READERS } from './registry';
import { evidenceDir, evidenceRoot, readEvidence, readManifest } from './store';

const hand = (id: string): SourceSpec => ({
  id,
  label: id,
  held: 'hand',
  path: 'reference/sources.json',
  measure: { default: 'permit-desk' }
});
const locked = (id: string): SourceSpec => ({
  id,
  label: id,
  held: 'build',
  measure: { default: 'permit-desk' }
});

function claimsFor(input: ReadInput, ids: string[]) {
  return ids.map((p, i) =>
    sourceClaim({
      row: { source: input.spec.id, file: 'f'.repeat(64), row: i, key: null },
      tag: 'filed',
      about: { type: 'permit', id: p },
      event: 'filed',
      day: null,
      field: null,
      measure: 'permit-desk'
    })
  );
}

interface Fake extends ReaderEntry {
  calls: number;
  seen: ReadInput[];
}
function fakeReader(id: string, permits: string[] = ['P1', 'P2']): Fake {
  const r: Fake = {
    id,
    calls: 0,
    seen: [],
    async read(input): Promise<ReadResult> {
      r.calls++;
      r.seen.push({ ...input, scope: { permits: new Set(input.scope.permits) } });
      return { claims: claimsFor(input, permits), rows: permits.length, skipped: {} };
    }
  };
  return r;
}

let cache: string;
let rawDir: string;
let base: Inputs;
beforeEach(() => {
  cache = mkdtempSync(join(tmpdir(), 'build-cache-'));
  rawDir = join(cache, 'raw');
  mkdirSync(rawDir);
  base = loadInputs(repoRoot);
});
afterEach(() => rmSync(cache, { recursive: true, force: true }));

/** A lock holding one empty JSON page for `id`, stored in the temp raw dir. */
function lockWith(id: string): Lock {
  const f = storeBytes(rawDir, 'p.json', 'u', Buffer.from('[]'));
  return {
    sources: [
      {
        id,
        files: [f],
        retrievedAt: '2026-11-30T12:00:00Z',
        upstreamVersion: '',
        rowCount: 0,
        license: '',
        homepage: ''
      }
    ]
  };
}

function opts(
  readers: ReaderEntry[],
  sources: SourceSpec[],
  over: Partial<BuildOptions> = {},
  buildLock: Lock = { sources: [] }
): BuildOptions {
  const catalogue: Catalogue = { sources };
  return {
    repoRoot,
    cacheRoot: cache,
    rawDir,
    inputs: { ...base, catalogue, buildLock, refLock: { sources: [] } },
    readers,
    out: () => {},
    ...over
  };
}

const fixtureFile = (name: string): Buffer =>
  readFileSync(join(repoRoot, 'reference/test/fixtures', name));

/** Planning project 2001.0825, Housing Production 200312122242, an inspection of each permit. */
const SCOPE_FIXTURE: Record<string, Buffer | null> = {
  'datasf-planning-projects': fixtureFile('scope-planning-projects.json'),
  'datasf-housing-production': fixtureFile('scope-housing-production.json'),
  'datasf-inspections': fixtureFile('scope-inspections.json')
};

/**
 * Options for a build of the real readers on committed catalogue sources: each locked source's
 * one page is the body given; a hand source (null) reads its committed file.
 */
function realOpts(pages: Record<string, Buffer | null>, over: Partial<BuildOptions> = {}) {
  const ids = Object.keys(pages);
  const sources = base.catalogue.sources.filter((s) => ids.includes(s.id));
  const entries = sources.flatMap((spec) => {
    const body = pages[spec.id];
    if (body === null) return [];
    return [
      {
        spec,
        entry: { ...lockWith(spec.id).sources[0], files: [storeBytes(rawDir, 'p.json', 'u', body)] }
      }
    ];
  });
  const lockOf = (held: string): Lock => ({
    sources: entries.filter((e) => e.spec.held === held).map((e) => e.entry)
  });
  const o = opts(
    READERS.filter((r) => ids.includes(r.id)),
    sources,
    over
  );
  return {
    ...o,
    inputs: { ...o.inputs, buildLock: lockOf('build'), refLock: lockOf('reference') }
  };
}

describe('buildEvidence', () => {
  it('writes each source and the manifest under the key', async () => {
    const lines: string[] = [];
    const r = await buildEvidence(
      opts([fakeReader('fake')], [hand('fake')], { out: (l) => lines.push(l) })
    );
    expect(r.reused).toBe(false);
    expect(r.dir).toBe(evidenceDir(r.key, cache));
    expect(readManifest(r.dir)?.sources).toEqual([{ id: 'fake', rows: 2, claims: 2, skipped: {} }]);
    expect(readManifest(r.dir)?.key).toBe(r.key);
    expect(existsSync(join(r.dir, 'fake.ndjson.gz'))).toBe(true);
    expect(lines).toContain('fake rows 2 claims 2');
  });

  it('prints skipped reasons', async () => {
    const lines: string[] = [];
    const reader: ReaderEntry = {
      id: 'fake',
      async read() {
        return { claims: [], rows: 3, skipped: { 'no-day': 2, 'no-id': 1 } };
      }
    };
    await buildEvidence(opts([reader], [hand('fake')], { out: (l) => lines.push(l) }));
    expect(lines).toContain('fake rows 3 claims 0 skipped no-day=2 no-id=1');
  });

  it('gives a hand source no retrieval day and a locked one its lock day', async () => {
    const h = fakeReader('fake');
    const l = fakeReader('datasf-permits-newcon');
    await buildEvidence(
      opts(
        [h, l],
        [hand('fake'), locked('datasf-permits-newcon')],
        {},
        lockWith('datasf-permits-newcon')
      )
    );
    expect(h.seen[0].ctx.retrievedDay).toBeNull();
    expect(l.seen[0].ctx.retrievedDay).toBe('2026-11-30');
    expect(l.seen[0].entry?.id).toBe('datasf-permits-newcon');
    expect(h.seen[0].entry).toBeNull();
  });

  it('reuses the folder for the same key', async () => {
    const reader = fakeReader('fake');
    await buildEvidence(opts([reader], [hand('fake')]));
    const lines: string[] = [];
    const r = await buildEvidence(opts([reader], [hand('fake')], { out: (l) => lines.push(l) }));
    expect(r.reused).toBe(true);
    expect(reader.calls).toBe(1);
    expect(lines).toContain(`evidence ${r.key} is up to date`);
  });

  it('rebuilds over an existing folder under force', async () => {
    const reader = fakeReader('fake');
    const first = await buildEvidence(opts([reader], [hand('fake')]));
    writeFileSync(join(first.dir, 'stale.txt'), 'old');
    const r = await buildEvidence(opts([reader], [hand('fake')], { force: true }));
    expect(r.reused).toBe(false);
    expect(r.key).toBe(first.key);
    expect(reader.calls).toBe(2);
    expect(existsSync(join(r.dir, 'stale.txt'))).toBe(false);
    expect(existsSync(join(r.dir, 'manifest.json'))).toBe(true);
    expect(readdirSync(evidenceRoot(cache))).toEqual([r.key]);
  });

  it('reports a folder another build of the same key finished first as reused', async () => {
    const other = fakeReader('fake');
    let raced = false;
    const racing: ReaderEntry = {
      id: 'fake',
      async read(input) {
        // Another run of the same key finishes while this one is still reading.
        if (!raced) {
          raced = true;
          await buildEvidence(opts([other], [hand('fake')]));
        }
        return other.read(input);
      }
    };
    const lines: string[] = [];
    const r = await buildEvidence(opts([racing], [hand('fake')], { out: (l) => lines.push(l) }));
    expect(r.reused).toBe(true);
    expect(lines).toContain(`evidence ${r.key} is up to date`);
    expect(readManifest(r.dir)?.sources).toEqual([{ id: 'fake', rows: 2, claims: 2, skipped: {} }]);
    expect(readdirSync(evidenceRoot(cache))).toEqual([r.key]);
  });

  it('rebuilds a folder whose manifest names a file that is missing', async () => {
    const reader = fakeReader('fake');
    const first = await buildEvidence(opts([reader], [hand('fake')]));
    rmSync(join(first.dir, 'fake.ndjson.gz'));
    const r = await buildEvidence(opts([reader], [hand('fake')]));
    expect(r.reused).toBe(false);
    expect(reader.calls).toBe(2);
    expect(existsSync(join(r.dir, 'fake.ndjson.gz'))).toBe(true);
  });

  it('rebuilds a key folder that has no manifest', async () => {
    const reader = fakeReader('fake');
    const first = await buildEvidence(opts([reader], [hand('fake')]));
    rmSync(join(first.dir, 'manifest.json'));
    writeFileSync(join(first.dir, 'stray.txt'), 'left by a crash');
    const r = await buildEvidence(opts([reader], [hand('fake')]));
    expect(r.reused).toBe(false);
    expect(reader.calls).toBe(2);
    expect(readManifest(r.dir)?.key).toBe(r.key);
    expect(existsSync(join(r.dir, 'stray.txt'))).toBe(false);
  });

  it('stops when a reader has a row that is neither a claim nor a counted skip', async () => {
    const short: ReaderEntry = {
      id: 'fake',
      async read(input) {
        // Two claims on one row, one row skipped, one row unaccounted for.
        const [a, b] = claimsFor(input, ['P1', 'P2']);
        return { claims: [a, { ...b, row: a.row, id: `${a.id}:2` }], rows: 3, skipped: { x: 1 } };
      }
    };
    const p = buildEvidence(opts([short], [hand('fake')]));
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow('fake: 1 rows with a claim + 1 skipped != 3 rows read');
    expect(existsSync(evidenceRoot(cache)) ? readdirSync(evidenceRoot(cache)) : []).toEqual([]);
  });

  it('writes nothing when an input is missing', async () => {
    const lock = lockWith('datasf-permits-newcon');
    rmSync(join(rawDir, lock.sources[0].files[0].sha256));
    const reader = fakeReader('datasf-permits-newcon');
    const p = buildEvidence(opts([reader], [locked('datasf-permits-newcon')], {}, lock));
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow('datasf-permits-newcon');
    expect(reader.calls).toBe(0);
    expect(existsSync(evidenceRoot(cache))).toBe(false);
  });

  it('writes nothing when a reader throws', async () => {
    const boom: ReaderEntry = {
      id: 'fake',
      async read() {
        throw new Error('boom');
      }
    };
    const o = opts([boom], [hand('fake')]);
    await expect(buildEvidence(o)).rejects.toThrow('boom');
    const root = evidenceRoot(cache);
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });

  it('fills the permit scope before later readers run', async () => {
    const permits = fakeReader('datasf-permits-newcon', ['P1']);
    const later = fakeReader('later');
    await buildEvidence(
      opts(
        [permits, later],
        [locked('datasf-permits-newcon'), hand('later')],
        {},
        lockWith('datasf-permits-newcon')
      )
    );
    expect([...permits.seen[0].scope.permits]).toEqual([]);
    expect([...later.seen[0].scope.permits]).toEqual(['P1']);
  });

  it('does not run a reader whose source is a document (claims: false)', async () => {
    const reader = fakeReader('fake');
    const r = await buildEvidence(opts([reader], [{ ...hand('fake'), claims: false }]));
    expect(reader.calls).toBe(0);
    expect(readManifest(r.dir)?.sources).toEqual([]);
  });

  it('keeps the inspections of a permit some claim is about, not of one only a link names', async () => {
    // 200312122242 is the subject of a Housing Production row only; 200102222744 is named only
    // in a Planning project's permit list. Each has one inspection in the fixture.
    const r = await buildEvidence(realOpts(SCOPE_FIXTURE));
    const inspections = [];
    for await (const c of readEvidence(r.dir, 'datasf-inspections')) inspections.push(c);
    expect(inspections.map((c) => c.about)).toEqual([{ type: 'permit', id: '200312122242' }]);
    expect(r.manifest.sources.find((s) => s.id === 'datasf-inspections')?.skipped).toEqual({
      'permit-not-in-evidence': 1
    });
  });

  it('writes the same bytes when one fixture is built twice into two cache roots', async () => {
    const other = mkdtempSync(join(tmpdir(), 'build-cache-'));
    try {
      const files = { ...SCOPE_FIXTURE, 'hand-outside-permits': null };
      const a = await buildEvidence(realOpts(files));
      const b = await buildEvidence(realOpts(files, { cacheRoot: other }));
      expect(b.key).toBe(a.key);
      expect(b.dir).not.toBe(a.dir);
      const names = readdirSync(a.dir).sort();
      expect(readdirSync(b.dir).sort()).toEqual(names);
      expect(names).toContain('hand-outside-permits.ndjson.gz');
      for (const name of names.filter((n) => n !== 'manifest.json')) {
        expect(readFileSync(join(b.dir, name)).equals(readFileSync(join(a.dir, name)))).toBe(true);
      }
      const { builtAt: _a, ...ma } = readManifest(a.dir) ?? { builtAt: '' };
      const { builtAt: _b, ...mb } = readManifest(b.dir) ?? { builtAt: '' };
      expect(mb).toEqual(ma);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('cannot run when a page is not a JSON array', async () => {
    const p = buildEvidence(realOpts({ 'datasf-housing-production': Buffer.from('{"rows": []}') }));
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow('datasf-housing-production');
    expect(existsSync(evidenceRoot(cache)) ? readdirSync(evidenceRoot(cache)) : []).toEqual([]);
  });

  it('stops when a source has no reader or a reader no source', async () => {
    const reader = fakeReader('fake');
    const p = buildEvidence(opts([reader, fakeReader('stray')], [hand('fake'), hand('orphan')]));
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow(/orphan[\s\S]*stray|stray[\s\S]*orphan/);
    expect(reader.calls).toBe(0);
    expect(existsSync(evidenceRoot(cache))).toBe(false);
  });
});

describe('the committed catalogue and READERS', () => {
  it('match: every source that makes claims has a reader and every reader a source', () => {
    expect(unmatched(base.catalogue, READERS)).toEqual([]);
  });
});
