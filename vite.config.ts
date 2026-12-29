import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { workers } from '@mindlace/chreode/gate';
import VitestFlakeReporter from '@mindlace/chreode/reporters/vitest';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { datasetVersionPlugin } from './scripts/lib/dataset-version-plugin.js';
import { clientTestConfig } from './vite.config.client-test.js';
import { TOWER_TESTS } from './vite.config.tower-tests.js';

/** Server specs whose assertions are wall-clock budgets: project perf, not server. */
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

/** The tower checks run apart from the other pipeline tests, only when a tower can change. */
const PIPELINE_PROJECTS = [
  { name: 'pipeline', include: ['pipeline/test/**/*.test.ts'], exclude: TOWER_TESTS },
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
    // server, pipeline and towers run with no retries, so they never record.
    reporters: ['default', new VitestFlakeReporter()],
    projects: [
      // Browser/client tests live in a standalone config that omits sveltekit() + tailwindcss().
      './vite.config.client-test.ts',
      {
        extends: './vite.config.ts',
        test: {
          name: 'server',
          maxWorkers: workers(8),
          sequence: { groupOrder: 1 },
          environment: 'node',
          include: [
            'src/**/*.{test,spec}.ts',
            'scripts/**/*.spec.ts',
            'reference/**/*.spec.ts',
            'massing/**/*.spec.ts',
            'replay/**/*.spec.ts'
          ],
          exclude: ['src/**/*.svelte.{test,spec}.ts', ...SERVER_PERF_SPECS]
        }
      },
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
