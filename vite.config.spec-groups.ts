/**
 * The groups of specs. A group is a Vitest project (vite.config.ts) and a signoff step, run when a
 * file its specs read changes (chreode.config.ts); pipeline/test/version-paths.test.ts holds the
 * rules to what each group's specs import and read.
 */
export type SpecGroup = 'tree' | 'app' | 'client' | 'reference' | 'replay' | 'massing';

/** Specs that scan folders other than their own group's: they always run. */
export const TREE_SPECS: readonly string[] = [
  'massing/boundary.spec.ts',
  'massing/strategies/imports.spec.ts',
  'pipeline/test/version-paths.test.ts',
  'reference/boundary.spec.ts',
  'replay/boundary.spec.ts',
  'scripts/docs-index.spec.ts',
  'scripts/retired-keys.spec.ts',
  // Scans nothing, but reads the steps of chreode.config.ts, whose changes run only this group.
  'scripts/suite-times.spec.ts',
  'src/lib/sim/world/score/removed-names.spec.ts'
];

/**
 * The Node groups, a Vitest project each, `tree` first: a spec of `tree` is in no other, though
 * another's `include` may name it. `client` keeps its own config file (vite.config.client-test.ts).
 */
export const NODE_GROUPS: readonly {
  name: Exclude<SpecGroup, 'client'>;
  include: readonly string[];
}[] = [
  { name: 'tree', include: TREE_SPECS },
  { name: 'app', include: ['src/**/*.{test,spec}.ts', 'scripts/**/*.spec.ts'] },
  { name: 'reference', include: ['reference/**/*.spec.ts'] },
  { name: 'replay', include: ['replay/**/*.spec.ts'] },
  { name: 'massing', include: ['massing/**/*.spec.ts'] }
];

/** The pipeline's small groups, kept out of project `pipeline`, each with its trigger in signoff. */
export const PIPELINE_GROUPS: readonly {
  name: 'pipeline-sim' | 'pipeline-fronts' | 'pipeline-python';
  trigger: string;
  include: readonly string[];
}[] = [
  {
    // The tests that reach the simulation's own code, and those of the version and the checks' key.
    name: 'pipeline-sim',
    trigger: 'pipeline-sim',
    include: [
      'pipeline/test/checks.test.ts',
      'pipeline/test/enrichment/market-json.test.ts',
      'pipeline/test/fixture-money.test.ts',
      'pipeline/test/fzp-cal/contract-stubs.test.ts',
      'pipeline/test/fzp-cal/outlooks.test.ts',
      'pipeline/test/fzp-cal/rounds-ctcac.test.ts',
      'pipeline/test/fzp-cal/rounds-live.test.ts',
      'pipeline/test/fzp-cal/rounds-report.test.ts',
      'pipeline/test/fzp-cal/rounds.test.ts',
      'pipeline/test/towers-feet.test.ts',
      'pipeline/test/version.test.ts'
    ]
  },
  {
    // The house fronts. fronts-artifact.test.ts is not here: it runs the whole build.
    name: 'pipeline-fronts',
    trigger: 'fronts',
    include: [
      'pipeline/test/front-*.test.ts',
      'pipeline/test/fronts-city.test.ts',
      'pipeline/test/fronts-command.test.ts',
      'pipeline/test/fronts-houses.test.ts',
      'pipeline/test/fronts-place.test.ts',
      'pipeline/test/fronts-readings.test.ts',
      'pipeline/test/fronts-report.test.ts',
      'pipeline/test/fronts-rules.test.ts',
      'pipeline/test/fronts-sides.test.ts'
    ]
  },
  {
    // What runs the Python projects' own tests.
    name: 'pipeline-python',
    trigger: 'python',
    include: ['pipeline/test/fronts-python.test.ts', 'pipeline/test/lidar-python.test.ts']
  }
];
