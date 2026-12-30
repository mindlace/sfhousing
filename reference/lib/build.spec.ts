import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Lock } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import { repoRoot } from '../test/fixture';
import { tempRepoWithHand } from '../test/temp-repo';
import { buildEvidence, loadInputs, unmatched, type BuildOptions, type Inputs } from './build';
import { CannotRun } from './cannot-run';
import type { Catalogue, SourceSpec } from './catalogue';
import { sourceClaim, type SourceClaim } from './claim';
import { allClaims, evidenceDir, readEvidenceManifest } from './evidence';
import { PRIVATE_NAMES_PATH } from './redact-names';
import { EXTRACT_SOURCES, type ReaderEntry, type ReadInput, type ReadResult } from './reader';
import { READERS } from './registry';

const hand = (id: string, path = 'reference/sources.json'): SourceSpec => ({
  id,
  label: id,
  held: 'hand',
  path,
  measure: { default: 'permit-desk' }
});
const locked = (id: string): SourceSpec => ({
  id,
  label: id,
  held: 'build',
  measure: { default: 'permit-desk' }
});

interface RowSpec {
  key: string;
  about?: string;
  values?: Record<string, string>;
}

function claimsFor(input: ReadInput, rows: (string | RowSpec)[]): SourceClaim[] {
  return rows.map((r, i) => {
    const s = typeof r === 'string' ? { key: r } : r;
    return sourceClaim({
      row: { source: input.spec.id, file: 'f'.repeat(64), row: i, key: s.key },
      tag: 'filed',
      about: { type: 'permit', id: s.about ?? s.key },
      event: 'filed',
      day: null,
      field: null,
      measure: 'permit-desk',
      values: s.values ?? {}
    });
  });
}

interface Fake extends ReaderEntry {
  calls: number;
  seen: ReadInput[];
  rows: (string | RowSpec)[];
}
function fakeReader(
  id: string,
  rows: (string | RowSpec)[] = ['P1', 'P2'],
  split?: ReaderEntry['split']
): Fake {
  const r: Fake = {
    id,
    calls: 0,
    seen: [],
    rows,
    ...(split ? { split } : {}),
    async read(input): Promise<ReadResult> {
      r.calls++;
      r.seen.push({
        ...input,
        scope: {
          permits: new Set(input.scope.permits),
          extractPermits: new Set(input.scope.extractPermits),
          held: new Set(input.scope.held),
          named: new Set(input.scope.named)
        }
      });
      return { claims: claimsFor(input, r.rows), rows: r.rows.length, skipped: {} };
    }
  };
  return r;
}

let tmp: string;
let data: string;
let rawDir: string;
let base: Inputs;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'build-'));
  data = join(tmp, 'data');
  rawDir = join(tmp, 'raw');
  mkdirSync(rawDir);
  base = loadInputs(repoRoot);
});
const temps: string[] = [];
afterEach(() => {
  for (const t of [tmp, ...temps.splice(0)]) rmSync(t, { recursive: true, force: true });
});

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
    dataDir: data,
    rawDir,
    inputs: { ...base, catalogue, buildLock, refLock: { sources: [] } },
    readers,
    out: () => {},
    ...over
  };
}

/** Every file under a folder, path: bytes. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(dir, full)] = readFileSync(full).toString('base64');
    }
  };
  walk(dir);
  return out;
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
 * one page is the body given; a hand source (null) reads its committed file. The list of private
 * names is left out: every entry of it must be met, and these few rows hold none.
 */
function realOpts(
  pages: Record<string, Buffer | [string, Buffer][] | null>,
  over: Partial<BuildOptions> = {}
) {
  const ids = Object.keys(pages);
  const sources = base.catalogue.sources.filter((s) => ids.includes(s.id));
  const entries = sources.flatMap((spec) => {
    const body = pages[spec.id];
    if (body === null) return [];
    return [
      {
        spec,
        entry: {
          ...lockWith(spec.id).sources[0],
          files: (Array.isArray(body) ? body : [['p.json', body] as [string, Buffer]]).map(
            ([n, b]) => storeBytes(rawDir, n, 'u', b)
          )
        }
      }
    ];
  });
  const lockOf = (held: string): Lock => ({
    sources: entries.filter((e) => e.spec.held === held).map((e) => e.entry)
  });
  const o = opts(
    READERS.filter((r) => ids.includes(r.id)).map((r) => ({ ...r, names: undefined })),
    sources,
    over
  );
  return {
    ...o,
    inputs: { ...o.inputs, buildLock: lockOf('build'), refLock: lockOf('reference') }
  };
}

describe('buildEvidence', () => {
  it("writes each source's buckets and the manifest under the data folder", async () => {
    const lines: string[] = [];
    const r = await buildEvidence(
      opts([fakeReader('fake', ['201501010001', '201601010001', '201501010002'])], [hand('fake')], {
        out: (l) => lines.push(l)
      })
    );
    expect(r.reused).toBe(false);
    expect(r.written).toEqual(['fake/2015', 'fake/2016']);
    const m = readEvidenceManifest(data);
    expect(m).toEqual(r.manifest);
    expect(m.form).toBe(2);
    expect(m.key).toBe(r.key);
    expect(m.sources.map((s) => [s.id, s.rows, s.claims, s.files.map((f) => f.bucket)])).toEqual([
      ['fake', 3, 3, ['2015', '2016']]
    ]);
    expect(existsSync(join(evidenceDir(data), 'fake', '2015.ndjson.br'))).toBe(true);
    expect(existsSync(join(evidenceDir(data), 'manifest.json'))).toBe(true);
    expect(lines).toContain('fake rows 3 claims 3');
    expect([...allClaims(data)].map((c) => c.id)).toEqual([
      'fake#201501010001:filed',
      'fake#201501010002:filed',
      'fake#201601010001:filed'
    ]);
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

  it('is up to date for the same key and builds again under force', async () => {
    const reader = fakeReader('fake');
    const first = await buildEvidence(opts([reader], [hand('fake')]));
    const before = snapshot(data);
    const lines: string[] = [];
    const r = await buildEvidence(opts([reader], [hand('fake')], { out: (l) => lines.push(l) }));
    expect(r.reused).toBe(true);
    expect(r.key).toBe(first.key);
    expect(reader.calls).toBe(1);
    expect(lines).toEqual([`evidence ${r.key} is up to date`]);
    const forced = await buildEvidence(opts([reader], [hand('fake')], { force: true }));
    expect(forced.reused).toBe(false);
    expect(forced.key).toBe(first.key);
    expect(reader.calls).toBe(2);
    // The rows did not change, so no file is written again.
    expect(forced.written).toEqual([]);
    expect(snapshot(data)).toEqual(before);
  });

  it('builds again when the manifest names a file that is missing', async () => {
    const reader = fakeReader('fake');
    await buildEvidence(opts([reader], [hand('fake')]));
    const file = join(evidenceDir(data), 'fake', 'other.ndjson.br');
    rmSync(file);
    const r = await buildEvidence(opts([reader], [hand('fake')]));
    expect(r.reused).toBe(false);
    expect(reader.calls).toBe(2);
    expect(r.written).toEqual(['fake/other']);
    expect(existsSync(file)).toBe(true);
  });

  it('rewrites one file when one row changes, and no id of any other row moves', async () => {
    const rows: RowSpec[] = [
      { key: '201501010001', values: { status: 'filed' } },
      { key: '201501010002', values: { status: 'filed' } },
      { key: '201601010001', values: { status: 'filed' } },
      { key: '201701010001', values: { status: 'filed' } }
    ];
    const reader = fakeReader('fake', rows);
    await buildEvidence(opts([reader], [hand('fake')]));
    const ids = [...allClaims(data)].map((c) => c.id);
    reader.rows = rows.map((r) =>
      r.key === '201501010002' ? { ...r, values: { status: 'issued' } } : r
    );
    const r = await buildEvidence(opts([reader], [hand('fake')], { force: true }));
    expect(r.written).toEqual(['fake/2015']);
    const after = [...allClaims(data)];
    expect(after.map((c) => c.id)).toEqual(ids);
    expect(after.find((c) => c.id === 'fake#201501010002:filed')?.values).toEqual({
      status: 'issued'
    });
  });

  it('removes the folder of a source no longer read', async () => {
    await buildEvidence(
      opts([fakeReader('fake'), fakeReader('gone')], [hand('fake'), hand('gone')])
    );
    expect(existsSync(join(evidenceDir(data), 'gone'))).toBe(true);
    const r = await buildEvidence(opts([fakeReader('fake')], [hand('fake')]));
    expect(existsSync(join(evidenceDir(data), 'gone'))).toBe(false);
    expect(r.manifest.sources.map((s) => s.id)).toEqual(['fake']);
  });

  it('leaves the folder as it was when a reader throws or an input is missing', async () => {
    const reader = fakeReader('datasf-permits-newcon');
    const lock = lockWith('datasf-permits-newcon');
    await buildEvidence(opts([reader], [locked('datasf-permits-newcon')], {}, lock));
    const before = snapshot(data);
    expect(Object.keys(before)).toContain('evidence/manifest.json');

    // A reader that throws after another reader has read: nothing reaches the folder.
    const boom: ReaderEntry = {
      id: 'boom',
      async read() {
        throw new Error('boom');
      }
    };
    reader.rows = ['P9'];
    await expect(
      buildEvidence(
        opts([reader, boom], [locked('datasf-permits-newcon'), hand('boom')], { force: true }, lock)
      )
    ).rejects.toThrow('boom');
    expect(snapshot(data)).toEqual(before);

    // A raw file gone: the build stops before any reader.
    rmSync(join(rawDir, lock.sources[0].files[0].sha256));
    const calls = reader.calls;
    const p = buildEvidence(
      opts([reader], [locked('datasf-permits-newcon')], { force: true }, lock)
    );
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow('datasf-permits-newcon');
    expect(reader.calls).toBe(calls);
    expect(snapshot(data)).toEqual(before);
  });

  it("redacts every reader's claims and counts what it replaced", async () => {
    const lines: string[] = [];
    const reader = fakeReader('fake', [
      { key: 'P1', values: { contact: 'write to a.person@example.org' } },
      { key: 'P2', values: { contact: 'call 415-555-0123', status: 'filed' } }
    ]);
    const r = await buildEvidence(opts([reader], [hand('fake')], { out: (l) => lines.push(l) }));
    expect(r.manifest.sources[0].redacted).toEqual({ email: 1, phone: 1 });
    expect(lines).toContain('fake rows 2 claims 2 redacted email=1 phone=1');
    const back = [...allClaims(data)];
    expect(back).toHaveLength(2);
    expect(back.some((c) => JSON.stringify(c).includes('@'))).toBe(false);
    expect(back.map((c) => c.values.contact)).toEqual(['write to [email]', 'call [phone]']);
  });

  it('applies the prose rule to the descriptions of a reader that asks for it', async () => {
    const lines: string[] = [];
    const rows = [
      { key: 'P1', values: { description: 'contact pat example (555-0142)', contact: '555-0143' } }
    ];
    const prose = { ...fakeReader('fake', rows), contacts: 'contact-prose/v1' as const };
    const r = await buildEvidence(opts([prose], [hand('fake')], { out: (l) => lines.push(l) }));
    expect(r.manifest.sources[0].redacted).toEqual({
      email: 0,
      phone: 0,
      localPhone: 1,
      name: 1
    });
    expect(lines).toContain('fake rows 1 claims 1 redacted email=0 phone=0 localPhone=1 name=1');
    expect([...allClaims(data)][0].values).toEqual({
      description: 'contact [name] ([phone])',
      contact: '555-0143'
    });
  });

  describe('the listed names', () => {
    const GIVEN = 'signed pat example';
    const sha = createHash('sha256').update(GIVEN).digest('hex');
    const named = (description: string): ReaderEntry => ({
      ...fakeReader('fake', [{ key: 'P1', values: { description } }]),
      contacts: 'contact-prose/v1',
      names: 'contact-names/v1'
    });
    /** A repo root whose list names the permit of the fake row. */
    function withList(): string {
      const root = tempRepoWithHand({});
      temps.push(root);
      const known = join(root, 'reference/known');
      rmSync(known);
      mkdirSync(known);
      const entries = [{ permit: 'P1', sha256: sha, cut: sha, spans: [[7, 18]] }];
      writeFileSync(join(root, PRIVATE_NAMES_PATH), JSON.stringify({ entries }));
      return root;
    }

    it('replaces a listed span, after the prose rule, and counts it', async () => {
      const over = { repoRoot: withList() };
      const r = await buildEvidence(opts([named(GIVEN)], [hand('fake')], over));
      expect([...allClaims(data)][0].values.description).toBe('signed [name]');
      expect(r.manifest.sources[0].redacted.listedName).toBe(1);
    });

    it('stops on a changed text, names the permit and writes nothing', async () => {
      const over = { repoRoot: withList() };
      await expect(
        buildEvidence(opts([named(`${GIVEN} again`)], [hand('fake')], over))
      ).rejects.toThrow(/permit P1/);
      expect(existsSync(evidenceDir(data))).toBe(false);
    });

    it('takes one list over two sources, and stops when neither holds an entry', async () => {
      const over = { repoRoot: withList() };
      const second = (description: string) => ({ ...named(description), id: 'second' });
      const specs = [hand('fake'), hand('second')];
      const r = await buildEvidence(opts([named(GIVEN), second(GIVEN)], specs, over));
      expect(r.manifest.sources.map((s) => s.redacted.listedName)).toEqual([1, 1]);
      const other = (id: string): ReaderEntry => ({
        ...fakeReader(id, [{ key: 'P2', values: { description: GIVEN } }]),
        contacts: 'contact-prose/v1',
        names: 'contact-names/v1'
      });
      const one = opts([named(GIVEN), other('second')], specs, { ...over, force: true });
      expect((await buildEvidence(one)).manifest.sources[1].redacted.listedName).toBe(0);
      const none = opts([other('fake'), other('second')], specs, { ...over, force: true });
      await expect(buildEvidence(none)).rejects.toThrow(/permit P1/);
    });
  });

  it("records each source's raw file hashes once, in the manifest, and in no claim", async () => {
    const lock = lockWith('datasf-permits-newcon');
    const sha = lock.sources[0].files[0].sha256;
    const handPath = 'reference/hand/outside-permits.json';
    const handSha = createHash('sha256')
      .update(readFileSync(join(repoRoot, handPath)))
      .digest('hex');
    const r = await buildEvidence(
      opts(
        [fakeReader('datasf-permits-newcon'), fakeReader('fake')],
        [locked('datasf-permits-newcon'), hand('fake', handPath)],
        {},
        lock
      )
    );
    expect(r.manifest.sources.map((s) => [s.id, s.raw])).toEqual([
      ['datasf-permits-newcon', [sha]],
      ['fake', [handSha]]
    ]);
    const text = readFileSync(join(evidenceDir(data), 'manifest.json'), 'utf8');
    expect(text.split(sha).length - 1).toBe(2); // the source's raw, and the key's inputs
    for (const c of allClaims(data)) {
      expect(JSON.stringify(c)).not.toContain(sha.slice(0, 8));
      expect(JSON.stringify(c)).not.toContain(handSha.slice(0, 8));
    }
  });

  it('builds a hand directory source and keeps the sha256 of each of its files', async () => {
    const texts = { 'a.json': '{"a":1}', 'b.json': '{"b":2}' };
    const root = tempRepoWithHand({ 'x/a.json': texts['a.json'], 'x/b.json': texts['b.json'] });
    const sha = (t: string) => createHash('sha256').update(t).digest('hex');
    const reader = fakeReader('fake');
    try {
      const r = await buildEvidence({
        ...opts([reader], [hand('fake', 'reference/hand/x/')]),
        repoRoot: root
      });
      expect(r.manifest.sources.map((s) => [s.id, s.raw])).toEqual([
        ['fake', [sha(texts['a.json']), sha(texts['b.json'])]]
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("splits by the reader's rule: the key's year, the subject's year, or one file", async () => {
    const rows: RowSpec[] = [
      { key: '2015-000001PRJ', about: '201801010001' },
      { key: '2016:7', about: '201901010001' }
    ];
    const r = await buildEvidence(
      opts(
        [
          fakeReader('by-key', rows),
          fakeReader('by-about', rows, 'about-year'),
          fakeReader('one', rows, 'none')
        ],
        [hand('by-key'), hand('by-about'), hand('one')]
      )
    );
    expect(r.manifest.sources.map((s) => [s.id, s.files.map((f) => f.bucket)])).toEqual([
      ['by-key', ['2015', '2016']],
      ['by-about', ['2018', '2019']],
      ['one', ['all']]
    ]);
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
    expect(snapshot(data)).toEqual({});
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

  it("does not widen the inspections' scope with a reader that does not scope", async () => {
    const a = fakeReader('a', ['201501010001']);
    const b = fakeReader('b', ['201601010001']);
    const later = fakeReader('later');
    await buildEvidence(
      opts([a, { ...b, scopes: false }, later], [hand('a'), hand('b'), hand('later')])
    );
    expect([...later.seen[0].scope.permits]).toEqual(['201501010001']);
    // Its permits still reach a later reader as numbers the readers before it name.
    expect([...later.seen[0].scope.named].sort()).toEqual(['201501010001', '201601010001']);
  });

  it('tells a reader every thing an earlier reader holds', async () => {
    const about = (type: 'permit' | 'case' | 'building' | 'lot', id: string): ReaderEntry => ({
      id: `${type}-reader`,
      async read(input) {
        const [c] = claimsFor(input, ['k']);
        return { claims: [{ ...c, about: { type, id } }], rows: 1, skipped: {} };
      }
    });
    const readers = [
      about('permit', ' 9005216s '),
      { ...about('case', '2001.0825e'), scopes: false },
      about('building', 'Academe 198'),
      about('lot', '0040017'),
      fakeReader('later', ['201501010001'])
    ];
    const later = readers[4] as Fake;
    await buildEvidence(
      opts(
        readers,
        readers.map((r) => hand(r.id))
      )
    );
    // The reader's own claim is not among them.
    expect([...later.seen[0].scope.held].sort()).toEqual([
      'building:Academe 198',
      'case:2001.0825E',
      'permit:9005216S'
    ]);
  });

  it('gives a later reader the permits of the two extracts apart from the rest', async () => {
    expect(EXTRACT_SOURCES).toEqual(['datasf-permits-newcon', 'datasf-permits-named']);
    const newcon = fakeReader('datasf-permits-newcon', ['201501010001']);
    const named = fakeReader('datasf-permits-named', ['201601010001']);
    const other = fakeReader('other', ['201701010001']);
    const later = fakeReader('later');
    await buildEvidence(
      opts(
        [newcon, other, named, later],
        [hand('datasf-permits-newcon'), hand('other'), hand('datasf-permits-named'), hand('later')]
      )
    );
    expect([...later.seen[0].scope.extractPermits].sort()).toEqual([
      '201501010001',
      '201601010001'
    ]);
    expect([...later.seen[0].scope.permits].sort()).toEqual([
      '201501010001',
      '201601010001',
      '201701010001'
    ]);
    expect([...other.seen[0].scope.extractPermits]).toEqual(['201501010001']);
  });

  it('gives a reader the permit numbers the readers before it name', async () => {
    const first = fakeReader('first', [
      { key: 'k1', about: '201910073782' },
      { key: 'k2', about: ' 9005216s ' },
      { key: 'k3', about: 'N/A' }
    ]);
    const second = fakeReader('second', [{ key: 'k4', about: '201501010001' }]);
    const third = fakeReader('third');
    await buildEvidence(
      opts([first, second, third], [hand('first'), hand('second'), hand('third')])
    );
    expect([...first.seen[0].scope.named]).toEqual([]);
    expect([...second.seen[0].scope.named].sort()).toEqual(['201910073782', '9005216S']);
    expect([...third.seen[0].scope.named].sort()).toEqual([
      '201501010001',
      '201910073782',
      '9005216S'
    ]);
  });

  it("prints a reader's notes on its line, keeps them in the manifest, and says when to refetch", async () => {
    const lines: string[] = [];
    const reader: ReaderEntry = {
      id: 'fake',
      async read() {
        return {
          claims: [],
          rows: 0,
          skipped: {},
          notes: { asked: 3, 'asked-not-found': 1, 'not-asked': 2 }
        };
      }
    };
    const r = await buildEvidence(opts([reader], [hand('fake')], { out: (l) => lines.push(l) }));
    expect(lines).toContain('fake rows 0 claims 0 notes asked=3 asked-not-found=1 not-asked=2');
    expect(lines).toContain('run npx tsx reference/cli.ts fetch --refresh fake');
    expect(r.manifest.sources[0].notes).toEqual({ asked: 3, 'asked-not-found': 1, 'not-asked': 2 });
    const quiet: string[] = [];
    await buildEvidence(opts([fakeReader('fake')], [hand('fake')], { out: (l) => quiet.push(l) }));
    expect(quiet.filter((l) => l.startsWith('run '))).toEqual([]);
  });

  it('does not run a reader whose source is a document (claims: false)', async () => {
    const reader = fakeReader('fake');
    const r = await buildEvidence(opts([reader], [{ ...hand('fake'), claims: false }]));
    expect(reader.calls).toBe(0);
    expect(r.manifest.sources).toEqual([]);
  });

  it('keeps the inspections of a permit some claim is about, not of one only a link names', async () => {
    // 200312122242 is the subject of a Housing Production row only; 200102222744 is named only
    // in a Planning project's permit list. Each has one inspection in the fixture.
    const r = await buildEvidence(realOpts(SCOPE_FIXTURE));
    const inspections = [...allClaims(data, { sources: ['datasf-inspections'] })];
    expect(inspections.map((c) => c.about)).toEqual([{ type: 'permit', id: '200312122242' }]);
    expect(r.manifest.sources.find((s) => s.id === 'datasf-inspections')?.skipped).toEqual({
      'permit-not-in-evidence': 1
    });
  });

  it("keeps a demolition's inspections", async () => {
    // 201901010001 is the subject of a demolition row only; its inspection is kept.
    const pages = {
      'datasf-permits-demolition': fixtureFile('datasf-permits-demolition.json'),
      'datasf-inspections': fixtureFile('scope-inspections-demolition.json')
    };
    const r = await buildEvidence(realOpts(pages));
    const inspections = [...allClaims(data, { sources: ['datasf-inspections'] })];
    expect(inspections.map((c) => c.about)).toEqual([{ type: 'permit', id: '201901010001' }]);
    expect(r.manifest.sources.find((s) => s.id === 'datasf-inspections')?.skipped).toEqual({});
  });

  it("leaves the cited extract's claims as they were with the two whole-type sources", async () => {
    // The cited extract holds the demolition's permit too: were the demolition source an
    // extract, that row would give a description only instead of its full claims.
    const demolition = JSON.parse(fixtureFile('datasf-permits-demolition.json').toString());
    const cited = [
      ...JSON.parse(fixtureFile('datasf-permits-cited.json').toString()),
      demolition[0]
    ];
    const asked = ['20000111784', '201901010001'];
    const citedPages: [string, Buffer][] = [
      ['datasf-permits-cited.asked.json', Buffer.from(JSON.stringify(asked))],
      ['datasf-permits-cited.page-000.json', Buffer.from(JSON.stringify(cited))]
    ];
    const wholeType = {
      'datasf-permits-demolition': fixtureFile('datasf-permits-demolition.json'),
      'datasf-permits-unit-change': fixtureFile('datasf-permits-unit-change.json')
    };
    const without = await buildEvidence(realOpts({ 'datasf-permits-cited': citedPages }));
    const before = [...allClaims(data, { sources: ['datasf-permits-cited'] })];
    const otherData = join(tmp, 'other-data');
    await buildEvidence(
      realOpts({ ...wholeType, 'datasf-permits-cited': citedPages }, { dataDir: otherData })
    );
    const after = [...allClaims(otherData, { sources: ['datasf-permits-cited'] })];
    expect(without.manifest.sources.map((s) => s.id)).toEqual(['datasf-permits-cited']);
    expect(before.some((c) => c.about.id === '201901010001' && c.event === 'completed')).toBe(true);
    expect(after).toEqual(before);
  });

  it('gives the same bytes, manifest included, when one fixture is built into two folders', async () => {
    const files = { ...SCOPE_FIXTURE, 'hand-outside-permits': null };
    const a = await buildEvidence(realOpts(files));
    const otherData = join(tmp, 'other-data');
    const b = await buildEvidence(realOpts(files, { dataDir: otherData }));
    expect(b.key).toBe(a.key);
    const sa = snapshot(data);
    expect(Object.keys(sa)).toContain('evidence/hand-outside-permits/all.ndjson.br');
    expect(Object.keys(sa)).toContain('evidence/manifest.json');
    expect(snapshot(otherData)).toEqual(sa);
    expect(sa['evidence/manifest.json']).toBeDefined();
    const text = readFileSync(join(evidenceDir(data), 'manifest.json'), 'utf8');
    expect(text).not.toMatch(/builtAt|\d{4}-\d{2}-\d{2}T\d{2}:/);
  });

  it('cannot run when a page is not a JSON array', async () => {
    const p = buildEvidence(realOpts({ 'datasf-housing-production': Buffer.from('{"rows": []}') }));
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow('datasf-housing-production');
    expect(snapshot(data)).toEqual({});
  });

  it('stops when a source has no reader or a reader no source', async () => {
    const reader = fakeReader('fake');
    const p = buildEvidence(opts([reader, fakeReader('stray')], [hand('fake'), hand('orphan')]));
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow(/orphan[\s\S]*stray|stray[\s\S]*orphan/);
    expect(reader.calls).toBe(0);
    expect(snapshot(data)).toEqual({});
  });
});

describe('the committed catalogue and READERS', () => {
  it('match: every source that makes claims has a reader and every reader a source', () => {
    expect(unmatched(base.catalogue, READERS)).toEqual([]);
  });

  it('splits the inspections by subject year and the yearly tables into one file', () => {
    const split = Object.fromEntries(READERS.map((r) => [r.id, r.split ?? 'key-year']));
    expect(split['datasf-inspections']).toBe('about-year');
    expect(split['census-bps-place-annual']).toBe('none');
    expect(split['hand-housing-inventory-2025-table2']).toBe('none');
    expect(split['hand-outside-permits']).toBe('none');
    expect(split['hand-office-allocations']).toBe('none');
    expect(split['hand-offices-lost']).toBe('none');
    expect(split['datasf-permits-newcon']).toBe('key-year');
  });

  it('reads the cited extract, the whole-type permit sources, the inspections, the uses, the office lists', () => {
    expect(READERS.map((r) => r.id).slice(-8)).toEqual([
      'datasf-permits-cited',
      'datasf-permits-demolition',
      'datasf-permits-unit-change',
      'datasf-inspections',
      'datasf-permits-use',
      'datasf-planning-floor-area',
      'hand-office-allocations',
      'hand-offices-lost'
    ]);
    expect(READERS.filter((r) => r.scopes === false).map((r) => r.id)).toEqual([
      'datasf-permits-cited',
      'datasf-permits-use',
      'datasf-planning-floor-area',
      'hand-office-allocations',
      'hand-offices-lost'
    ]);
  });
});
