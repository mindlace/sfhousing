/**
 * The tests that check every hand-made tower (`pipeline/towers/`), most of the pipeline's test time.
 * vite.config.ts makes them the `towers` project and keeps them out of `pipeline`;
 * pipeline/test/version-paths.test.ts holds chreode's rules to what they read.
 */
export const TOWER_TESTS = [
  'pipeline/test/towers-files-*.test.ts',
  'pipeline/test/towers-scores.test.ts',
  'pipeline/test/towers-command.test.ts'
];
