import fs, { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GROUPS, SHARED } from '../groups/declare';
import type { GroupInput, SharedPart } from '../groups/part';
import type { SharedInput } from '../groups/shared';
import { declaredLock } from '../lib/declared-lock';
import { openDuck, type Duck } from '../lib/duck';
import { run } from '../lib/exec';
import { noteReads, recordReads, undeclaredReads } from '../lib/file-reads';
import { importClosure } from '../lib/import-closure';
import type { Lock } from '../lib/lock';
import { refuseRepositoryPath } from '../lib/repository-paths';
import { build } from '../steps/build';
import { candidateRows, type CandidateJob } from '../steps/options';
import { MINI } from './helpers';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const FUNDING = 'pipeline/enrichment/funding.json';
const MARKET = 'pipeline/enrichment/market.json';

/** What a test has a part of the build do on top of its own work. */
const planted = vi.hoisted(() => ({
  shared: null as (() => void) | null,
  simulation: null as ((lock: Lock) => unknown) | null,
  chunks: null as ((db: Duck) => Promise<unknown>) | null,
  map: null as ((i: GroupInput) => unknown) | null,
  /** The folder the simulation wrote its files to. */
  simulationDir: ''
}));
vi.mock('../groups/shared', async (original) => {
  const real = await original<typeof import('../groups/shared')>();
  return {
    ...real,
    runShared: async (i: SharedInput) => {
      planted.shared?.();
      return real.runShared(i);
    }
  };
});
vi.mock('../groups/simulation', async (original) => {
  const real = await original<typeof import('../groups/simulation')>();
  return {
    ...real,
    runSimulation: async (i: GroupInput, shared: SharedPart) => {
      planted.simulationDir = i.outDir;
      await planted.simulation?.(i.lock);
      return real.runSimulation(i, shared);
    }
  };
});
vi.mock('../steps/chunks', async (original) => {
  const real = await original<typeof import('../steps/chunks')>();
  return {
    ...real,
    writeChunks: async (...a: Parameters<typeof real.writeChunks>) => {
      await planted.chunks?.(a[0]);
      return real.writeChunks(...a);
    }
  };
});
vi.mock('../groups/map', async (original) => {
  const real = await original<typeof import('../groups/map')>();
  return {
    ...real,
    runMap: async (i: GroupInput, shared: SharedPart) => {
      const part = await real.runMap(i, shared);
      await planted.map?.(i);
      return part;
    }
  };
});
afterEach(() => {
  planted.shared = planted.simulation = planted.chunks = planted.map = null;
});

/** Builds the mini fixture without tiles; the message it stops with, and what it wrote whole. */
async function stopped(
  outRoot = mkdtempSync(join(tmpdir(), 'sfh-guards-'))
): Promise<{ error: string; saved: string[] }> {
  let error = '';
  try {
    await build({
      lockPath: join(MINI, 'sources.lock.json'),
      rawDir: join(MINI, 'raw'),
      rawByName: true,
      outRoot,
      derivedRoot: join(outRoot, 'derived'),
      datasetVersion: 'fixture-0',
      skipTiles: true
    });
  } catch (e) {
    error = (e as Error).message;
  }
  const saved = ['manifest.json', 'report.json'].filter((f) =>
    existsSync(join(outRoot, 'fixture-0', f))
  );
  return { error, saved };
}

describe('a build', () => {
  it('goes through when the groups read what they declare', async () => {
    expect(await stopped()).toEqual({ error: '', saved: ['manifest.json', 'report.json'] });
  });

  it('stops on a source the group does not declare', async () => {
    planted.simulation = (lock) => void lock.sources.find((s) => s.id === 'building-boxes')?.files;
    expect(await stopped()).toEqual({
      error: 'simulation reads source building-boxes, which it does not declare',
      saved: []
    });
  });

  it('stops on a shared table the group does not declare', async () => {
    planted.chunks = (db) => db.all('SELECT * FROM render_pieces');
    const { error, saved } = await stopped();
    expect(error).toMatch(/^simulation: .*Table with name render_pieces does not exist/);
    expect(saved).toEqual([]);
  });

  it('stops on every file the group does not declare, once it has run', async () => {
    planted.map = async () => {
      readFileSync(MARKET, 'utf8');
      await readFile(join(REPO_ROOT, FUNDING));
      existsSync('pipeline/enrichment/not-there.json');
    };
    const { error, saved } = await stopped();
    expect(error).toMatch(/map read pipeline\/enrichment\/funding\.json/);
    expect(error).toContain(MARKET);
    expect(error).toContain('pipeline/enrichment/not-there.json');
    expect(error).toContain('pipeline/groups/declare/map.ts');
    expect(saved).toEqual([]);
  });

  it('stops on a file only one of the groups may read, read in the shared part', async () => {
    planted.shared = () => void readFileSync(MARKET);
    const { error } = await stopped();
    expect(error).toMatch(/shared read pipeline\/enrichment\/market\.json/);
  });

  it('stops on a query that names a file of the repository', async () => {
    planted.chunks = (db) => db.all(`SELECT * FROM read_text('${FUNDING}')`);
    const { error, saved } = await stopped();
    expect(error).toMatch(/^simulation: .*pipeline\/enrichment\/funding\.json/);
    expect(saved).toEqual([]);
  });

  it('stops on a file the other group wrote, read or named in a query', async () => {
    planted.map = () => void existsSync(join(planted.simulationDir, 'transit.json'));
    const { error, saved } = await stopped();
    expect(error).toMatch(/^map read \S*simulation\/files\/transit\.json, which another part/);
    expect(saved).toEqual([]);

    planted.map = async () => {
      const db = await openDuck();
      try {
        await db.all(`SELECT size FROM read_text('${planted.simulationDir}/transit.json')`);
      } finally {
        db.close();
      }
    };
    expect((await stopped()).error).toMatch(/^map: .*transit\.json, which another part/);
  });

  it('stops on a file of a build put together before', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'sfh-guards-'));
    planted.map = () => void existsSync(join(outRoot, 'fixture-1/transit.json'));
    expect((await stopped(outRoot)).error).toMatch(/^map read \S*fixture-1\/transit\.json/);
  });

  it('lets a group read what it wrote itself', async () => {
    planted.map = (i) => void readFileSync(join(i.outDir, 'basemap.pmtiles'));
    expect((await stopped()).error).toBe('');
  });

  it('names what a part read that failed, with why it failed', async () => {
    planted.simulation = () => {
      existsSync(MARKET.replace('market', 'not-there'));
      throw new Error('no such rule');
    };
    const { error } = await stopped();
    expect(error).toMatch(/^simulation read pipeline\/enrichment\/not-there\.json/);
    expect(error).toContain('no such rule');
  });
});

describe('declaredLock', () => {
  const entry = (id: string): Lock['sources'][number] => ({
    id,
    files: [],
    retrievedAt: '2026-10-09T00:00:00.000Z',
    upstreamVersion: 'x',
    rowCount: 1,
    license: 'ODbL-1.0',
    homepage: 'https://example.org'
  });
  const whole: Lock = { sources: [entry('a'), entry('b')] };
  const lock = declaredLock(whole, 'simulation', ['a', 'gone']);
  const refusal = 'simulation reads source b, which it does not declare';

  it('keeps the entries in their places and the declared ones whole', () => {
    expect(lock.sources.map((s) => s.id)).toEqual(['a', 'b']);
    expect(lock.sources[0]).toBe(whole.sources[0]);
    expect(lock.sources.find((s) => s.id === 'gone')).toBeUndefined();
  });

  it('refuses anything of an undeclared one but its id', () => {
    const [, b] = lock.sources;
    expect(() => b.files).toThrow(refusal);
    expect(() => b.label).toThrow(refusal);
    expect(() => ({ ...b })).toThrow(refusal);
    expect(() => 'files' in b).toThrow(refusal);
    expect(() => JSON.stringify(lock)).toThrow(refusal);
    expect(() => Object.entries(b)).toThrow(refusal);
    expect(() => {
      for (const key in b) void key;
    }).toThrow(refusal);
  });

  describe('of an entry that a command made', () => {
    const made = (id: string): Lock['sources'][number] => ({
      ...entry(id),
      files: ['inputs.json', 'made.parquet'].map((name) => ({
        url: `derived:${id}/${name}`,
        sha256: name,
        bytes: 1,
        archiveKey: `sources/${name}`,
        name: `${id}/${name}`
      }))
    });
    const from: Lock = { sources: [made('building-boxes'), made('building-fronts')] };
    const [boxes, fronts] = declaredLock(
      from,
      'map',
      from.sources.map((s) => s.id)
    ).sources;

    it('gives its id and its products', () => {
      expect(boxes.id).toBe('building-boxes');
      const product = boxes.files.find((f) => f.name === 'building-boxes/made.parquet');
      expect(product?.sha256).toBe('made.parquet');
    });

    it.each(['url', 'bytes', 'archiveKey'] as const)("refuses a product's %s", (field) => {
      const product = boxes.files.find((f) => f.name === 'building-boxes/made.parquet')!;
      expect(() => product[field]).toThrow(
        `map reads made.parquet (${field}) of building-boxes, which its key leaves out`
      );
    });

    it.each(['upstreamVersion', 'retrievedAt', 'rowCount', 'license'] as const)(
      'refuses its %s, which no key counts, and names readOf',
      (field) => {
        expect(() => boxes[field]).toThrow(
          `map reads ${field} of building-boxes, which its key leaves out: ` +
            'add it to readOf in pipeline/lib/group-key.ts'
        );
      }
    );

    it('refuses its inputs.json, and to be copied whole', () => {
      const inputs = boxes.files.find((f) => f.name === 'building-boxes/inputs.json')!;
      expect(() => inputs.sha256).toThrow(
        'map reads inputs.json (sha256) of building-boxes, which its key leaves out'
      );
      expect(() => ({ ...boxes })).toThrow(/of building-boxes, .* readOf/);
      expect(() => JSON.stringify(boxes)).toThrow(/of building-boxes, .* readOf/);
      expect(() => structuredClone(boxes)).toThrow(/of building-boxes, .* readOf/);
    });

    it("gives the fronts' row count, which the map's key counts", () => {
      expect(fronts.rowCount).toBe(1);
      expect(() => fronts.upstreamVersion).toThrow(/upstreamVersion of building-fronts/);
    });
  });

  it('names the part and the source when an undeclared one is cloned or posted', () => {
    expect(() => structuredClone(lock)).toThrow(refusal);
    const { port1, port2 } = new MessageChannel();
    try {
      expect(() => port1.postMessage({ lock })).toThrow(refusal);
    } finally {
      port1.close();
      port2.close();
    }
  });
});

describe('recordReads', () => {
  const reading = (act: () => unknown, ignore: string[] = []) =>
    recordReads({ root: REPO_ROOT, ignore }, async () => act());

  it('sees named, default and promise reads', async () => {
    const { value, read } = await reading(async () => {
      readFileSync('package.json');
      fs.statSync(join(REPO_ROOT, 'README.md'));
      await readFile(pathToFileURL(join(REPO_ROOT, 'LICENSE')));
      await fsPromises.stat(Buffer.from('.nvmrc'));
      await (await fs.promises.open('.npmrc', 'r')).close();
      return 7;
    });
    expect(value).toBe(7);
    expect(read).toEqual(['.npmrc', '.nvmrc', 'LICENSE', 'README.md', 'package.json']);
  });

  it('sees streams, copies, lists, links and a file that is not there', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-reads-'));
    const { read } = await reading(async () => {
      for await (const chunk of fs.createReadStream('package.json')) void chunk;
      fs.copyFileSync('LICENSE', join(dir, 'copy'));
      fs.cpSync('README.md', join(dir, 'readme'));
      fs.symlinkSync(join(REPO_ROOT, '.nvmrc'), join(dir, 'link'));
      readdirSync('pipeline/sql');
      existsSync('pipeline/none.json');
      await new Promise((done) => fs.readFile('.npmrc', done));
    });
    expect(read).toEqual([
      '.npmrc',
      '.nvmrc',
      'LICENSE',
      'README.md',
      'package.json',
      'pipeline/none.json',
      'pipeline/sql'
    ]);
  });

  it('sees a search for file names', async () => {
    const { read } = await reading(() => fs.globSync('*.json', { cwd: 'pipeline/enrichment' }));
    expect(read).toContain('pipeline/enrichment/*.json');
  });

  it('leaves out packages, build output, the caches, the given folders and what is outside', async () => {
    const { read } = await reading(() => {
      for (const file of [
        'node_modules/x/package.json',
        'pipeline/out/v/manifest.json',
        'pipeline/.cache/derived/v/permits.parquet',
        'pipeline/test/fixtures/mini/raw/a.csv',
        join(tmpdir(), 'x'),
        '../package.json'
      ])
        existsSync(file);
      existsSync('pipeline/out/../cli.ts');
      existsSync('pipeline/outline.ts');
    }, [join(MINI, 'raw')]);
    expect(read).toEqual(['pipeline/cli.ts', 'pipeline/outline.ts']);
  });

  it('puts fs back after a run that throws', async () => {
    const before = [fs.readFileSync, readFileSync, fs.promises.readFile, readFile];
    let during: unknown[] = [];
    const failed = reading(() => {
      during = [fs.readFileSync, readFileSync, fs.promises.readFile, readFile];
      throw new Error('stopped');
    });
    await expect(failed).rejects.toThrow('stopped');
    during.forEach((f, i) => expect(f).not.toBe(before[i]));
    expect([fs.readFileSync, readFileSync, fs.promises.readFile, readFile]).toEqual(before);
    expect((await reading(() => existsSync('LICENSE'))).read).toEqual(['LICENSE']);
  });

  it('refuses a second recording and keeps the first', async () => {
    const { read } = await reading(async () => {
      await expect(reading(() => 1)).rejects.toThrow('already being recorded');
      existsSync('LICENSE');
    });
    expect(read).toEqual(['LICENSE']);
  });

  it('takes the reads a worker lists, and drops them when nothing is recorded', async () => {
    noteReads(['README.md']);
    const { read } = await reading(() => noteReads(['LICENSE', 'pipeline/out/v/a.json']));
    expect(read).toEqual(['LICENSE']);
  });

  it('a read in the options worker is seen', async () => {
    const e2e = 'e2e/fixtures/data/fixture-0';
    const job: CandidateJob = {
      id: 'none',
      existingUnits: 0,
      existingFloorAreaM2: 0,
      existingStories: 0,
      eligible: true
    };
    const { read } = await reading(
      () => candidateRows(e2e, [job], 2, { alsoRead: join(REPO_ROOT, FUNDING) }),
      [e2e]
    );
    expect(read).toEqual([FUNDING]);
  });

  it('a read in an options worker that fails is seen', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'sfh-no-chunks-'));
    const { read } = await reading(async () => {
      const rows = candidateRows(empty, [], 1, { alsoRead: join(REPO_ROOT, FUNDING) });
      await expect(rows).rejects.toThrow('ENOENT');
    });
    expect(read).toEqual([FUNDING]);
  });

  it('counts what is in the folders of others, by its whole path, in a worker too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-others-'));
    const { read } = await recordReads(
      { root: REPO_ROOT, ignore: [join(dir, 'mine')], others: [join(dir, 'theirs')] },
      async () => {
        existsSync(join(dir, 'mine/a'));
        existsSync(join(dir, 'theirs/a'));
        const rows = candidateRows(join(dir, 'mine'), [], 1, { alsoRead: join(dir, 'theirs/b') });
        await expect(rows).rejects.toThrow('ENOENT');
      }
    );
    expect(read).toEqual([join(dir, 'theirs/a'), join(dir, 'theirs/b')]);
  });
});

describe('undeclaredReads', () => {
  it('lists what is not declared, and in a live build the fixture too', () => {
    const read = ['a.ts', `${MINI}/enrichment/ami.json`, 'pipeline/test/fixtures/minimal.json'];
    expect(undeclaredReads(read, ['a.ts'], 'live')).toEqual(read.slice(1));
    expect(undeclaredReads(read, ['a.ts'], 'fixture')).toEqual(read.slice(2));
  });
});

describe('refuseRepositoryPath', () => {
  const refuse = (text: string) => () => refuseRepositoryPath(text, REPO_ROOT);

  it.each([
    `SELECT * FROM read_csv('pipeline/enrichment/sb79-exemptions.csv')`,
    `SELECT * FROM read_csv(['/tmp/a.csv', '${REPO_ROOT}/pipeline/enrichment/a.csv'])`,
    `SELECT * FROM './pipeline/enrichment/funding.json'`,
    `SELECT * FROM "pipeline/enrichment/funding.json"`,
    `SELECT * FROM read_text($$pipeline/enrichment/funding.json$$)`,
    `SELECT * FROM read_json('file://${REPO_ROOT}/${FUNDING}')`,
    `SELECT * FROM glob('pipeline/enrichment/*.json')`,
    `SELECT * FROM glob('*/enrichment/funding.json')`,
    `SELECT * FROM read_json('package.json')`,
    `-- the lot's area\nSELECT * FROM read_text('${FUNDING}')`,
    `SELECT 'it''s' FROM read_text('${FUNDING}')`,
    `SELECT * FROM read_text('pipeline/out/../enrichment/funding.json')`,
    `COPY t FROM '~/${relative(homedir(), join(REPO_ROOT, FUNDING))}'`,
    FUNDING,
    join(REPO_ROOT, FUNDING)
  ])('refuses %s', (text) => {
    expect(refuse(text)).toThrow(/names \S+, which a build cannot see it read/);
  });

  it('allows the raw cache, out/ and .cache/', () => {
    for (const file of [
      join(homedir(), '.cache/sfhousing/raw/abc'),
      join(REPO_ROOT, 'pipeline/out/v/parcels/1.json'),
      'pipeline/.cache/derived/v/permits.parquet',
      join(tmpdir(), 'shared.duckdb')
    ])
      expect(refuse(`SELECT * FROM read_parquet('${file}')`)).not.toThrow();
    const raw = join(MINI, 'raw');
    const text = `SELECT * FROM read_csv('${raw}/a.csv')`;
    expect(refuse(text)).toThrow(MINI);
    expect(() => refuseRepositoryPath(text, REPO_ROOT, { allowed: [raw] })).not.toThrow();
  });

  it('takes data for data', () => {
    for (const value of [
      'N/A',
      '.',
      '..',
      '.5',
      '37.77',
      '/',
      'src',
      'docs',
      '*',
      '[^0-9.]',
      'a.b',
      '*.5',
      '2*.5',
      '[1].5',
      '[1.5',
      '{}.json',
      '{a}/b.c'
    ])
      expect(refuse(`INSERT INTO t VALUES ('${value}', CAST('0.05' AS DOUBLE))`)).not.toThrow();
    expect(refuse(`-- see ${FUNDING}\n/* and 'package.json' */ SELECT 1`)).not.toThrow();
  });

  it('reads a very long text, and what is named after it', () => {
    const long = "x''y".repeat(6_000_000);
    expect(refuse(`INSERT INTO t VALUES ('${long}')`)).not.toThrow();
    expect(refuse(`INSERT INTO t SELECT '${long}' FROM read_text('${FUNDING}')`)).toThrow(FUNDING);
  });

  it('reads on after a quote that is not closed', () => {
    expect(refuse(`SELECT "a FROM read_text('${FUNDING}')`)).toThrow(FUNDING);
    expect(refuse(`SELECT $1, $a$${FUNDING}$a$`)).toThrow(FUNDING);
  });

  it('no SQL file names a repository path', () => {
    const files = readdirSync('pipeline/sql');
    expect(files.length).toBeGreaterThan(10);
    for (const f of files)
      expect(refuse(readFileSync(join('pipeline/sql', f), 'utf8'))).not.toThrow();
  });
});

describe('queries and programs', () => {
  const guarded = (act: () => Promise<unknown>) =>
    recordReads({ root: REPO_ROOT, ignore: [] }, act).then(() => null);
  const unseen = /cannot see it read/;

  it('are refused a repository file while a group runs, and only then', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-duck-'));
    writeFileSync(join(dir, 'a.txt'), 'x');
    const db = await openDuck();
    try {
      const query = `SELECT size FROM read_text('${FUNDING}')`;
      await expect(guarded(() => db.all(query))).rejects.toThrow(unseen);
      await expect(guarded(() => db.run(query))).rejects.toThrow(unseen);
      expect(await guarded(() => db.all(`FROM read_text('${dir}/a.txt')`))).toBeNull();
      expect(await db.all(query)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it.each([
    ['cat', [FUNDING], undefined],
    ['cat', [join(REPO_ROOT, FUNDING)], undefined],
    ['cat', [`--input=${FUNDING}`], undefined],
    ['cat', [`-i${join(REPO_ROOT, FUNDING)}`], undefined],
    ['cat', ['funding.json'], join(REPO_ROOT, 'pipeline/enrichment')],
    ['pipeline/lidar-raster/x.sh', [], undefined]
  ])('a program is refused: %s %j in %s', async (cmd, args, cwd) => {
    await expect(guarded(() => run(cmd, args, { cwd }))).rejects.toThrow(unseen);
  });

  it('a program runs in a folder outside, on names the repository has too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-exec-'));
    writeFileSync(join(dir, 'package.json'), 'x');
    let out = '';
    await guarded(async () => (out = (await run('cat', ['package.json'], { cwd: dir })).stdout));
    expect(out).toBe('x');
  });
});

describe('reads no guard sees', () => {
  it('no module keeps a function of fs from before a run, or opens files another way', () => {
    const closure = importClosure(
      REPO_ROOT,
      [SHARED, GROUPS.simulation, GROUPS.map].flatMap((d) => d.entries)
    );
    const hidden =
      /=\s*(fs|fs\.promises|promises)\.\w+\s*[;,]|\bpromisify\(|\.native\(|node:sqlite|\bsharp\(['"`]/;
    expect(closure.filter((f) => hidden.test(readFileSync(join(REPO_ROOT, f), 'utf8')))).toEqual([
      // It lists the repository's folders for its own use.
      'pipeline/lib/repository-paths.ts'
    ]);
  });
});
