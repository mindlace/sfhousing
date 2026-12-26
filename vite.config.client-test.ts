import { fileURLToPath } from 'node:url';
import { workers } from '@mindlace/chreode/gate';
import tailwindcss from '@tailwindcss/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// SFH_BROWSER picks the engine for a one-off run (the AC-11 cross-engine goldens); the default
// stays chromium so `npm run test:unit` is unchanged.
const ENGINES = ['chromium', 'webkit', 'firefox'] as const;
const engine = process.env.SFH_BROWSER ?? 'chromium';
if (!(ENGINES as readonly string[]).includes(engine)) {
  throw new Error(`SFH_BROWSER must be one of ${ENGINES.join(', ')}, got "${engine}"`);
}

/**
 * On a Mac headless Chromium draws in software unless told to use the graphics card; the map's
 * terrain is then five to ten times slower. client-perf stays in software, where its budgets were
 * measured.
 */
const drawsOnCard = engine === 'chromium' && process.platform === 'darwin';
const CARD_ARGS = ['--use-angle=metal', '--enable-gpu'];

/** Browser specs whose assertions are wall-clock budgets: project client-perf (`npm run test:perf`). */
export const CLIENT_PERF_SPECS = 'src/**/*.perf.svelte.{test,spec}.ts';

/**
 * The browser project. `perf: false` (client, in test:unit) runs every browser spec but the
 * wall-clock budgets; `perf: true` (client-perf, in test:perf) runs only those, with no retry:
 * a retried budget measures the machine twice, not the code.
 */
export function clientTestConfig({ perf }: { perf: boolean }) {
  return defineConfig({
    plugins: [tailwindcss(), svelte()],
    resolve: {
      alias: {
        $lib: fileURLToPath(new URL('./src/lib', import.meta.url)),
        // Route component specs only: `src/lib` code must still never import `$app/*`.
        '$app/state': fileURLToPath(new URL('./src/test-stubs/app/state.ts', import.meta.url)),
        '$app/forms': fileURLToPath(new URL('./src/test-stubs/app/forms.ts', import.meta.url)),
        '$app/navigation': fileURLToPath(
          new URL('./src/test-stubs/app/navigation.ts', import.meta.url)
        )
      }
    },
    // Pre-bundle the deck/luma entry points the GPU specs import. Left to lazy discovery, a cold
    // cache re-optimises mid-run and luma logs PipelineFactory errors, which fail every GPU test.
    // The mesh-lots worker's imports (pmtiles, the tile decoder, earcut) are reached only through
    // `new Worker(new URL(...))`, which the dependency scan does not follow.
    optimizeDeps: {
      include: [
        '@deck.gl/core',
        '@deck.gl/layers',
        '@deck.gl/maplibre',
        '@luma.gl/core',
        '@luma.gl/engine',
        'pmtiles',
        '@mapbox/vector-tile',
        'pbf',
        'earcut'
      ]
    },
    test: {
      name: perf ? 'client-perf' : 'client',
      // Browser tests get one retry so a flake is recorded rather than absorbed or fatal.
      // The server project stays at 0: pure logic must not flake.
      retry: perf ? 0 : 1,
      expect: { requireAssertions: true },
      setupFiles: ['src/test-stubs/client-setup.ts'],
      browser: {
        enabled: true,
        provider: playwright({
          contextOptions: { reducedMotion: 'reduce' },
          launchOptions: drawsOnCard && !perf ? { args: CARD_ARGS } : {}
        }),
        instances: [{ browser: engine as (typeof ENGINES)[number], headless: true }],
        // Text lookups (`getByText`, a role's name) match part of the text, ignoring case.
        locators: { exact: false }
      },
      include: perf ? [CLIENT_PERF_SPECS] : ['src/**/*.svelte.{test,spec}.ts'],
      // Browser test files share one renderer. Only the frame budgets need it to themselves, so
      // client-perf runs one file at a time.
      ...(perf ? { fileParallelism: false } : { maxWorkers: workers(4) }),
      // Projects with different `maxWorkers` need a group each; groups run one after another, and
      // the other projects' numbers are taken.
      sequence: { groupOrder: perf ? 0 : 3 },
      exclude: perf ? [] : ['src/lib/server/**', CLIENT_PERF_SPECS]
    }
  });
}

export default clientTestConfig({ perf: false });
