import { burnInStep, defineConfig, timingStep } from '@mindlace/chreode';
import { E2E_LOCK } from './scripts/lib/e2e-lock';
import { TOWER_TESTS } from './vite.config.tower-tests';

export default defineConfig({
  rules: [
    // Prettier- and eslint-ignored: nothing checks these.
    { match: ['docs/superpowers/**', '.superpowers/**'], triggers: [] },
    // Markdown is prettier-managed; eslint ignores it.
    // docs-index.spec.ts (in test:unit) asserts every docs/dev/*.md is linked from CLAUDE.md.
    // pipeline/test/quality.test.ts (in test:pipeline) asserts pipeline.md's generated Data
    // quality section equals qualityDocSection(). Before the docs/dev/** rule: the first matching
    // rule wins.
    { match: ['docs/dev/pipeline.md'], triggers: ['format', 'unit', 'pipeline'] },
    { match: ['CLAUDE.md', 'docs/dev/**'], triggers: ['format', 'unit'] },
    // The tower tests (project `towers`, vite.config.tower-tests.ts) check every hand-made tower and
    // take most of the pipeline's test time, so only what they read triggers them. This rule and the
    // two marked "read by the tower tests" below name those files, each with the triggers of the
    // rule it narrows; pipeline/test/version-paths.test.ts fails when one is missing.
    {
      match: [
        'src/lib/data/dataset-version.ts',
        'src/lib/data/front-faces.ts',
        'src/lib/data/mesh-grid.ts',
        'src/lib/data/mesh-tile.ts',
        'src/lib/generator/constants.ts',
        'src/lib/generator/poly.ts',
        'src/lib/solids/**'
      ],
      triggers: ['lint', 'check', 'unit', 'e2e', 'pipeline', 'towers', 'dataset']
    },
    // The files under src/ that the dataset version covers (keyFiles, pipeline/lib/version.ts), and
    // some beside them: both deploy workflows refuse a commit whose dataset is unpublished, so a
    // change here also runs test:pipeline and the dataset check, which costs one request when the
    // version did not move. pipeline/test/version-paths.test.ts fails when a covered file is not
    // here. Before the **/*.md and src/** rules: the first matching rule wins.
    {
      match: [
        'src/lib/config.ts',
        'src/lib/data/**',
        'src/lib/generator/**',
        'src/lib/timelapse/**',
        'src/lib/plan/types.ts',
        'src/lib/plan/geometry.ts',
        'src/lib/sim/choice/**',
        'src/lib/sim/finance/**',
        'src/lib/sim/levers/brushes.ts',
        'src/lib/sim/world/dates.ts',
        'src/lib/sim/world/months.ts',
        'src/lib/sim/world/rules/funding.ts',
        'src/lib/sim/world/rules/rng.ts',
        'src/lib/sim/cars/**',
        'src/lib/transit/**'
      ],
      triggers: ['lint', 'check', 'unit', 'e2e', 'pipeline', 'dataset']
    },
    // What the pipeline's tests import that the dataset version does not cover (a walk of the
    // imports from every file under pipeline/test/): no dataset step, but test:pipeline runs.
    {
      match: [
        'src/lib/sim/world/**',
        'src/lib/sim/levers/**',
        'src/lib/scoreboard/**',
        'src/lib/fzp/time.ts',
        'src/lib/map/types.ts',
        'src/lib/map/height/types.ts',
        'src/lib/plan/constants.ts',
        'src/lib/plan/index.ts',
        'src/lib/plan/parcel-index.ts',
        'src/lib/plan/resolve.ts',
        'src/lib/plan/schema.ts',
        'src/lib/sim/outlines.ts',
        'src/lib/sim/protocol.ts',
        'src/lib/view/prefs.ts'
      ],
      triggers: ['lint', 'check', 'unit', 'e2e', 'pipeline']
    },
    // Read by the tower tests, under pipeline/test/.
    {
      match: [
        'pipeline/test/helpers.ts',
        'pipeline/test/setup-cache-root.ts',
        'pipeline/test/tower-files.ts',
        'pipeline/test/tower-meshes.ts',
        'pipeline/test/tower-outlines.ts',
        ...TOWER_TESTS
      ],
      triggers: ['lint', 'check', 'unit', 'pipeline', 'towers']
    },
    // No file under pipeline/test/ is in a group's key, so a change there needs test:pipeline but
    // not the dataset step. Before the pipeline/** rule: the first matching rule wins.
    {
      match: ['pipeline/test/**'],
      triggers: ['lint', 'check', 'unit', 'pipeline']
    },
    // Code that only checks, compares or moves finished files: outside the version too, so no
    // dataset step.
    {
      match: [
        'pipeline/groups/list-problems.ts',
        'pipeline/groups/published.ts',
        'pipeline/groups/saved.ts',
        'pipeline/lib/content-upload.ts',
        'pipeline/lib/copy-file.ts',
        'pipeline/lib/r2.ts',
        'pipeline/steps/checks.ts',
        'pipeline/steps/compare.ts',
        'pipeline/steps/upload.ts',
        'pipeline/steps/verify.ts'
      ],
      triggers: ['lint', 'check', 'unit', 'pipeline']
    },
    // Read by the tower tests, under pipeline/. Before the pipeline/** rule: the first matching rule
    // wins.
    {
      match: [
        'pipeline/boxes-config.ts',
        'pipeline/census-config.ts',
        'pipeline/config.ts',
        'pipeline/config/**',
        'pipeline/enrichment/sb79-exemptions.csv',
        'pipeline/front-kit-config.ts',
        'pipeline/fronts-config.ts',
        'pipeline/geom.ts',
        'pipeline/groups/declare.ts',
        'pipeline/groups/declare/**',
        'pipeline/assayer/**',
        'pipeline/lib/atomic.ts',
        'pipeline/lib/build-error.ts',
        'pipeline/lib/cache-root.ts',
        'pipeline/lib/checked.ts',
        'pipeline/lib/derived-entry.ts',
        'pipeline/lib/duck.ts',
        'pipeline/lib/exec.ts',
        'pipeline/lib/file-reads.ts',
        'pipeline/lib/freeway-land.ts',
        'pipeline/lib/front-kit/**',
        'pipeline/lib/fronts/artifact.ts',
        'pipeline/lib/fronts/place.ts',
        'pipeline/lib/group-key.ts',
        'pipeline/lib/http.ts',
        'pipeline/lib/import-closure.ts',
        'pipeline/lib/installed-packages.ts',
        'pipeline/lib/kept-code.ts',
        'pipeline/lib/kept.ts',
        'pipeline/lib/key-lock.ts',
        'pipeline/lib/lidar/artifact.ts',
        'pipeline/lib/lidar/derive.ts',
        'pipeline/lib/lidar/mosaic.ts',
        'pipeline/lib/lidar/python.ts',
        'pipeline/lib/lidar/raster.ts',
        'pipeline/lib/lidar/tile.ts',
        'pipeline/lib/lock.ts',
        'pipeline/lib/manifest-sources.ts',
        'pipeline/lib/mesh-weld-check.ts',
        'pipeline/lib/near-index.ts',
        'pipeline/lib/outlines/answers.ts',
        'pipeline/lib/outlines/artifact.ts',
        'pipeline/lib/outlines/gate.ts',
        'pipeline/lib/outlines/heights.ts',
        'pipeline/lib/outlines/mapped.ts',
        'pipeline/lib/outlines/moves.ts',
        'pipeline/lib/pmtiles-file.ts',
        'pipeline/lib/quality-tables.ts',
        'pipeline/lib/raw.ts',
        'pipeline/lib/repository-paths.ts',
        'pipeline/lib/road-lots.ts',
        'pipeline/lib/roofs/artifact.ts',
        'pipeline/lib/roofs/polygons.ts',
        'pipeline/lib/roofs/roof-error.ts',
        'pipeline/lib/roofs/roofer.ts',
        'pipeline/lib/solids/**',
        'pipeline/lib/sql.ts',
        'pipeline/lib/towers/**',
        'pipeline/lib/version.ts',
        'pipeline/lidar-raster/pyproject.toml',
        'pipeline/lidar-raster/sfh_lidar/**',
        'pipeline/outlines/answers.tsv',
        'pipeline/outlines/moves.tsv',
        'pipeline/roof-fits-config.ts',
        'pipeline/sb79-config.ts',
        'pipeline/solids-config.ts',
        'pipeline/sources.lock.json',
        'pipeline/sources/**',
        'pipeline/sql/**',
        'pipeline/steps/doctor.ts',
        'pipeline/steps/mesh-tile-checks.ts',
        'pipeline/steps/render-boxes.ts',
        'pipeline/steps/solids.ts',
        'pipeline/steps/towers-building.ts',
        'pipeline/towers/*.json'
      ],
      triggers: ['lint', 'check', 'unit', 'e2e', 'pipeline', 'towers', 'dataset']
    },
    // The groups' code, their files and the lock feed the version, so a change needs its dataset
    // published on staging (docs/dev/pipeline.md). The rest of pipeline/ does not, and the dataset
    // step then costs one request.
    {
      match: ['pipeline/**'],
      triggers: ['lint', 'check', 'unit', 'e2e', 'pipeline', 'dataset']
    },
    // The scripts the three upload checks run: pipeline/test/checks.test.ts holds what the key of a
    // recorded pass covers, so a change also runs test:pipeline. Before the scripts/** rule: the
    // first matching rule wins.
    {
      match: [
        'scripts/effect-audit.ts',
        'scripts/effect-audit-verdicts.ts',
        'scripts/lib/**',
        'scripts/money-monotone.ts',
        'scripts/reach-check.ts',
        'scripts/record-check.ts',
        'scripts/record-check-accepted.ts'
      ],
      triggers: ['lint', 'check', 'unit', 'e2e', 'pipeline']
    },
    // reference/data/ is written by the record's commands (build) and holds no code;
    // reference/data.spec.ts holds it to the tree, so a change runs the unit specs, and
    // `group --check` holds the committed groups to what the committed inputs give. Before the
    // reference/** rule: the first matching rule wins.
    { match: ['reference/data/**'], triggers: ['unit', 'reference', 'replay'] },
    // The two hand files the replay reads too, its office approvals and the balance its start opens
    // with: `replay check` holds the committed start to them. Before the reference/** rule: the
    // first matching rule wins.
    {
      match: ['reference/hand/office-allocations.json', 'reference/hand/offices-lost.json'],
      triggers: ['lint', 'check', 'unit', 'reference', 'replay']
    },
    // reference/ is outside the dataset version (pipeline/lib/version.ts); its specs run in the
    // server project. Before the **/*.md rule: the first matching rule wins.
    { match: ['reference/**'], triggers: ['lint', 'check', 'unit', 'reference'] },
    // massing/ is outside the dataset version too; its specs run in the server project.
    { match: ['massing/**'], triggers: ['lint', 'check', 'unit'] },
    // The assayer (rust/check.sh). pipeline/test/assayer-commands.test.ts runs it with its real
    // worker, so a change also runs test:pipeline.
    // rust/golden is prettier-ignored. Before the **/*.md rule: the first matching rule wins.
    { match: ['rust/**'], triggers: ['rust', 'pipeline'] },
    // replay/ is outside the dataset version too; its specs run in the server project, and
    // `check` holds its committed data to its inputs. Before the **/*.md rule: the first matching
    // rule wins.
    { match: ['replay/data/**'], triggers: ['unit', 'replay'] },
    { match: ['replay/**'], triggers: ['lint', 'check', 'unit', 'replay'] },
    // Any other markdown is format-only. After the pipeline and src rules above, which take their
    // own markdown: the first matching rule wins.
    { match: ['**/*.md'], triggers: ['format'] },
    // The history page, its file's builder and its fixture (docs/dev/history-page.md): outside the
    // dataset version (pipeline/lib/version.ts), so no dataset or pipeline step. Before the
    // src/**, e2e/** and scripts/** rules: the first matching rule wins.
    {
      match: [
        'src/lib/history/**',
        'src/routes/history/**',
        'src/routes/history-data/**',
        'scripts/history-page/**',
        'e2e/fixtures/history/**'
      ],
      triggers: ['lint', 'check', 'unit', 'e2e']
    },
    { match: ['src/**'], triggers: ['lint', 'check', 'unit', 'e2e'] },
    // fixture-0 is generated; pipeline/test/golden.test.ts compares it with the golden, so a
    // change here also runs test:pipeline. Before the e2e/** rule: the first matching rule wins.
    { match: ['e2e/fixtures/data/**'], triggers: ['lint', 'check', 'e2e', 'pipeline'] },
    { match: ['e2e/**'], triggers: ['lint', 'check', 'e2e'] },
    // The command that builds and runs the assayer: rust/assay/tests/start.rs and
    // pipeline/test/assayer-commands.test.ts run it. Before the scripts/** rule: the first matching
    // rule wins.
    { match: ['scripts/assay'], triggers: ['rust', 'lint', 'unit', 'pipeline'] },
    // scripts/ specs run in the vitest server project; r2-load-local feeds e2e (data:fixture).
    { match: ['scripts/**'], triggers: ['lint', 'check', 'unit', 'e2e'] },
    { match: ['.github/workflows/**'], triggers: ['format', 'workflows'] },
    // wrangler.jsonc: bindings and vars (no dataset version: the build computes it).
    // `wrangler types` (prepare, after the merge) feeds check; scripts/wrangler-config.spec.ts
    // (unit) parses it and asserts PUBLIC_DATASET_VERSION is absent.
    // A binding change, or a config change that should prove itself on every step, uses `-- --full`.
    { match: ['wrangler.jsonc'], triggers: ['format', 'check', 'unit'] },
    // This file: pipeline/test/version-paths.test.ts (in test:pipeline) reads its rules.
    { match: ['chreode.config.ts'], triggers: ['format', 'check', 'pipeline'] },
    // Read only by the release-please workflow and by uptodate.
    {
      match: ['.release-please-manifest.json', 'release-please-config.json', '.uptodate.json'],
      triggers: ['format']
    },
    // The agent harness's hooks: no step runs them, prettier formats the file.
    { match: ['.claude/settings.json'], triggers: ['format'] },
    // Nothing in signoff reads these (the pre-commit hook runs on commit, not in signoff).
    { match: ['LICENSE', '.husky/**', '.gitattributes'], triggers: [] },
    // Prettier and eslint config; eslint.config.js also loads .gitignore as an ignore file.
    {
      match: ['.prettierignore', '.prettierrc', '.gitignore', 'eslint.config.js'],
      triggers: ['lint']
    },
    // The headed bench (`npm run bench:map`) and the drizzle-kit configs (db:generate, db:migrate)
    // are not signoff steps; lint and check still cover the files themselves.
    {
      match: ['playwright.bench.config.ts', 'drizzle.config.ts', 'drizzle-cf.config.ts'],
      triggers: ['lint', 'check']
    },
    { match: ['playwright.config.ts'], triggers: ['lint', 'check', 'e2e'] },
    // The vitest client project.
    { match: ['vite.config.client-test.ts'], triggers: ['lint', 'check', 'unit'] },
    { match: ['tsconfig.json'], triggers: ['lint', 'check', 'unit'] },
    // The adapter and the CSP, which only e2e proves; eslint.config.js imports it. The pipeline
    // runs outside SvelteKit.
    { match: ['svelte.config.js'], triggers: ['lint', 'check', 'unit', 'e2e'] },
    // Builds the app and defines the vitest projects, pipeline and towers included. Not in the
    // dataset version, so no dataset step.
    {
      match: ['vite.config.ts', 'vite.config.tower-tests.ts'],
      triggers: ['lint', 'check', 'unit', 'e2e', 'pipeline', 'towers']
    }
    // Everything else (migrations/, package*.json, .npmrc, .nvmrc) matches no rule and runs every
    // step, dataset included.
  ],
  // A package.json / package-lock.json change that only bumps the version (release-please) runs
  // prettier alone: neither file feeds the dataset version (pipeline/lib/version.ts).
  versionBumpTriggers: ['format'],
  steps: [
    // Fails on timing crutches (fixed waits, raised timeouts/retries, unconditional skips) that the
    // branch adds to tests. Reads the diff only, so it runs first: a failure costs seconds.
    timingStep({ when: ['unit', 'e2e', 'pipeline', 'towers'] }),
    { label: 'dataset', run: 'npx tsx scripts/dataset-version.ts --check', when: ['dataset'] },
    // `rerun: false`: these give the same answer every time, so a failure is not run again.
    {
      label: 'format',
      run: 'npx prettier --check .',
      when: ['format'],
      supersededBy: ['lint'],
      rerun: false
    },
    { label: 'lint', run: 'npm run lint', when: ['lint'], rerun: false },
    { label: 'check', run: 'npm run check', when: ['check'], rerun: false },
    // The committed groups are what `group` gives from the committed inputs (about half a minute).
    {
      label: 'reference:group',
      run: 'npx tsx reference/cli.ts group --check',
      when: ['reference']
    },
    // The committed history is what `history` gives from the committed inputs.
    {
      label: 'reference:history',
      run: 'npx tsx reference/cli.ts history --check',
      when: ['reference']
    },
    // The committed sizes are what `sizes` gives from the committed inputs, and the rolls and
    // shapes they rest on are those of the lock, whose changes trigger `dataset`.
    {
      label: 'reference:sizes',
      run: 'npx tsx reference/cli.ts sizes --check',
      when: ['reference', 'dataset']
    },
    // The replay's committed files are what its commands give from their inputs, and its score
    // tells the engines made to pass and to fail apart (`selftest`; 44 to 54 seconds in all).
    { label: 'replay:check', run: 'npx tsx replay/cli.ts check', when: ['replay'] },
    { label: 'rust', run: 'sh rust/check.sh', when: ['rust'], timeoutMs: 20 * 60_000 },
    { label: 'test:pipeline', run: 'npm run test:pipeline', when: ['pipeline'] },
    // The ceiling allows for a small core allowance: fewer workers than the step can use.
    {
      label: 'test:towers',
      run: 'npm run test:towers',
      when: ['towers'],
      timeoutMs: 20 * 60_000
    },
    {
      label: 'test:unit',
      run: 'npm run test:unit',
      when: ['unit'],
      policeStderr: true,
      timeoutMs: 20 * 60_000
    },
    {
      label: 'test:e2e',
      run: 'npm run test:e2e',
      when: ['e2e'],
      policeStderr: true,
      timeoutMs: 15 * 60_000,
      holds: [E2E_LOCK]
    },
    // Each Playwright invocation rebuilds the app (webServer), hence the longer ceiling.
    // The ceiling also allows for a small core allowance, as little as one Playwright worker.
    { ...burnInStep({ when: ['unit', 'e2e'], timeoutMs: 40 * 60_000 }), holds: [E2E_LOCK] },
    { label: 'lint:workflows', run: 'npm run lint:workflows', when: ['workflows'], rerun: false }
  ],
  // Retried-then-passed tests become `flake` issues; the third occurrence fails signoff.
  flakes: {},
  burnIn: {
    runners: [
      {
        name: 'e2e',
        match: 'e2e/**/*.spec.ts',
        // Not tests (helpers, fixtures, the headed bench), or not in the chromium project (perf).
        ignore: ['e2e/helpers/**', 'e2e/fixtures/**', 'e2e/bench/**', 'e2e/**/*.perf.spec.ts'],
        // chromium only: --repeat-each multiplies across every project otherwise.
        command: (files, n) =>
          `npx playwright test --project chromium --repeat-each=${n} --retries=0 ${files.join(' ')}`
      },
      {
        // Before server, whose globs also match *.svelte.spec.ts.
        name: 'client',
        match: 'src/**/*.svelte.{test,spec}.ts',
        // Wall-clock budgets live in the client-perf project (`npm run test:perf`), not client.
        ignore: ['src/**/*.perf.svelte.{test,spec}.ts'],
        command: (files, n) =>
          Array.from(
            { length: n },
            () => `npx vitest --run --project client --retry=0 ${files.join(' ')}`
          )
      },
      {
        name: 'server',
        match: [
          'src/**/*.{test,spec}.ts',
          'scripts/**/*.spec.ts',
          'reference/**/*.spec.ts',
          'massing/**/*.spec.ts',
          'replay/**/*.spec.ts'
        ],
        // Wall-clock budgets measure the machine as much as the code: they live in the perf
        // projects (`npm run test:perf`, run by hand on an idle machine), not in signoff.
        ignore: [
          'src/**/*.bench.spec.ts',
          'src/**/*.perf.spec.ts',
          'src/**/*.perf.svelte.{test,spec}.ts'
        ],
        command: (files, n) =>
          Array.from(
            { length: n },
            () => `npx vitest --run --project server --retry=0 ${files.join(' ')}`
          )
      }
    ]
  },
  timing: {
    // Test code and test configs only. The default globs take every file under e2e/ and test/,
    // which here includes fixture data (pmtiles, pbf, png, json) that would be diffed as text.
    // Perf and bench tests (*.perf.*, *.bench.*, e2e/bench/**) keep the default exemption.
    match: [
      '**/*.{spec,test}.{ts,js}',
      'e2e/**/*.ts',
      'pipeline/test/**/*.ts',
      'playwright.config.ts',
      'vite.config.ts',
      'vite.config.client-test.ts'
    ],
    allow: [
      // The /sim session's notice has a field named `retry` ('open' | 'restart' | 'chunks') and
      // the session a method named `retry`; the spec asserts both. No test retry is configured.
      // This file and this rule only; the pattern takes only lines naming one of those values.
      {
        path: 'src/lib/timeline/session.svelte.spec.ts',
        rule: 'retries-raise',
        pattern: /\bretry: '(open|restart|chunks)'/,
        reason: "the session notice's `retry` field and `session.retry(...)`, not test retries"
      },
      // The same session, in the spec for its world setting: the same field and method.
      {
        path: 'src/lib/timeline/session.world.svelte.spec.ts',
        rule: 'retries-raise',
        pattern: /\bretry: '(open|restart|chunks)'/,
        reason: "the session notice's `retry` field and `session.retry(...)`, not test retries"
      },
      // The same session, in the spec for its rounds setting: `session.retry(...)` recovering a
      // crashed worker is the API under test, not a test retry.
      {
        path: 'src/lib/timeline/session.rounds.svelte.spec.ts',
        rule: 'retries-raise',
        pattern: /\bretry: '(open|restart|chunks)'/,
        reason: "the session notice's `retry` field and `session.retry(...)`, not test retries"
      },
      // A house front's result has a field named `retries`: what it was drawn again without. The
      // pattern takes only an empty list or one of its names, never a number.
      {
        path: 'pipeline/test/front-join.test.ts',
        rule: 'retries-raise',
        pattern:
          /\bretries: \[(\]|'(corner_left_out|door_lowered|shortened|simpler|tall_floors)'\])/,
        reason: "the front's `retries` field (pipeline/lib/front-kit), not test retries"
      }
    ]
  },
  stderrAllowlist: [
    // Under burn-in load, wrangler dev's ProxyWorker (node_modules/wrangler/wrangler-dist/
    // ProxyWorker.js) retries a GET/HEAD whose internal connection to the UserWorker dropped, and
    // warns once the retry succeeds. The request still succeeds; a request that fails for good fails
    // its test. Only the "recovered" line is allowed, not a failure.
    {
      pattern:
        /^\[WebServer\] ▲ \[WARNING\] ProxyWorker: (GET|HEAD) http:\/\/localhost:\d+\/\S+ recovered on attempt \d+ after a dropped connection to the UserWorker\s*$/,
      reason: "wrangler dev's proxy recovered a GET after a dropped local connection under load"
    },
    // e2e/cache-headers.spec.ts and e2e/pages-a11y.spec.ts request /no-such-page on purpose;
    // wrangler dev logs each 404 to stderr as this three-line block.
    {
      pattern: /^\[WebServer\] ✘ \[ERROR\]\s*$/,
      reason: 'header of the expected /no-such-page 404 log block from wrangler dev'
    },
    {
      pattern: /^\[WebServer\]\s+\[404\] GET \/no-such-page\s*$/,
      reason: 'the expected /no-such-page 404 that the e2e cache-headers and a11y specs request'
    },
    {
      pattern: /^\[WebServer\]\s+\[404\] GET \/(fzp|lesscars)\s*$/,
      reason: 'the expected 404s of /fzp and /lesscars that e2e/pages-a11y.spec.ts requests'
    },
    {
      pattern:
        /^\[WebServer\]\s+\[404\] (GET \/sims|GET \/sims\/abc|GET \/invite\/abc|GET \/api\/sims|POST \/api\/operator\/sims\/abc\/takedown)\s*$/,
      reason: 'the expected 404s of the removed URLs that e2e/auth-a11y.spec.ts requests'
    },
    {
      pattern: /^\[WebServer\]\s*$/,
      reason: 'empty spacer lines wrangler dev prints around each log block'
    },
    // wrangler's esbuild warns about SvelteKit's generated .svelte-kit/output/server/chunks/client.js
    // (`import "devalue";`) because devalue declares "sideEffects": false. Nothing in the repo can
    // change that output. Each line of the block is anchored to this exact warning.
    {
      pattern:
        /^\[WebServer\] ▲ \[WARNING\] Ignoring this import because "node_modules\/devalue\/index\.js" was marked as having no side effects \[ignored-bare-import\]\s*$/,
      reason:
        'header of the esbuild ignored-bare-import warning for devalue in the SvelteKit server output'
    },
    {
      pattern: /^\[WebServer\]\s+\.svelte-kit\/output\/server\/chunks\/client\.js:\d+:\d+:\s*$/,
      reason: 'location line of the devalue ignored-bare-import warning (SvelteKit server chunk)'
    },
    {
      pattern: /^\[WebServer\]\s+\d+ │ import "devalue";\s*$/,
      reason: 'code frame of the devalue ignored-bare-import warning'
    },
    {
      pattern: /^\[WebServer\]\s+╵\s+~{9}\s*$/,
      reason:
        'underline of the devalue import (9 tildes); generic shape, so any other 9-character esbuild underline would also match'
    },
    {
      pattern: /^\[WebServer\]\s+"sideEffects" is false in the enclosing "package\.json" file:\s*$/,
      reason: 'explanation line of the devalue ignored-bare-import warning'
    },
    {
      pattern: /^\[WebServer\]\s+node_modules\/devalue\/package\.json:\d+:\d+:\s*$/,
      reason: 'location line of the devalue package.json sideEffects note'
    },
    {
      pattern: /^\[WebServer\]\s+\d+ │\s+"sideEffects": false,\s*$/,
      reason: 'code frame of the devalue package.json sideEffects note'
    },
    {
      pattern: /^\[WebServer\]\s+╵\s+~{13}\s*$/,
      reason:
        'underline of "sideEffects" (13 tildes); generic shape, so any other 13-character esbuild underline would also match'
    },
    // Better-Auth logs a warning for each negative-path auth result the e2e specs provoke on
    // purpose (a sign-in with a wrong password, a reset request for an unknown user). The server
    // still answers with the generic refusal; production logging is left as it is. Anchored to the
    // two exact messages, not to Better-Auth warnings in general.
    {
      pattern: /^\[WebServer\] ▲ \[WARNING\] \S+ WARN \[Better Auth\]: Invalid password\s*$/,
      reason: 'expected Better-Auth warning when an e2e spec signs in with a wrong password'
    },
    {
      pattern:
        /^\[WebServer\] ▲ \[WARNING\] \S+ WARN \[Better Auth\]: Reset Password: User not found\s*$/,
      reason: 'expected Better-Auth warning when an e2e spec requests a reset for an unknown user'
    }
  ],
  // Commands the hook refuses when an agent types them: each would skip chreode's queue.
  mediate: [
    { match: 'vitest', use: 'npm run test:unit -- <files>' },
    { match: 'playwright', use: 'npm run test:e2e -- <files>' }
  ],
  // npm ci also runs prepare (wrangler types / svelte-kit sync) for the merged tree.
  afterMerge: 'npx -y npm@11.21.0 ci'
});
