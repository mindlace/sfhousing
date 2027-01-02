import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GroupInput } from '../groups/part';
import { CHECK_FILES_OF, saveGroup } from '../groups/saved';
import { addressFiles, namesUnder, type AddressedFile } from '../lib/content-address';
import type { RunResult } from '../lib/exec';
import { groupKey } from '../lib/group-key';
import { treeReader, type ReadFile } from '../lib/import-closure';
import { readLock } from '../lib/lock';
import { checksFiles, checksKey, passFile, recordedPass, runChecks } from '../steps/checks';
import { MADE_WITH, newCache, runShared, runSimulation, tmp } from './helpers/fake-groups';
import { writeTowerTree } from './helpers/tower-tree';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const VERSION = '2026-12-24-0123abcd';
const SIMULATION = '0123456789abcdef';
const KEY = checksKey(REPO_ROOT, SIMULATION);
const SCRIPTS = ['scripts/record-check.ts', 'scripts/effect-audit.ts', 'scripts/reach-check.ts'];

const ownCache = process.env.SFH_CACHE_DIR;
let outRoot = '';
let derivedRoot = '';
beforeEach(() => {
  newCache();
  outRoot = tmp('checks-out');
  derivedRoot = tmp('checks-derived');
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
});

/** Puts a dataset's manifest under the test's `out/`. */
function manifest(over: object = { groups: { simulation: SIMULATION, map: 'fedcba9876543210' } }) {
  const golden = join(import.meta.dirname, 'fixtures/mini/golden/manifest.json');
  const text = readFileSync(golden, 'utf8').replaceAll('/data/fixture-0/', `/data/${VERSION}/`);
  mkdirSync(join(outRoot, VERSION), { recursive: true });
  const made = { ...JSON.parse(text), datasetVersion: VERSION, ...over };
  writeFileSync(join(outRoot, VERSION, 'manifest.json'), JSON.stringify(made));
}

/** The fields of a manifest that names `files`, a simulation's, by content. */
function naming(files: readonly AddressedFile[]) {
  const url = (name: string) => files.find((f) => f.name === name)?.url;
  const scenario = (file: string) => url(`scenarios/fzp/${file}`);
  return {
    groups: { simulation: SIMULATION, map: 'fedcba9876543210' },
    neighborhoods: url('neighborhoods.geojson'),
    transit: url('transit.json'),
    scenarios: {
      fzp: {
        parcels: scenario('parcels.bin'),
        projects: scenario('projects.json'),
        calibration: scenario('calibration.json'),
        options: scenario('options.bin')
      }
    },
    chunks: files
      .filter((f) => f.name.startsWith('parcels/'))
      .map((f) => ({
        cellId: f.name.slice('parcels/'.length, -'.json'.length),
        bbox: [-122.5, 37.7, -122.4, 37.8],
        url: f.url,
        parcelCount: 1
      }))
  };
}

/** The addresses of the files in the test's `out/`. */
const addressed = () => {
  const dir = join(outRoot, VERSION);
  return addressFiles(
    dir,
    namesUnder(dir).filter((name) => name !== 'manifest.json')
  );
};

/**
 * Keeps what is in the test's folders as the simulation, as `build --force` does, and writes the
 * manifest that names it.
 */
async function kept() {
  const from = { outDir: join(outRoot, VERSION), workingDir: join(derivedRoot, VERSION) };
  const files = await addressed();
  manifest(naming(files));
  const input = { outDir: tmp('part'), workingDir: tmp('part') } as GroupInput;
  await saveGroup(
    {
      schema: 1,
      group: 'simulation',
      key: SIMULATION,
      files,
      checkFiles: await addressFiles(from.workingDir, [...CHECK_FILES_OF.simulation]),
      part: await runSimulation(input, await runShared()),
      packages: MADE_WITH
    },
    from
  );
}

/** Builds a dataset into the test's folders: its manifest and its simulation, which is kept. */
async function built() {
  const input = { outDir: join(outRoot, VERSION), workingDir: join(derivedRoot, VERSION) };
  await runSimulation(input as GroupInput, await runShared());
  mkdirSync(join(input.outDir, 'scenarios/fzp'), { recursive: true });
  for (const name of ['parcels.bin', 'projects.json', 'calibration.json', 'options.bin'])
    writeFileSync(join(input.outDir, 'scenarios/fzp', name), name);
  await kept();
}

/** The record under `key` as it was written, or null. */
const record = (key = KEY) =>
  existsSync(passFile(key))
    ? (JSON.parse(readFileSync(passFile(key), 'utf8')) as Record<string, unknown>)
    : null;

const PASS: RunResult = { stdout: 'fine\n', stderr: '', code: 0 };
/**
 * Runs the command on the built dataset, each script ending as `ends` says, else with a pass, and
 * the towers as `towers` does.
 */
async function checked(
  ends: Partial<Record<string, RunResult | Error>> = {},
  meanwhile: () => void = () => {},
  towers: () => Promise<0 | 1 | 2> = async () => 0
) {
  const ran: { cmd: string; args: string[]; cwd?: string }[] = [];
  const lines: string[] = [];
  const code = await runChecks({
    version: VERSION,
    outRoot,
    derivedRoot,
    log: (line) => void lines.push(line),
    towers,
    run: async (cmd, args, opts) => {
      meanwhile();
      ran.push({ cmd, args, cwd: opts?.cwd });
      const end = ends[SCRIPTS.find((s) => args.includes(s))!] ?? PASS;
      if (end instanceof Error) throw end;
      return end;
    }
  });
  return { code, ran, lines, said: lines.join('\n') };
}

describe('runChecks', () => {
  it('runs the three and the towers at once', async () => {
    await built();
    const releases = new Map<string, () => void>();
    const started = Promise.withResolvers<void>();
    const ended: string[] = [];
    const held = async (name: string) => {
      const release = Promise.withResolvers<void>();
      releases.set(name, release.resolve);
      if (releases.size === SCRIPTS.length + 1) started.resolve();
      await release.promise;
      ended.push(name);
    };
    const done = runChecks({
      version: VERSION,
      outRoot,
      derivedRoot,
      log: () => {},
      towers: async () => {
        await held('towers');
        return 0;
      },
      run: async (_, args) => {
        await held(SCRIPTS.find((s) => args.includes(s))!);
        return PASS;
      }
    });
    await started.promise;
    expect([...releases.keys()].sort()).toEqual([...SCRIPTS, 'towers'].sort());
    expect(ended).toEqual([]);
    for (const release of releases.values()) release();
    expect(await done).toBe(0);
  });

  it('runs each script on the built dataset, from the root of the repository', async () => {
    await built();
    const { ran } = await checked();
    expect(ran).toEqual(
      SCRIPTS.map((script) => ({
        cmd: 'npx',
        args: ['tsx', script, join(outRoot, VERSION)],
        cwd: REPO_ROOT
      }))
    );
  });

  it('records a pass only when all three exit 0', async () => {
    await built();
    for (const script of SCRIPTS) {
      const { code, said } = await checked({ [script]: { stdout: 'a miss', stderr: '', code: 1 } });
      expect(code, script).toBe(1);
      expect(said).toContain('nothing is recorded');
      expect(record()).toBeNull();
    }
    const { code, said } = await checked();
    expect(code).toBe(0);
    expect(record()).not.toBeNull();
    expect(said).toContain(passFile(KEY));
  });

  it("prints each check's output whole, in the fixed order", async () => {
    await built();
    const long = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
    const { lines, code } = await checked({
      [SCRIPTS[2]]: { stdout: 'reached\n', stderr: 'a warning\n', code: 0 },
      [SCRIPTS[1]]: { stdout: `${long}\n`, stderr: '', code: 1 },
      [SCRIPTS[0]]: { stdout: '', stderr: 'record-check: no dataset', code: 2 }
    });
    expect(lines.slice(1, -1)).toEqual([
      'record check: could not run',
      'record-check: no dataset',
      'effect audit: did not pass',
      long,
      'reach check: passed',
      'reached',
      'a warning'
    ]);
    expect(code).toBe(2);
  });

  it.each([
    ['exits 2', { stdout: '', stderr: 'no dataset', code: 2 }],
    ['exits with another code', { stdout: '', stderr: 'npx: not found', code: 127 }],
    // Node ends with 1 too for an error nobody caught, and so reads a check that was killed.
    ['stops with 1 before it prints its report', { stdout: '', stderr: 'SyntaxError', code: 1 }],
    ['cannot be started', new Error('refused')]
  ])('gives 2, not a miss, when a check %s', async (_, end) => {
    await built();
    const { code, said } = await checked({ [SCRIPTS[1]]: end });
    expect(code).toBe(2);
    expect(said).toContain('effect audit: could not run');
    expect(said).toContain(end instanceof Error ? end.message : end.stderr);
    expect(said).toContain('reach check: passed');
    expect(record()).toBeNull();
  });

  it('runs nothing when the pass is recorded', async () => {
    await built();
    await checked();
    const { code, ran, lines } = await checked();
    expect(code).toBe(0);
    expect(ran).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`simulation ${SIMULATION}`);
    expect(lines[0]).toContain(passFile(KEY));
  });

  it('runs the towers too when the pass of the three is recorded', async () => {
    await built();
    await checked();
    let times = 0;
    for (const end of [0, 1, 2] as const) {
      const { code, ran } = await checked({}, undefined, async () => {
        times++;
        return end;
      });
      expect({ code, ran }).toEqual({ code: end, ran: [] });
    }
    expect(times).toBe(3);
  });

  const MISS: RunResult = { stdout: 'a miss', stderr: '', code: 1 };
  const STOP: RunResult = { stdout: '', stderr: 'no dataset', code: 2 };
  it.each([
    [PASS, 1, 1],
    [PASS, 2, 2],
    [MISS, 0, 1],
    [MISS, 2, 2],
    [STOP, 1, 2]
  ] as const)('with a check that gives %o and towers %i, gives %i', async (end, towers, code) => {
    await built();
    const did = await checked({ [SCRIPTS[0]]: end }, undefined, async () => towers);
    expect(did.code).toBe(code);
    // The two are recorded apart, so the towers cost the three nothing.
    expect(record() !== null).toBe(end === PASS);
  });

  it("prints the towers' output after that of the three, and keeps their pass", async () => {
    await built();
    const root = tmp('checks-towers');
    for (const script of SCRIPTS) {
      mkdirSync(join(root, 'scripts'), { recursive: true });
      writeFileSync(join(root, script), 'export {};\n');
    }
    writeTowerTree(root);
    const lines: string[] = [];
    const code = await runChecks({
      version: VERSION,
      outRoot,
      derivedRoot,
      repoRoot: root,
      log: (line) => void lines.push(line),
      run: async (cmd) => (cmd === 'npm' ? { ...MISS, stdout: 'FAIL a tower' } : PASS)
    });
    expect(code).toBe(1);
    const at = (text: string) => lines.findIndex((line) => line.includes(text));
    expect(at('reach check: passed')).toBeGreaterThan(0);
    expect(at('FAIL a tower')).toBeGreaterThan(at('reach check: passed'));
    expect(record(checksKey(root, SIMULATION))).not.toBeNull();
  });

  it.each([
    ['is not whole', () => '{"schema":1'],
    ['is of another key', () => JSON.stringify({ ...record(), key: 'f'.repeat(16) })],
    ['has no hash of the files', () => JSON.stringify({ ...record(), files: undefined })],
    ['has no versions', () => JSON.stringify({ ...record(), packages: undefined })]
  ])('runs them again when the record %s', async (_, text) => {
    await built();
    await checked();
    const whole = record();
    writeFileSync(passFile(KEY), text());
    expect((await checked()).ran).toHaveLength(3);
    expect(record()).toMatchObject({ key: KEY, files: whole!.files, packages: whole!.packages });
  });

  it.each([
    ['published file', () => join(outRoot, VERSION, 'transit.json')],
    ['file of the record check', () => join(derivedRoot, VERSION, 'record-targets.json')]
  ])('a pass does not count for another %s under the same key', async (_, file) => {
    await built();
    await checked();
    const before = record()!.files;
    writeFileSync(file(), '{"other":1}');
    await kept();
    expect((await checked()).ran).toHaveLength(3);
    expect(record()!.files).not.toBe(before);
    expect((await checked()).ran).toEqual([]);
  });

  describe.each([
    ['published file', () => join(outRoot, VERSION, 'scenarios/fzp/options.bin')],
    ['file of the record check', () => join(derivedRoot, VERSION, 'project-histories.json')]
  ])('a %s that is not the saved one', (_, file) => {
    beforeEach(async () => {
      await built();
      writeFileSync(file(), '{"s":1}');
      await kept();
    });
    it('starts nothing, with a pass recorded too', async () => {
      const edits = [() => writeFileSync(file(), '{"s":2}'), () => rmSync(file())];
      for (const edit of [...edits, ...edits]) {
        writeFileSync(file(), '{"s":1}');
        edit();
        const { code, ran, said } = await checked();
        expect(code).toBe(2);
        expect(ran).toEqual([]);
        expect(said).toContain(file());
        expect(said).toMatch(/rebuild/);
        writeFileSync(file(), '{"s":1}');
        expect((await checked()).code).toBe(0);
      }
    });
    it('records nothing when it changed while they ran', async () => {
      const { code, ran, lines } = await checked({}, () => writeFileSync(file(), '{"s":2}'));
      expect(code).toBe(2);
      expect(ran).toHaveLength(3);
      expect(lines.at(-1)).toContain(file());
      expect(lines.at(-1)).toMatch(/nothing is recorded/);
      expect(record()).toBeNull();
    });
  });

  describe('a manifest and a list that do not name the same files', () => {
    const OPTIONS = 'scenarios/fzp/options.bin';
    const without = (files: AddressedFile[], name: string) => files.filter((f) => f.name !== name);
    const cases: [string, string, (files: AddressedFile[]) => void][] = [
      [
        'leaves out an optional file',
        OPTIONS,
        (files) => manifest(naming(without(files, OPTIONS)))
      ],
      [
        'leaves out a parcel file',
        'parcels/10_20.json',
        (files) => manifest(naming(without(files, 'parcels/10_20.json')))
      ],
      [
        'has another address',
        'transit.json',
        (files) => manifest({ ...naming(files), transit: `/data/files/${'a'.repeat(64)}.json` })
      ],
      [
        'names a file the list does not have',
        'scenarios/fzp/cars.bin',
        (files) => {
          const { scenarios, ...rest } = naming(files);
          const cars = `/data/files/${'a'.repeat(64)}.bin`;
          manifest({ ...rest, scenarios: { fzp: { ...scenarios.fzp, cars } } });
        }
      ]
    ];
    it.each(cases)(
      'starts nothing when the manifest %s, with a pass too',
      async (_, name, edit) => {
        await built();
        const files = await addressed();
        await checked();
        edit(files);
        const { code, ran, said } = await checked();
        expect(code).toBe(2);
        expect(ran).toEqual([]);
        expect(said).toContain(name);
        expect(said).toMatch(/rebuild/);
      }
    );
    it.each(cases)('records nothing when by the end it %s', async (_, name, edit) => {
      await built();
      const files = await addressed();
      const { code, ran, lines } = await checked({}, () => edit(files));
      expect(code).toBe(2);
      expect(ran).toHaveLength(3);
      expect(lines.at(-1)).toContain(name);
      expect(lines.at(-1)).toMatch(/nothing is recorded/);
      expect(record()).toBeNull();
    });
    it('records nothing when the manifest cannot be read by the end', async () => {
      await built();
      const file = join(outRoot, VERSION, 'manifest.json');
      const { code, lines } = await checked({}, () => writeFileSync(file, '{'));
      expect(code).toBe(2);
      expect(lines.at(-1)).toContain(file);
      expect(record()).toBeNull();
    });
  });

  it('runs nothing when the simulation is not saved or is damaged', async () => {
    manifest();
    const none = await checked();
    expect(none.code).toBe(2);
    expect(none.said).toMatch(/not saved on this machine.*rebuild/);
    await built();
    const copy = join(process.env.SFH_CACHE_DIR!, 'products/simulation', SIMULATION);
    writeFileSync(join(copy, 'files/transit.json'), 'x');
    const damaged = await checked();
    expect(damaged.code).toBe(2);
    expect(damaged.said).toMatch(/is damaged: transit\.json/);
    expect([...none.ran, ...damaged.ran]).toEqual([]);
  });

  it('records what ran the checks, and names what is another when the pass is used', async () => {
    await built();
    await checked();
    const packages = record()!.packages as Record<string, string>;
    expect(packages).toMatchObject({
      node: process.versions.node,
      platform: `${process.platform}-${process.arch}`
    });
    for (const name of ['clipper2-ts', 'fflate', 'kdbush', 'zod'])
      expect(packages[name], name).toMatch(/^\d/);
    const older = { ...packages, zod: '1.0.0', node: '20.0.0' };
    writeFileSync(passFile(KEY), JSON.stringify({ ...record(), packages: older }));
    const { code, ran, lines } = await checked();
    expect(code).toBe(0);
    expect(ran).toEqual([]);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(
      `node 20.0.0 (here ${process.versions.node}), zod 1.0.0 (here ${packages.zod})`
    );
  });

  it('records nothing when their code changed while they ran', async () => {
    await built();
    const root = mkdtempSync(join(tmpdir(), 'sfh-checks-tree-'));
    mkdirSync(join(root, 'scripts'));
    for (const script of SCRIPTS) writeFileSync(join(root, script), 'export {};\n');
    const lines: string[] = [];
    const code = await runChecks({
      version: VERSION,
      outRoot,
      derivedRoot,
      repoRoot: root,
      log: (line) => void lines.push(line),
      towers: async () => 0,
      run: async () => {
        writeFileSync(join(root, SCRIPTS[0]), 'export const edited = 1;\n');
        return PASS;
      }
    });
    expect(code).toBe(2);
    expect(lines.at(-1)).toMatch(/changed while they ran/);
    expect(record(checksKey(root, SIMULATION))).toBeNull();
  });

  it('runs nothing for a dataset that is not built or names no groups', async () => {
    const none = await checked();
    expect(none.code).toBe(2);
    expect(none.said).toContain(`no built dataset ${VERSION}`);
    manifest({});
    const older = await checked();
    expect(older.code).toBe(2);
    expect(older.said).toMatch(/names no groups/);
    expect([...none.ran, ...older.ran]).toEqual([]);
  });
});

describe('checksKey', () => {
  const tree = treeReader(REPO_ROOT);
  const lock = readLock(join(REPO_ROOT, 'pipeline/sources.lock.json'));
  /** The tree with a line more in `file`, which has to be there. */
  const edited = (file: string): ReadFile => {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8');
    return (path) => (path === file ? `${text}\n// edited\n` : tree(path));
  };
  /** The key of a tree as the command and the upload find it: its own simulation, then the code. */
  const keyOf = (read: ReadFile = tree) =>
    checksKey(REPO_ROOT, groupKey(REPO_ROOT, 'simulation', lock, read).key, read);
  const today = keyOf();

  it('is 16 hex, and another for another simulation', () => {
    expect(today).toMatch(/^[0-9a-f]{16}$/);
    expect(checksKey(REPO_ROOT, SIMULATION)).toBe(KEY);
    expect(checksKey(REPO_ROOT, 'f'.repeat(16))).not.toBe(KEY);
  });

  it.each([
    'src/lib/sim/world/stage.ts',
    'src/lib/game/catalogue/rounds.ts',
    'scripts/reach-check.ts',
    'scripts/money-monotone.ts',
    'scripts/effect-audit-verdicts.ts',
    'scripts/record-check-accepted.ts'
  ])('an engine edit asks for the checks again: %s', (file) => {
    // None of them is in the simulation's own key.
    expect(groupKey(REPO_ROOT, 'simulation', lock, edited(file)).key).toBe(
      groupKey(REPO_ROOT, 'simulation', lock).key
    );
    expect(keyOf(edited(file))).not.toBe(today);
  });

  it('an edit of the data does too', () => {
    expect(keyOf(edited('pipeline/enrichment/funding.json'))).not.toBe(today);
  });

  it.each([
    'pipeline/config/map.ts',
    'pipeline/groups/map.ts',
    'pipeline/steps/mesh-tiles.ts',
    'pipeline/sql/77_low_export.sql',
    'src/lib/data/mesh-tile.ts',
    'pipeline/steps/fronts.ts',
    'pipeline/lib/fronts/artifact.ts',
    'pipeline/lib/front-kit/house.ts',
    'pipeline/front-kit-config.ts',
    'pipeline/steps/upload.ts'
  ])('a map edit does not: %s', (file) => {
    expect(keyOf(edited(file))).toBe(today);
  });

  it('covers no file of the map but those the simulation has too', () => {
    const map = groupKey(REPO_ROOT, 'map', lock).files;
    const simulation = groupKey(REPO_ROOT, 'simulation', lock).files;
    const both = checksFiles(REPO_ROOT).filter((f) => map.includes(f) && !simulation.includes(f));
    expect(both).toEqual([]);
  });
});

it('a record lies beside the finished groups', () => {
  expect(passFile(KEY)).toBe(join(process.env.SFH_CACHE_DIR!, 'products/checks', `${KEY}.json`));
  expect(existsSync(passFile(KEY))).toBe(false);
  expect(recordedPass(KEY, 'a'.repeat(64))).toBeNull();
});
