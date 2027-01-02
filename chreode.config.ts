import { burnInStep, defineConfig, timingStep } from '@mindlace/chreode';
import { E2E_LOCK } from './scripts/lib/e2e-lock';
import { currentBranch, isReleaseBranch } from './scripts/lib/release-branch';
import {
  NODE_GROUPS,
  PIPELINE_GROUPS,
  TREE_SPECS,
  type SpecGroup
} from './vite.config.spec-groups';
import { TOWER_TESTS } from './vite.config.tower-tests';

// Groups of triggers. Each spec group (vite.config.spec-groups.ts) is a trigger `specs:<group>` and a
// step `test:<group>`. pipeline/test/version-paths.test.ts walks the imports of every group's specs,
// adds what they open without an import (its READS), and fails when a file's rule does not run a
// group that reads it. Every rule that triggers anything triggers `specs:tree`.
const CODE = ['lint', 'check'];
const APP = ['specs:tree', 'specs:app', 'specs:client'];
const NODE_SPECS = NODE_GROUPS.map((g) => `specs:${g.name}`);
const ALL_SPECS = [...NODE_SPECS, 'specs:client'];
const PIPELINE = ['pipeline', ...PIPELINE_GROUPS.map((g) => g.trigger)];

const GROUPS: SpecGroup[] = ['tree', 'app', 'client', 'reference', 'replay', 'massing'];

/**
 * The browser tests: a short set (e2e/helpers/signoff-set.ts), and all of them on a release branch, whatever changed there: its second signoff sees only what `main`
 * brought since the first. `--full` fires every trigger, so it runs all of them too.
 */
export const browserSteps = (releasing: boolean) => {
  const common = { policeStderr: true, timeoutMs: 15 * 60_000, holds: [E2E_LOCK] };
  return [
    {
      label: 'test:e2e',
      run: 'npm run test:e2e',
      when: releasing ? ['e2e', 'release'] : ['release'],
      ...common
    },
    {
      label: 'test:e2e:signoff',
      run: 'npm run test:e2e:signoff',
      when: ['e2e'],
      supersededBy: ['test:e2e'],
      ...common
    }
  ];
};

/**
 * The tower tests. A change of the code that makes or checks a shape (`towers-code`) checks every
 * tower; any other file they read (`towers`) checks the changed towers and a sample of the rest.
 * chreode skips a step that passed with the same command, so each command names what its pass is
 * of. A tower edited after the full step passed triggers only the sample, which the full step
 * supersedes: so that step runs at every commit, and its own record of a pass
 * (pipeline/steps/tower-checks.ts) makes it a second when nothing it reads has changed.
 * The ceiling allows for a small core allowance: fewer workers than the step can use.
 */
export const towerSteps = [
  {
    label: 'test:towers',
    run: ({ head }: { base: string; head: string }) => `npm run pipeline -- towers # ${head}`,
    when: ['towers-code'],
    timeoutMs: 20 * 60_000
  },
  {
    label: 'test:towers:sample',
    run: ({ base }: { base: string; head: string }) =>
      `SFH_TOWERS_SAMPLE_FROM=${base} npm run test:towers`,
    when: ['towers'],
    supersededBy: ['test:towers'],
    timeoutMs: 20 * 60_000
  }
];

/** One Vitest project, in chreode's queue under the step's name. */
const vitest = (label: string, project: string): string =>
  `npx chreode run --label ${label} -- npx vitest --run --project ${project}`;

export default defineConfig({
  rules: [
    // The one file under docs/superpowers/ that code reads (scripts/bridge-fit/bay-bridge-west.ts).
    {
      match: [
        'docs/superpowers/design/2026-12-29-bridge-models/scripts/bay-bridge-west/lower-road.csv'
      ],
      triggers: ['specs:tree', 'specs:app']
    },
    // Prettier- and eslint-ignored: nothing checks these.
    { match: ['docs/superpowers/**', '.superpowers/**'], triggers: [] },
    // Markdown is prettier-managed; eslint ignores it.
    // docs-index.spec.ts (in test:tree) asserts every docs/dev/*.md is linked from CLAUDE.md.
    // pipeline/test/quality.test.ts (in test:pipeline) asserts pipeline.md's generated Data
    // quality section equals qualityDocSection(). Before the docs/dev/** rule: the first matching
    // rule wins.
    { match: ['docs/dev/pipeline.md'], triggers: ['format', 'specs:tree', 'pipeline'] },
    { match: ['CLAUDE.md', 'docs/dev/**'], triggers: ['format', 'specs:tree'] },

    // src/: the files that more than the app's own specs read, by who reads them.
    //
    // The tower tests (project `towers`, vite.config.tower-tests.ts) check every hand-made tower and
    // take most of the pipeline's test time, so only what they read triggers them. These three
    // rules and those marked "read by the tower tests" below name those files.
    //
    // The files under src/ that the dataset version covers (keyFiles, pipeline/lib/version.ts) run
    // the dataset check: both deploy workflows refuse a commit whose dataset is unpublished. It
    // costs one request when the version did not move. Before the src/** rule: the first matching
    // rule wins.
    {
      match: [
        'src/lib/data/dataset-version.ts',
        'src/lib/generator/constants.ts',
        'src/lib/generator/poly.ts'
      ],
      triggers: [...CODE, ...ALL_SPECS, 'e2e', ...PIPELINE, 'towers', 'dataset']
    },
    {
      match: ['src/lib/solids/rings.ts', 'src/lib/solids/union-mesh.ts'],
      triggers: [
        ...CODE,
        ...APP,
        'specs:massing',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'fronts',
        'towers',
        'towers-code',
        'dataset'
      ]
    },
    {
      match: [
        'src/lib/data/front-faces.ts',
        'src/lib/data/mesh-grid.ts',
        'src/lib/data/mesh-tile.ts',
        'src/lib/solids/**'
      ],
      triggers: [
        ...CODE,
        ...APP,
        'e2e',
        'pipeline',
        'pipeline-sim',
        'fronts',
        'towers',
        'towers-code',
        'dataset'
      ]
    },
    {
      // What the house fronts' tests read beside the above.
      match: [
        'src/lib/data/column-file.ts',
        'src/lib/data/decks-codec.ts',
        'src/lib/data/ground-codec.ts',
        'src/lib/generator/seed.ts'
      ],
      triggers: [
        ...CODE,
        ...APP,
        'specs:replay',
        'specs:massing',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'fronts',
        'dataset'
      ]
    },
    {
      match: ['src/lib/generator/**', 'src/lib/sim/choice/**', 'src/lib/sim/finance/**'],
      triggers: [
        ...CODE,
        ...APP,
        'specs:replay',
        'specs:massing',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'dataset'
      ]
    },
    {
      match: [
        'src/lib/config.ts',
        'src/lib/data/**',
        'src/lib/timelapse/**',
        'src/lib/plan/types.ts',
        'src/lib/plan/geometry.ts',
        'src/lib/sim/levers/brushes.ts',
        'src/lib/sim/world/dates.ts',
        'src/lib/sim/world/months.ts',
        'src/lib/sim/world/rules/funding.ts',
        'src/lib/sim/world/rules/rng.ts',
        'src/lib/sim/cars/**',
        'src/lib/transit/**'
      ],
      triggers: [...CODE, ...APP, 'specs:replay', 'e2e', 'pipeline', 'pipeline-sim', 'dataset']
    },
    // The simulation, outside the dataset version: the replay runs it, and of the pipeline's tests
    // only the small group does, so the other 300 files of `pipeline` stay out. Two files that one
    // of those imports come first.
    {
      match: ['src/lib/sim/lookup-requests.ts', 'src/lib/sim/timeline-client.ts'],
      triggers: [...CODE, ...APP, 'specs:replay', 'e2e', 'pipeline', 'pipeline-sim']
    },
    {
      match: [
        'src/lib/sim/world/**',
        'src/lib/sim/**',
        'src/lib/fzp/copy.ts',
        'src/lib/fzp/time.ts',
        'src/lib/map/appearance.ts',
        'src/lib/map/city-delta.ts',
        'src/lib/map/ground/far.ts',
        'src/lib/map/ground/stand.ts',
        'src/lib/map/height/**',
        'src/lib/map/mesh/ground-bits.ts',
        'src/lib/map/mesh/mesh-tile.ts',
        'src/lib/map/mesh/types.ts',
        'src/lib/map/pack-timed.ts',
        'src/lib/map/pack.ts',
        'src/lib/map/palette.ts',
        'src/lib/map/test/hill-grid.ts',
        'src/lib/map/types.ts',
        'src/lib/plan/**',
        'src/lib/scoreboard/accumulator.ts',
        'src/lib/scoreboard/format.ts',
        'src/lib/scoreboard/index.ts',
        'src/lib/scoreboard/latest.svelte.ts',
        'src/lib/scoreboard/targets.ts',
        'src/lib/scoreboard/view.ts',
        'src/lib/sim-page/funding-reconcile.ts',
        'src/lib/sim-page/policy.ts',
        'src/lib/sim-page/reconcile.ts',
        'src/lib/sim-page/timing-sources.ts',
        'src/lib/sim-page/timing.ts',
        'src/lib/timeline/chunk-log.ts',
        'src/lib/timeline/parse4.ts',
        'src/lib/timeline/policy4.ts',
        'src/lib/timeline/reconcile4.ts'
      ],
      triggers: [...CODE, ...APP, 'specs:replay', 'e2e', 'pipeline-sim']
    },
    {
      match: ['src/lib/map/mesh/glb.ts'],
      triggers: [...CODE, ...APP, 'specs:massing', 'e2e']
    },

    // pipeline/test/: no file here is in a group's key, so a change needs no dataset step. A test
    // runs its own project; what the tests share runs all that read it. Before the pipeline/**
    // rule: the first matching rule wins.
    { match: [...TREE_SPECS], triggers: [...CODE, 'specs:tree'] },
    ...PIPELINE_GROUPS.map(({ include, trigger }) => ({
      match: [...include],
      triggers: [...CODE, 'specs:tree', trigger]
    })),
    // Read by the tower tests, under pipeline/test/.
    { match: [...TOWER_TESTS], triggers: [...CODE, 'specs:tree', 'towers', 'towers-code'] },
    {
      match: ['pipeline/test/helpers.ts', 'pipeline/test/setup-cache-root.ts'],
      triggers: [...CODE, 'specs:tree', ...PIPELINE, 'towers']
    },
    {
      match: [
        'pipeline/test/tower-files.ts',
        'pipeline/test/tower-meshes.ts',
        'pipeline/test/tower-outlines.ts',
        'pipeline/test/tower-sample.ts'
      ],
      triggers: [...CODE, 'specs:tree', 'pipeline', 'towers', 'towers-code']
    },
    { match: ['pipeline/test/**/*.test.ts'], triggers: [...CODE, 'specs:tree', 'pipeline'] },
    {
      // Specs under src/ and scripts/ read these too.
      match: ['pipeline/test/deck-run.ts', 'pipeline/test/fixtures/**'],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'pipeline', 'pipeline-sim', 'fronts']
    },
    {
      match: ['pipeline/test/**'],
      triggers: [...CODE, 'specs:tree', 'pipeline', 'pipeline-sim', 'fronts']
    },

    // Texts under pipeline/, which the version leaves out: some of the pipeline's tests read them
    // (towers-readme.test.ts). Before the pipeline/** rule: the first matching rule wins.
    { match: ['pipeline/**/*.md'], triggers: ['format', 'specs:tree', 'pipeline'] },

    // Code that only checks, compares or moves finished files: outside the version too, so no
    // dataset step.
    {
      match: ['pipeline/lib/r2.ts'],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'specs:reference', 'pipeline']
    },
    {
      match: [
        'pipeline/groups/published.ts',
        'pipeline/groups/saved.ts',
        'pipeline/lib/content-upload.ts',
        'pipeline/lib/copy-file.ts'
      ],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'specs:replay', 'pipeline', 'pipeline-sim']
    },
    {
      match: [
        'pipeline/groups/list-problems.ts',
        'pipeline/steps/checks.ts',
        'pipeline/steps/compare.ts',
        'pipeline/steps/tower-checks.ts',
        'pipeline/steps/upload.ts',
        'pipeline/steps/verify.ts'
      ],
      triggers: [...CODE, 'specs:tree', 'pipeline', 'pipeline-sim']
    },

    // Read by the tower tests, under pipeline/. Before the pipeline/** rule: the first matching rule
    // wins. Every merge of a tower changes its file here and the lock, so what reads neither stays
    // out of these two rules.
    {
      match: ['pipeline/towers/*.json'],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e', 'pipeline', 'towers', 'dataset']
    },
    {
      match: ['pipeline/sources.lock.json'],
      triggers: [
        ...CODE,
        'specs:tree',
        'specs:app',
        'specs:reference',
        'specs:replay',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'towers',
        'dataset'
      ]
    },
    {
      // The plumbing: files, locks, the raw cache and what hashes code. reference/, replay/ and
      // massing/ import it too.
      match: [
        'pipeline/config/**',
        'pipeline/lib/atomic.ts',
        'pipeline/lib/build-error.ts',
        'pipeline/lib/cache-root.ts',
        'pipeline/lib/checked.ts',
        'pipeline/lib/exec.ts',
        'pipeline/lib/file-reads.ts',
        'pipeline/lib/http.ts',
        'pipeline/lib/import-closure.ts',
        'pipeline/lib/installed-packages.ts',
        'pipeline/lib/kept-code.ts',
        'pipeline/lib/lock.ts',
        'pipeline/lib/raw.ts',
        'pipeline/lib/repository-paths.ts',
        'pipeline/sb79-config.ts',
        'pipeline/sources/ctcac.ts'
      ],
      triggers: [...CODE, ...NODE_SPECS, 'e2e', ...PIPELINE, 'towers', 'dataset']
    },
    {
      // What runs the Python projects, and what their tests read.
      match: ['pipeline/lib/duck.ts', 'pipeline/lib/road-lots.ts'],
      triggers: [
        ...CODE,
        'specs:tree',
        'specs:app',
        'specs:massing',
        'e2e',
        ...PIPELINE,
        'towers',
        'dataset'
      ]
    },
    {
      match: [
        'pipeline/fronts-config.ts',
        'pipeline/lib/lidar/python.ts',
        'pipeline/lidar-raster/pyproject.toml',
        'pipeline/lidar-raster/sfh_lidar/**'
      ],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e', ...PIPELINE, 'towers', 'dataset']
    },
    {
      // What the massing judge reads beside it.
      match: [
        'pipeline/lib/outlines/answers.ts',
        'pipeline/lib/outlines/artifact.ts',
        'pipeline/lib/outlines/gate.ts',
        'pipeline/lib/outlines/heights.ts',
        'pipeline/lib/outlines/mapped.ts',
        'pipeline/lib/outlines/moves.ts',
        'pipeline/lib/pmtiles-file.ts',
        'pipeline/outlines/answers.tsv',
        'pipeline/outlines/moves.tsv',
        'pipeline/sources/land.ts',
        'pipeline/sources/normalise.ts',
        'pipeline/sql/**'
      ],
      triggers: [
        ...CODE,
        'specs:tree',
        'specs:app',
        'specs:massing',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'fronts',
        'towers',
        'dataset'
      ]
    },
    {
      // The code that makes and checks a shape.
      match: [
        'pipeline/assayer/**',
        'pipeline/lib/solids/**',
        'pipeline/lib/towers/**',
        'pipeline/solids-config.ts',
        'pipeline/steps/solids.ts',
        'pipeline/steps/towers-building.ts'
      ],
      triggers: [
        ...CODE,
        'specs:tree',
        'specs:app',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'fronts',
        'towers',
        'towers-code',
        'dataset'
      ]
    },
    {
      // Which files the tower tests read. Outside the version, so no dataset step.
      match: ['pipeline/steps/tower-check-files.ts'],
      triggers: [...CODE, 'specs:tree', 'pipeline', 'pipeline-sim', 'towers']
    },
    {
      match: [
        'pipeline/boxes-config.ts',
        'pipeline/census-config.ts',
        'pipeline/config.ts',
        'pipeline/enrichment/sb79-exemptions.csv',
        'pipeline/front-kit-config.ts',
        'pipeline/geom.ts',
        'pipeline/groups/declare.ts',
        'pipeline/groups/declare/**',
        'pipeline/lib/derived-entry.ts',
        'pipeline/lib/freeway-land.ts',
        'pipeline/lib/front-kit/**',
        'pipeline/lib/fronts/artifact.ts',
        'pipeline/lib/fronts/place.ts',
        'pipeline/lib/group-key.ts',
        'pipeline/lib/kept.ts',
        'pipeline/lib/key-lock.ts',
        'pipeline/lib/lidar/artifact.ts',
        'pipeline/lib/lidar/derive.ts',
        'pipeline/lib/lidar/mosaic.ts',
        'pipeline/lib/lidar/raster.ts',
        'pipeline/lib/lidar/tile.ts',
        'pipeline/lib/live-cache.ts',
        'pipeline/lib/manifest-sources.ts',
        'pipeline/lib/mesh-weld-check.ts',
        'pipeline/lib/near-index.ts',
        'pipeline/lib/quality-tables.ts',
        'pipeline/lib/roofs/artifact.ts',
        'pipeline/lib/roofs/polygons.ts',
        'pipeline/lib/roofs/roof-error.ts',
        'pipeline/lib/roofs/roofer.ts',
        'pipeline/lib/sql.ts',
        'pipeline/lib/version.ts',
        'pipeline/roof-fits-config.ts',
        'pipeline/sources/**',
        'pipeline/steps/doctor.ts',
        'pipeline/steps/mesh-tile-checks.ts',
        'pipeline/steps/render-boxes.ts'
      ],
      triggers: [
        ...CODE,
        'specs:tree',
        'specs:app',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'fronts',
        'towers',
        'dataset'
      ]
    },

    // The groups' code, their files and the lock feed the version, so a change needs its dataset
    // published on staging (docs/dev/pipeline.md). The rest of pipeline/ does not, and the dataset
    // step then costs one request.
    {
      match: ['pipeline/lib/raw-rows.ts'],
      triggers: [...CODE, ...NODE_SPECS, 'e2e', 'pipeline', 'pipeline-sim', 'dataset']
    },
    {
      // Read by the replay.
      match: [
        'pipeline/enrichment/bonus-law-schema.ts',
        'pipeline/enrichment/funding-dates-schema.ts',
        'pipeline/enrichment/funding-schema.ts',
        'pipeline/enrichment/market.json',
        'pipeline/lib/affordable-cohort.ts',
        'pipeline/lib/building-records.ts',
        'pipeline/lib/content-address.ts',
        'pipeline/lib/fzp-cal/**',
        'pipeline/lib/xlsx.ts',
        'pipeline/project-records/multiphase.ts',
        'pipeline/project-records/parse.ts',
        'pipeline/project-records/types.ts',
        'pipeline/project-records/valuation.ts'
      ],
      triggers: [
        ...CODE,
        'specs:tree',
        'specs:app',
        'specs:replay',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'dataset'
      ]
    },
    {
      // The Python projects and what runs them.
      match: [
        'pipeline/fronts-model/**',
        'pipeline/lib/fronts/houses.ts',
        'pipeline/lib/fronts/python.ts',
        'pipeline/lidar-raster/**'
      ],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e', ...PIPELINE, 'dataset']
    },
    {
      // Read by the house fronts' tests.
      match: [
        'pipeline/decks-config.ts',
        'pipeline/fronts/**',
        'pipeline/ground-config.ts',
        'pipeline/ground-probes.ts',
        'pipeline/lib/boxes-index.ts',
        'pipeline/lib/boxes/inputs.ts',
        'pipeline/lib/building-rings.ts',
        'pipeline/lib/decks/artifact.ts',
        'pipeline/lib/fronts/**',
        'pipeline/lib/ground/artifact.ts',
        'pipeline/lib/ground/terrain.ts',
        'pipeline/lib/lidar/streets.ts',
        'pipeline/lib/mesh-tile-pack.ts',
        'pipeline/lib/mesh-tile-work.ts',
        'pipeline/lib/mesh-weld.ts',
        'pipeline/lib/pmtiles-write.ts',
        'pipeline/steps/front-tile-checks.ts',
        'pipeline/steps/fronts-reuse.ts',
        'pipeline/steps/fronts.ts',
        'pipeline/steps/ground-files.ts',
        'pipeline/steps/mesh-tiles.ts',
        'pipeline/steps/tiles.ts'
      ],
      triggers: [
        ...CODE,
        'specs:tree',
        'specs:app',
        'e2e',
        'pipeline',
        'pipeline-sim',
        'fronts',
        'dataset'
      ]
    },
    {
      match: ['pipeline/**'],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e', 'pipeline', 'pipeline-sim', 'dataset']
    },

    // The scripts the three upload checks run: pipeline/test/checks.test.ts holds what the key of a
    // recorded pass covers, so a change also runs its group; the replay runs the record check.
    // Before the scripts/** rule: the first matching rule wins.
    {
      match: ['scripts/lib/**', 'scripts/record-check.ts', 'scripts/record-check-accepted.ts'],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'specs:replay', 'e2e', 'pipeline-sim']
    },
    {
      match: [
        'scripts/effect-audit.ts',
        'scripts/effect-audit-verdicts.ts',
        'scripts/money-monotone.ts',
        'scripts/reach-check.ts'
      ],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e', 'pipeline-sim']
    },
    {
      // pipeline/test/assayer-worker.test.ts imports them.
      match: ['scripts/assay-agents.ts', 'scripts/assay-load.ts'],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e', 'pipeline']
    },

    // reference/data/ is written by the record's commands (build) and holds no code;
    // reference/data.spec.ts holds it to the tree, so a change runs the specs, and
    // `group --check` holds the committed groups to what the committed inputs give. Before the
    // reference/** rule: the first matching rule wins.
    {
      match: ['reference/data/**'],
      triggers: ['specs:tree', 'specs:reference', 'specs:replay', 'reference', 'replay']
    },
    // The two hand files the replay reads too, its office approvals and the balance its start opens
    // with: `replay check` holds the committed start to them. Before the reference/** rule: the
    // first matching rule wins.
    {
      match: ['reference/hand/office-allocations.json', 'reference/hand/offices-lost.json'],
      triggers: [...CODE, 'specs:tree', 'specs:reference', 'specs:replay', 'reference', 'replay']
    },
    {
      // What the history page's builder (scripts/history-page/) imports.
      match: [
        'reference/history/kinds.ts',
        'reference/history/output.ts',
        'reference/history/store.ts',
        'reference/lib/cannot-run.ts',
        'reference/lib/claim.ts',
        'reference/lib/evidence.ts',
        'reference/lib/store.ts'
      ],
      triggers: [...CODE, 'specs:tree', 'specs:app', 'specs:reference', 'specs:replay', 'reference']
    },
    // reference/ is outside the dataset version (pipeline/lib/version.ts). The replay reads the
    // record through its code. Before the **/*.md rule: the first matching rule wins.
    {
      match: ['reference/**'],
      triggers: [...CODE, 'specs:tree', 'specs:reference', 'specs:replay', 'reference']
    },
    // massing/ is outside the dataset version too.
    { match: ['massing/**'], triggers: [...CODE, 'specs:tree', 'specs:massing'] },
    // The assayer (rust/check.sh). pipeline/test/assayer-commands.test.ts runs it with its real
    // worker, so a change also runs test:pipeline; scripts/review-cases.spec.ts reads the same list
    // of answers as its own tests.
    // rust/golden is prettier-ignored. Before the **/*.md rule: the first matching rule wins.
    {
      match: ['rust/assay/tests/answers.json'],
      triggers: ['specs:tree', 'specs:app', 'rust', 'pipeline']
    },
    { match: ['rust/**'], triggers: ['specs:tree', 'rust', 'pipeline'] },
    // replay/ is outside the dataset version too; `check` holds its committed data to its inputs.
    // Before the **/*.md rule: the first matching rule wins.
    { match: ['replay/data/**'], triggers: ['specs:tree', 'specs:replay', 'replay'] },
    { match: ['replay/**'], triggers: [...CODE, 'specs:tree', 'specs:replay', 'replay'] },
    // Any other markdown is format-only. After the pipeline and src rules above, which take their
    // own markdown: the first matching rule wins.
    { match: ['**/*.md'], triggers: ['format', 'specs:tree'] },

    // In the closure of the upload checks' scripts, whose key pipeline/test/checks.test.ts holds.
    {
      match: [
        'src/lib/brush/ids.ts',
        'src/lib/fzp/card.ts',
        'src/lib/fzp/format.ts',
        'src/lib/fzp/labels.ts',
        'src/lib/game/catalogue/rounds.ts',
        'src/lib/game/limits.ts',
        'src/lib/game/offer.ts',
        'src/lib/game/rounds.ts',
        'src/lib/game/state.ts',
        'src/lib/goal/goal.ts',
        'src/lib/paint/rows.ts',
        'src/lib/sim-page/brush-summary.ts',
        'src/lib/sim-page/funding-copy.ts',
        'src/lib/sim-page/funding-grant.ts',
        'src/lib/sim-page/funding-presets.ts',
        'src/lib/sim-page/funding-renewals.ts',
        'src/lib/sim-page/funding-sources.ts',
        'src/lib/sim-page/funding-view.ts',
        'src/lib/sim-page/round-view.ts',
        'src/lib/sim-page/transit-edit.ts',
        'src/lib/timeline/add.ts',
        'src/lib/timeline/lens.ts',
        'src/lib/timeline/spans.ts',
        'src/lib/timeline/upgrade.ts'
      ],
      triggers: [...CODE, ...APP, 'e2e', 'pipeline-sim']
    },
    { match: ['src/**'], triggers: [...CODE, ...APP, 'e2e'] },

    // e2e/. fixture-0 is generated; pipeline/test/golden.test.ts compares it with the golden, so a
    // change here also runs test:pipeline. Every merge of a tower rewrites its report.json, which no
    // page reads. Before the e2e/** rule: the first matching rule wins.
    {
      match: ['e2e/fixtures/data/fixture-0/report.json'],
      triggers: ['lint', 'specs:tree', 'specs:app', 'pipeline']
    },
    {
      match: ['e2e/fixtures/data/**'],
      triggers: [...CODE, ...APP, 'specs:replay', 'e2e', 'pipeline', 'pipeline-sim']
    },
    { match: ['e2e/fixtures/**'], triggers: [...CODE, ...APP, 'e2e'] },
    // scripts/e2e-sets.spec.ts holds signoff's short set to the titles in these.
    { match: ['e2e/**'], triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e'] },
    // D1's schema: the server's specs (src/lib/server/test/d1.ts) and the e2e server apply it.
    { match: ['migrations/**'], triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e'] },

    // The command that builds and runs the assayer: rust/assay/tests/start.rs and
    // pipeline/test/assayer-commands.test.ts run it. Before the scripts/** rule: the first matching
    // rule wins.
    { match: ['scripts/assay'], triggers: ['rust', 'lint', 'specs:tree', 'specs:app', 'pipeline'] },
    // r2-load-local feeds e2e (data:fixture).
    { match: ['scripts/**'], triggers: [...CODE, 'specs:tree', 'specs:app', 'e2e'] },
    { match: ['.github/workflows/**'], triggers: ['format', 'specs:tree', 'workflows'] },
    // wrangler.jsonc: bindings and vars (no dataset version: the build computes it).
    // `wrangler types` (prepare, after the merge) feeds check; scripts/wrangler-config.spec.ts
    // (test:app) parses it and asserts PUBLIC_DATASET_VERSION is absent.
    // A binding change, or a config change that should prove itself on every step, uses `-- --full`.
    { match: ['wrangler.jsonc'], triggers: ['format', 'check', 'specs:tree', 'specs:app'] },
    // This file: pipeline/test/version-paths.test.ts (in test:tree) reads its rules.
    { match: ['chreode.config.ts'], triggers: ['format', 'check', 'specs:tree'] },
    // Every release changes it, and nothing else does: a release runs the browser tests.
    { match: ['.release-please-manifest.json'], triggers: ['format', 'specs:tree', 'release'] },
    // Read only by the release-please workflow and by uptodate.
    {
      match: ['release-please-config.json', '.uptodate.json'],
      triggers: ['format', 'specs:tree']
    },
    // The agent harness's hooks: no step runs them, prettier formats the file.
    { match: ['.claude/settings.json'], triggers: ['format', 'specs:tree'] },
    // Nothing in signoff reads these (the pre-commit hook runs on commit, not in signoff).
    { match: ['LICENSE', '.husky/**', '.gitattributes'], triggers: [] },
    // Prettier and eslint config; eslint.config.js also loads .gitignore as an ignore file, and
    // src/lib/sim/world/determinism.lint.spec.ts runs eslint.
    { match: ['.gitignore', 'eslint.config.js'], triggers: ['lint', 'specs:tree', 'specs:app'] },
    { match: ['.prettierignore', '.prettierrc'], triggers: ['lint', 'specs:tree'] },
    // The headed bench (`npm run bench:map`) and the drizzle-kit configs (db:generate, db:migrate)
    // are not signoff steps; lint and check still cover the files themselves.
    {
      match: ['playwright.bench.config.ts', 'drizzle.config.ts', 'drizzle-cf.config.ts'],
      triggers: [...CODE, 'specs:tree']
    },
    { match: ['playwright.config.ts'], triggers: [...CODE, 'specs:tree', 'e2e'] },
    // The vitest client project.
    {
      match: ['vite.config.client-test.ts'],
      triggers: [...CODE, 'specs:tree', 'specs:client']
    },
    // The assayer's tests run a copy of the tree with its tsconfig.json.
    { match: ['tsconfig.json'], triggers: [...CODE, ...ALL_SPECS, 'pipeline'] },
    // The adapter and the CSP, which only e2e proves; eslint.config.js imports it. The pipeline
    // runs outside SvelteKit.
    { match: ['svelte.config.js'], triggers: [...CODE, ...ALL_SPECS, 'e2e'] },
    // Builds the app and defines the vitest projects, pipeline and towers included. Not in the
    // dataset version, so no dataset step.
    {
      match: ['vite.config.ts', 'vite.config.spec-groups.ts'],
      triggers: [...CODE, ...ALL_SPECS, 'e2e', ...PIPELINE, 'towers']
    },
    {
      match: ['vite.config.tower-tests.ts'],
      triggers: [...CODE, ...ALL_SPECS, 'e2e', ...PIPELINE, 'towers', 'towers-code']
    },
    // Everything but rust and the workflows: a package can change any of it. A release bumps the
    // version in both, so it runs all of this too.
    {
      match: ['package.json', 'package-lock.json'],
      triggers: [
        ...CODE,
        ...ALL_SPECS,
        'e2e',
        ...PIPELINE,
        'towers',
        'dataset',
        'reference',
        'replay'
      ]
    }
    // Everything else (.npmrc, .nvmrc, a new folder) matches no rule and runs every step, dataset
    // included.
  ],
  steps: [
    // Fails on timing crutches (fixed waits, raised timeouts/retries, unconditional skips) that the
    // branch adds to tests. Reads the diff only, so it runs first: a failure costs seconds. Every
    // rule that triggers anything triggers `specs:tree`.
    timingStep({ when: ['specs:tree'] }),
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
    // `npm run test:pipeline` runs these four together.
    { label: 'test:pipeline', run: vitest('test:pipeline', 'pipeline'), when: ['pipeline'] },
    ...PIPELINE_GROUPS.map(({ name, trigger }) => {
      const label = `test:${name.replace('-', ':')}`;
      return { label, run: vitest(label, name), when: [trigger] };
    }),
    ...towerSteps,
    // `npm run test:unit` runs these six together.
    ...GROUPS.map((group) => ({
      label: `test:${group}`,
      run: vitest(`test:${group}`, group),
      when: [`specs:${group}`],
      policeStderr: true,
      timeoutMs: 20 * 60_000
    })),
    ...browserSteps(isReleaseBranch(currentBranch(process.cwd()))),
    // Each Playwright invocation rebuilds the app (webServer), hence the longer ceiling.
    // The ceiling also allows for a small core allowance, as little as one Playwright worker.
    {
      ...burnInStep({
        when: [...ALL_SPECS, 'e2e'],
        timeoutMs: 40 * 60_000
      }),
      holds: [E2E_LOCK]
    },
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
        // On both screens: signoff runs few tests on the phone's, and a changed one must run there.
        // A file that is not in PHONE_FILES (e2e/helpers/signoff-set.ts) runs on the desktop alone.
        command: (files, n) =>
          `npx playwright test --repeat-each=${n} --retries=0 ${files.join(' ')}`
      },
      {
        // Before app, whose globs also match *.svelte.spec.ts.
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
      // A runner is not told its project, so there is one a Node group; `tree` is first, as the
      // first match wins.
      ...NODE_GROUPS.map(({ name, include }) => ({
        name,
        match: [...include],
        // Wall-clock budgets measure the machine as much as the code: they live in the perf
        // projects (`npm run test:perf`, run by hand on an idle machine), not in signoff.
        ignore: [
          'src/**/*.bench.spec.ts',
          'src/**/*.perf.spec.ts',
          'src/**/*.perf.svelte.{test,spec}.ts'
        ],
        command: (files: string[], n: number) =>
          Array.from(
            { length: n },
            () => `npx vitest --run --project ${name} --retry=0 ${files.join(' ')}`
          )
      }))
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
    // Setting a password asks the breached-password service on the internet, in the browser tests
    // too. When it is slow or down the app allows the password and says so
    // (src/lib/server/auth/password-breach.ts), which its spec holds: no fault of the change.
    {
      pattern:
        /^\[WebServer\] ▲ \[WARNING\] \[password-breach\] range API (unreachable|returned 5\d\d) — allowing \(fail open\)(: .*)?\s*$/,
      reason: 'the breached-password service did not answer, and the app allows the password'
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
