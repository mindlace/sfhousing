import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { workers } from '@mindlace/chreode/gate';
import VitestFlakeReporter from '@mindlace/chreode/reporters/vitest';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { datasetVersionPlugin } from './scripts/lib/dataset-version-plugin.js';
import { clientTestConfig } from './vite.config.client-test.js';
import { NODE_GROUPS, PIPELINE_GROUPS, TREE_SPECS } from './vite.config.spec-groups.js';
import { TOWER_TESTS } from './vite.config.tower-tests.js';

/** Node specs whose assertions are wall-clock budgets: project perf, and in no group. */
const SERVER_PERF_SPECS = ['src/**/*.bench.spec.ts', 'src/**/*.perf.spec.ts'];

const SRC_LIB = fileURLToPath(new URL('./src/lib', import.meta.url));

/**
 * The pipeline projects import src by relative path and have no `$lib` alias. This resolves the
 * `$lib` imports of src modules only (pipeline/test/fixture-funding.test.ts runs the step engine), so
 * pipeline code itself still cannot import `$lib`: the pipeline runs outside SvelteKit.
 */
const srcLibForSrc: Plugin = {
  name: 'pipeline-src-lib',
  enforce: 'pre',
  resolveId(id, importer) {
    if (!(id === '$lib' || id.startsWith('$lib/'))) return null;
    if (importer === undefined || !importer.startsWith(`${SRC_LIB}/`)) return null;
    return this.resolve(SRC_LIB + id.slice('$lib'.length), importer, { skipSelf: true });
  }
};

/**
 * The pipeline's tests: the small groups and the tower checks run apart from the rest, only when a
 * file they read changes.
 */
const PIPELINE_PROJECTS = [
  {
    name: 'pipeline',
    include: ['pipeline/test/**/*.test.ts'],
    exclude: [...TOWER_TESTS, ...TREE_SPECS, ...PIPELINE_GROUPS.flatMap((g) => g.include)]
  },
  ...PIPELINE_GROUPS.map(({ name, include }) => ({ name, include: [...include] })),
  { name: 'towers', include: TOWER_TESTS }
];

export default defineConfig({
  plugins: [datasetVersionPlugin(), tailwindcss(), sveltekit()],
  ssr: {
    // The email components ship uncompiled Svelte; bundling them lets the SSR build compile them.
    noExternal: ['@better-svelte-email/components', '@better-svelte-email/server']
  },
  build: {
    // The largest client chunk (~1.1 MB) is the MapLibre GL bundle. The limit sits just above it, so a
    // jump in chunk size past 1.2 MB warns again.
    chunkSizeWarningLimit: 1200,
    // Rolldown's bundlerTimings report fires whenever plugins take most of a slow build, which a
    // loaded machine guarantees; signoff fails on its stderr lines although nothing is wrong.
    rolldownOptions: {
      checks: { bundlerTimings: false }
    }
  },
  test: {
    expect: { requireAssertions: true },
    // Root-level only (vitest ignores project reporters). Records client retried-passes;
    // the Node groups, pipeline and towers run with no retries, so they never record.
    reporters: ['default', new VitestFlakeReporter()],
    projects: [
      // Browser/client tests live in a standalone config that omits sveltekit() + tailwindcss().
      './vite.config.client-test.ts',
      // One project a Node group (vite.config.spec-groups.ts). They share `maxWorkers` and
      // `groupOrder`, so that `test:unit` packs them together.
      ...NODE_GROUPS.map(({ name, include }) => ({
        extends: './vite.config.ts' as const,
        test: {
          name,
          // Signoff runs steps side by side, so sound tests and their setup can take longer than Vitest's 5 and 10 seconds.
          testTimeout: 15_000,
          hookTimeout: 30_000,
          maxWorkers: workers(8),
          // Node's own localStorage: it warns when it is read, and the server has none.
          execArgv: ['--no-experimental-webstorage'],
          sequence: { groupOrder: 1 },
          environment: 'node' as const,
          include: [...include],
          exclude: [
            ...(name === 'tree' ? [] : TREE_SPECS),
            'src/**/*.svelte.{test,spec}.ts',
            ...SERVER_PERF_SPECS
          ]
        }
      })),
      // Wall-clock budgets (`npm run test:perf`): they measure the machine as much as the code,
      // so they run on an idle machine before a perf-sensitive merge, not in test:unit or signoff.
      {
        extends: './vite.config.ts',
        test: {
          name: 'perf',
          environment: 'node',
          include: SERVER_PERF_SPECS,
          exclude: ['src/**/*.svelte.{test,spec}.ts']
        }
      },
      // Standalone like the client project: an inline project inherits this file unless told not to,
      // which would load SvelteKit into it.
      { ...clientTestConfig({ perf: true }), extends: false },
      // Data pipeline: standalone (no SvelteKit config); imports src/lib/data by relative path.
      ...PIPELINE_PROJECTS.map((files) => ({
        extends: false as const,
        plugins: [srcLibForSrc],
        test: {
          ...files,
          maxWorkers: workers(8),
          sequence: { groupOrder: 2 },
          environment: 'node' as const,
          setupFiles: ['pipeline/test/setup-cache-root.ts'],
          testTimeout: 120_000,
          hookTimeout: 300_000,
          expect: { requireAssertions: true }
        }
      }))
    ]
  }
});
