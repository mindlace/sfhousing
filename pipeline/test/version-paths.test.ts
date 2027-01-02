import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import chreode, { browserSteps, towerSteps } from '../../chreode.config';
import viteConfig from '../../vite.config';
import clientConfig from '../../vite.config.client-test';
import {
  NODE_GROUPS,
  PIPELINE_GROUPS,
  TREE_SPECS,
  type SpecGroup
} from '../../vite.config.spec-groups';
import { TOWER_TESTS } from '../../vite.config.tower-tests';
import { keyFiles } from '../lib/version';
import { checksFiles } from '../steps/checks';
import { TOWER_DATA, towerCheckFiles } from '../steps/tower-check-files';
import { runtimeModules } from './helpers/import-walk';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

type Rules = NonNullable<typeof chreode.rules>;

const patterns = new Map<string, RegExp>();
/** Does `glob` match `file`? As chreode's: `*` within a folder, `**` through them, dotfiles too. */
function matches(glob: unknown, file: string): boolean {
  if (typeof glob !== 'string' || /[{?!]/.test(glob))
    throw new Error(`${String(glob)}: a pattern this test cannot read`);
  let pattern = patterns.get(glob);
  if (pattern === undefined) {
    const text = glob
      .replace(/[.+^${}()|[\]\\?]/g, '\\$&')
      .replace(/\*\*\/|\*\*|\*/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' })[m] ?? m);
    pattern = new RegExp(`^${text}$`);
    patterns.set(glob, pattern);
  }
  return pattern.test(file);
}

/** What signoff triggers for a change of `file`: the first rule that matches it says. */
function triggersOf(file: string, rules: Rules = chreode.rules ?? []): readonly string[] | null {
  const rule = rules.find((r) => [r.match].flat().some((glob) => matches(glob, file)));
  return rule ? rule.triggers : null;
}

describe('the files the dataset version covers', () => {
  it('every file in a key matches a chreode rule with the dataset step', () => {
    const files = keyFiles(REPO_ROOT);
    expect(files.length).toBeGreaterThan(200);
    expect(files.filter((f) => !triggersOf(f)?.includes('dataset'))).toEqual([]);
    expect(triggersOf('pipeline/sources.lock.json')).toContain('dataset');
  });

  it('code that only checks or moves files, and tests, run no dataset step', () => {
    const covered = keyFiles(REPO_ROOT);
    for (const file of [
      'pipeline/groups/list-problems.ts',
      'pipeline/groups/published.ts',
      'pipeline/groups/saved.ts',
      'pipeline/lib/content-upload.ts',
      'pipeline/lib/copy-file.ts',
      'pipeline/lib/r2.ts',
      'pipeline/steps/checks.ts',
      'pipeline/steps/compare.ts',
      'pipeline/steps/tower-checks.ts',
      'pipeline/steps/upload.ts',
      'pipeline/steps/verify.ts',
      'pipeline/test/version.test.ts'
    ]) {
      const triggers = triggersOf(file) ?? [];
      const suites = triggers.filter((t) => t.startsWith('specs:') || t.startsWith('pipeline'));
      expect(suites, file).toContain('specs:tree');
      expect(
        suites.some((t) => t.startsWith('pipeline')),
        file
      ).toBe(true);
      expect(
        triggers.filter((t) => !suites.includes(t)),
        file
      ).toEqual(['lint', 'check']);
      expect(covered).not.toContain(file);
    }
  });

  it("the checks' own scripts run test:pipeline:sim, which holds what their key covers", () => {
    const scripts = checksFiles(REPO_ROOT).filter((f) => f.startsWith('scripts/'));
    expect(scripts).toContain('scripts/effect-audit-verdicts.ts');
    expect(scripts.filter((f) => !triggersOf(f)?.includes('pipeline-sim'))).toEqual([]);
  });

  it("the assayer's program runs test:pipeline, whose assayer-commands runs it with its worker", () => {
    const program = [...filesOf(['rust/*/src/**/*.rs', 'rust/Cargo.lock']), 'scripts/assay'];
    expect(program).toContain('rust/assay/src/client.rs');
    expect(program.filter((f) => !triggersOf(f)?.includes('pipeline'))).toEqual([]);
  });

  it('the version chain imports node built-ins only, with .js extensions', () => {
    const chain = [...runtimeModules(REPO_ROOT, ['pipeline/lib/version.ts'], () => true)];
    expect(chain).toContain('pipeline/lib/group-key.ts');
    expect(chain).toContain('pipeline/groups/declare/map.ts');
    const odd = chain.flatMap((file) =>
      ts
        .preProcessFile(readFileSync(join(REPO_ROOT, file), 'utf8'), true, true)
        .importedFiles.map((i) => i.fileName)
        .filter((name) => !/^node:|^\.{1,2}\/.*\.js$/.test(name))
        .map((name) => `${name} in ${file}`)
    );
    expect(odd).toEqual([]);
  });
});

/** The files `globs` name, from the repository's root. */
const filesOf = (globs: readonly string[]): string[] =>
  globSync(globs, { cwd: REPO_ROOT }).filter((f) => statSync(join(REPO_ROOT, f)).isFile());

describe('a release', () => {
  const planned = (releasing: boolean, trigger: string) =>
    browserSteps(releasing)
      .filter(({ when }) => when.includes(trigger))
      .map(({ label }) => label);

  it('runs every browser test, by the file each release changes', () => {
    expect(triggersOf('.release-please-manifest.json')).toContain('release');
    for (const releasing of [true, false])
      expect(planned(releasing, 'release')).toEqual(['build:e2e', 'test:e2e']);
  });

  it('runs them all for any change of the app on its branch; another branch runs the short set', () => {
    expect(planned(true, 'e2e')).toContain('test:e2e');
    expect(planned(false, 'e2e')).toEqual(['build:e2e', 'test:e2e:signoff']);
    const short = browserSteps(true).find(({ label }) => label === 'test:e2e:signoff');
    expect(short).toMatchObject({ label: 'test:e2e:signoff', supersededBy: ['test:e2e'] });
  });
});

describe('the tower tests, a project and a signoff step of their own', () => {
  it('every file the tower tests read runs test:towers', () => {
    const tests = filesOf(TOWER_TESTS);
    expect(tests).toHaveLength(10);
    const read = towerCheckFiles(REPO_ROOT);
    expect(read).toEqual(
      expect.arrayContaining([
        ...tests,
        'pipeline/test/setup-cache-root.ts',
        'pipeline/sql/10_parcels.sql',
        'src/lib/solids/piece.ts'
      ])
    );
    for (const glob of TOWER_DATA)
      expect(
        read.filter((f) => matches(glob, f)),
        glob
      ).not.toEqual([]);
    const config = ['vite.config.ts', 'vite.config.spec-groups.ts', 'vite.config.tower-tests.ts'];
    expect([...read, ...config].filter((f) => !triggersOf(f)?.includes('towers'))).toEqual([]);
  });

  /** The tower steps that `triggers` plan, those superseded left out as chreode does. */
  const planned = (triggers: readonly string[]): string[] => {
    const due = chreode.steps.filter((s) => s.when.some((t) => triggers.includes(t)));
    const labels = new Set(due.map((s) => s.label));
    return due
      .filter((s) => !s.supersededBy?.some((label) => labels.has(label)))
      .map((s) => s.label)
      .filter((label) => label.startsWith('test:towers'));
  };

  it('a change of the code that makes or checks a shape checks every tower', () => {
    for (const file of [
      'pipeline/lib/towers/surface.ts',
      'pipeline/lib/solids/artifact.ts',
      'pipeline/assayer/check.ts',
      'pipeline/solids-config.ts',
      'pipeline/steps/solids.ts',
      'pipeline/steps/towers-building.ts',
      'pipeline/test/tower-files.ts',
      'pipeline/test/tower-sample.ts',
      'pipeline/test/towers-fold.test.ts',
      'src/lib/data/mesh-grid.ts',
      'src/lib/solids/piece.ts',
      'src/lib/solids/rings.ts',
      'vite.config.tower-tests.ts'
    ]) {
      expect(filesOf([file]), file).toEqual([file]);
      expect(triggersOf(file), file).toEqual(expect.arrayContaining(['towers', 'towers-code']));
      expect(planned(triggersOf(file)!), file).toEqual(['test:towers']);
    }
  });

  it('any other file they read checks a sample', () => {
    const [shape] = filesOf(['pipeline/towers/*.json']);
    for (const file of [shape, 'package.json', 'pipeline/sources.lock.json', 'pipeline/geom.ts']) {
      expect(triggersOf(file), file).not.toContain('towers-code');
      expect(planned(triggersOf(file)!), file).toEqual(['test:towers:sample']);
    }
  });

  it('`--full`, which fires every trigger, checks every tower, once', () => {
    expect(planned(chreode.steps.flatMap((s) => s.when))).toEqual(['test:towers']);
  });

  it('a pass counts only for the towers it was of', () => {
    const at = (base: string, head: string) =>
      towerSteps.map(({ run }) => run({ base, head }).replace(/\s*#.*/, ''));
    expect(at('b1', 'h1')).toEqual([
      'npm run pipeline -- towers',
      'SFH_TOWERS_SAMPLE_FROM=b1 npm run test:towers'
    ]);
    const [full, sample] = towerSteps;
    // A tower edited after the full step passed fires only `towers`, and the sample is superseded.
    expect(full.run({ base: 'b1', head: 'h1' })).not.toBe(full.run({ base: 'b1', head: 'h2' }));
    expect(sample.run({ base: 'b1', head: 'h1' })).toBe(sample.run({ base: 'b1', head: 'h2' }));
    expect(sample.run({ base: 'b1', head: 'h1' })).not.toBe(sample.run({ base: 'b2', head: 'h1' }));
  });

  it('a change the towers cannot see leaves them out', () => {
    for (const file of [
      'src/lib/sim/world/world.ts',
      'pipeline/steps/check.ts',
      'pipeline/steps/build.ts',
      'pipeline/cli.ts'
    ]) {
      expect(filesOf([file]), file).toEqual([file]);
      expect(triggersOf(file), file).toContain('pipeline-sim');
      expect(triggersOf(file), file).not.toContain('towers');
      expect(planned(triggersOf(file)!), file).toEqual([]);
    }
  });
});

type Group = SpecGroup | 'pipeline' | 'pipeline-sim' | 'fronts' | 'python';

/** Each group's trigger and its Vitest project. */
const GROUPS: Record<Group, { trigger: string; project: string }> = {
  tree: { trigger: 'specs:tree', project: 'tree' },
  app: { trigger: 'specs:app', project: 'app' },
  client: { trigger: 'specs:client', project: 'client' },
  reference: { trigger: 'specs:reference', project: 'reference' },
  replay: { trigger: 'specs:replay', project: 'replay' },
  massing: { trigger: 'specs:massing', project: 'massing' },
  pipeline: { trigger: 'pipeline', project: 'pipeline' },
  'pipeline-sim': { trigger: 'pipeline-sim', project: 'pipeline-sim' },
  fronts: { trigger: 'fronts', project: 'pipeline-fronts' },
  python: { trigger: 'python', project: 'pipeline-python' }
};
const NAMES = Object.keys(GROUPS) as Group[];

/** The pages' dataset but its build report, which no page, worker or replay opens. */
const SERVED_FIXTURE = [
  'e2e/fixtures/data/fixture-0/*.bin',
  'e2e/fixtures/data/fixture-0/*.geojson',
  'e2e/fixtures/data/fixture-0/*.pmtiles',
  'e2e/fixtures/data/fixture-0/manifest.json',
  'e2e/fixtures/data/fixture-0/transit.json',
  'e2e/fixtures/data/fixture-0/fonts/**',
  'e2e/fixtures/data/fixture-0/parcels/**',
  'e2e/fixtures/data/fixture-0/scenarios/**'
];

/**
 * What a group's specs read without importing it: globs. A spec that opens a file by its path, or
 * runs a program that does, has that file here. Their own imports are not followed. Specs of
 * other groups under a glob are left out.
 */
const READS: Record<Group, readonly string[]> = {
  // Its specs scan whole folders, so every rule runs it: see the test below.
  tree: ['CLAUDE.md', 'docs/dev/**'],
  app: [
    ...SERVED_FIXTURE,
    'e2e/fixtures/data/fixture-0/report.json',
    'migrations/**',
    'package.json',
    'wrangler.jsonc',
    // determinism.lint.spec.ts runs the linter with the repository's config.
    '.gitignore',
    '.oxlintrc.json',
    'scripts/lint/**',
    // dataset-version.spec.ts computes the tree's version.
    ...keyFiles(REPO_ROOT),
    'pipeline/enrichment/**',
    'pipeline/outlines/*.json',
    'pipeline/outlines/*.tsv',
    'pipeline/sources.lock.json',
    'pipeline/sql/**',
    'pipeline/test/fixtures/**',
    // review-cases.spec.ts.
    'pipeline/towers/*.json',
    'rust/assay/tests/answers.json',
    'scripts/assay',
    // e2e-sets.spec.ts.
    'e2e/*.spec.ts'
  ],
  client: SERVED_FIXTURE,
  // What it takes of pipeline/enrichment/ is read by its import commands alone, in no spec.
  reference: [
    'reference/**',
    'pipeline/sources.lock.json',
    // The evidence's key hashes the plumbing, this file of it imported by none of its code.
    'pipeline/lib/http.ts'
  ],
  replay: [
    'replay/**',
    'reference/data/**',
    'reference/hand/**',
    'reference/known/**',
    'reference/rules/**',
    'reference/sources.json',
    'reference/sources.lock.json',
    // today/mini.ts.
    ...SERVED_FIXTURE,
    'pipeline/enrichment/market.json',
    'pipeline/sources.lock.json'
  ],
  // population/: the outlines' answers and the lots' SQL. Its commands read the lock, no spec does.
  massing: [
    'massing/**',
    'pipeline/outlines/answers.tsv',
    'pipeline/outlines/moves.tsv',
    'pipeline/sql/05_macros.sql',
    'pipeline/sql/10_parcels.sql'
  ],
  pipeline: [
    'pipeline/**',
    'docs/dev/pipeline.md',
    ...SERVED_FIXTURE,
    'e2e/fixtures/data/fixture-0/report.json',
    // assayer-*.test.ts run the assayer in a copy of the tree.
    'package-lock.json',
    'rust/**',
    'scripts/assay',
    'tsconfig.json'
  ],
  'pipeline-sim': [
    // version.test.ts and checks.test.ts hold what the two keys cover.
    ...keyFiles(REPO_ROOT),
    ...checksFiles(REPO_ROOT),
    ...SERVED_FIXTURE,
    'pipeline/enrichment/**',
    'pipeline/sources.lock.json',
    'pipeline/test/fixtures/**'
  ],
  fronts: [
    'pipeline/fronts/*.json',
    'pipeline/fronts/*.tsv',
    'pipeline/fronts-model/**',
    'pipeline/lib/fronts/**',
    // Its street filter is held to the same as the fronts' (fronts-command.test.ts).
    'pipeline/lib/boxes/inputs.ts',
    'pipeline/sql/**',
    'pipeline/test/fixtures/**'
  ],
  python: ['pipeline/fronts-model/**', 'pipeline/lidar-raster/**']
};

/** Modules a group's specs import by a path they put together: walked like their own imports. */
const RUNS: Partial<Record<Group, readonly string[]>> = {
  // kept-proof.spec.ts, through scripts/kept-proof.ts.
  app: ['pipeline/steps/boxes.ts', 'pipeline/steps/outlines.ts', 'pipeline/steps/solids.ts']
};

/** Every file of the working tree git does not ignore. */
const TREE = execFileSync('git', ['ls-files', '-coz', '--exclude-standard'], {
  cwd: REPO_ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024
})
  .split('\0')
  .filter((f) => f !== '' && existsSync(join(REPO_ROOT, f)));

const PERF = ['src/**/*.bench.spec.ts', 'src/**/*.perf.spec.ts', 'src/**/*.perf.svelte.spec.ts'];
const ALL_SPECS = filesOf([
  '{src,scripts,reference,replay,massing}/**/*.{spec,test}.ts',
  'pipeline/test/**/*.test.ts'
]);

/** The projects that hold specs, by name: those of vite.config.ts and the browser's. */
const projects = [clientConfig, ...(viteConfig.test?.projects ?? [])].flatMap((p) =>
  typeof p === 'object' && 'test' in p && p.test ? [p.test] : []
);

/** The specs of a project. */
function testsOf(name: string): string[] {
  const project = projects.find((p) => p.name === name);
  if (!project) throw new Error(`no project ${name}`);
  const left = new Set(filesOf(project.exclude ?? []));
  return filesOf(project.include ?? []).filter((f) => !left.has(f));
}

const readBy = new Map<Group, string[]>();
/** Every file the specs of `group` import, to the end, or read. */
function filesReadBy(group: Group): string[] {
  const known = readBy.get(group);
  if (known) return known;
  const specs = testsOf(GROUPS[group].project);
  const others = new Set(ALL_SPECS.filter((f) => !specs.includes(f)));
  const opened = TREE.filter(
    (f) => !others.has(f) && READS[group].some((glob) => matches(glob, f))
  );
  const setup = projects.find((p) => p.name === GROUPS[group].project)?.setupFiles ?? [];
  const entries = [...specs, ...[setup].flat(), ...(RUNS[group] ?? [])];
  const imported = runtimeModules(REPO_ROOT, entries, () => true);
  const files = [...new Set([...imported, ...opened])].sort();
  readBy.set(group, files);
  return files;
}

/** The files `group` reads whose rule does not run it. A file with no rule runs every step. */
const missed = (group: Group, rules?: Rules): string[] =>
  filesReadBy(group).filter((f) => {
    const triggers = triggersOf(f, rules);
    return triggers !== null && !triggers.includes(GROUPS[group].trigger);
  });

describe('the groups of specs, a project and a signoff step each', () => {
  it.each(NAMES)('%s: every file its specs read runs it', (group) => {
    expect(filesReadBy(group).length).toBeGreaterThan(testsOf(GROUPS[group].project).length);
    expect(missed(group)).toEqual([]);
  });

  it('tells a rule that misses one', () => {
    const world = 'src/lib/sim/world/**';
    const without = chreode.rules!.filter((r) => ![r.match].flat().includes(world));
    expect(without).toHaveLength(chreode.rules!.length - 1);
    expect(missed('replay', [...without, { match: world, triggers: ['specs:app'] }])).toContain(
      'src/lib/sim/world/world.ts'
    );
  });

  it.each(NAMES)('%s: each pattern of what it reads names a file', (group) => {
    expect(READS[group].filter((glob) => !TREE.some((f) => matches(glob, f)))).toEqual([]);
  });

  it('every rule that triggers anything runs the specs that scan the tree', () => {
    const rules = chreode.rules!.filter((r) => r.triggers.length > 0);
    expect(rules.filter((r) => !r.triggers.includes('specs:tree')).map((r) => r.match)).toEqual([]);
  });

  it('every trigger a rule names has a step, and every group has its own', () => {
    const wanted = new Set(chreode.steps.flatMap((s) => s.when));
    expect(chreode.rules!.flatMap((r) => r.triggers).filter((t) => !wanted.has(t))).toEqual([]);
    for (const { trigger, project } of Object.values(GROUPS)) {
      const runs = chreode.steps.filter(
        (s) => typeof s.run === 'string' && s.run.endsWith(` --project ${project}`)
      );
      expect(
        runs.map((s) => s.when),
        project
      ).toEqual([[trigger]]);
    }
  });

  it('a spec of one group runs no other group', () => {
    for (const { trigger, include } of PIPELINE_GROUPS)
      for (const file of filesOf(include))
        expect(triggersOf(file), file).toEqual(['lint', 'check', 'specs:tree', trigger]);
  });

  it('a merged tower runs no group that reads no tower', () => {
    const merged = ['pipeline/towers/3706114_aa444d8e-a965-42da-b78f-f680b3788e7e.json'];
    for (const file of [...merged, 'e2e/fixtures/data/fixture-0/report.json']) {
      expect(filesOf([file])).toEqual([file]);
      for (const group of ['client', 'reference', 'replay', 'massing', 'fronts', 'python'] as const)
        expect(triggersOf(file), file).not.toContain(GROUPS[group].trigger);
    }
  });

  it('every spec but the wall-clock budgets is in exactly one project', () => {
    const names = [...NODE_GROUPS, ...PIPELINE_GROUPS].map((g) => g.name as string);
    const held = [...names, 'client', 'pipeline', 'towers'].flatMap(testsOf);
    const perf = new Set(filesOf(PERF));
    expect(held.sort()).toEqual(ALL_SPECS.filter((f) => !perf.has(f)).sort());
    expect(testsOf('tree').sort()).toEqual([...TREE_SPECS].sort());
    expect(testsOf('towers').sort()).toEqual(filesOf(TOWER_TESTS).sort());
  });
});
