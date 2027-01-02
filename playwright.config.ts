import { gate, workers } from '@mindlace/chreode/gate';
import { defineConfig, devices } from '@playwright/test';
import { historyFixture } from './e2e/helpers/history-fixture';
import {
  changedSpecs,
  DESKTOP_SET,
  grepOf,
  PHONE_FILES,
  PHONE_SET,
  withChanged
} from './e2e/helpers/signoff-set';

// Unset in the main process until the server is up, unless a fixed port was asked for. The workers,
// which read this file again after that, get the port the server took (`wait` below).
const port = process.env.SFH_E2E_PORT;

// The history page's fixture, loaded into local R2 and named by HISTORY_KEY. Without it the server
// starts without them, and only the specs that open /history fail, saying how to write it.
const history = historyFixture();
const historyVar = 'key' in history ? ` --var HISTORY_KEY:${history.key}` : '';

// The run's folder (scripts/e2e-workspace.ts) goes by the pid of the main process, which sets it for
// the server and the workers.
const run = (process.env.SFH_E2E_RUN ??= String(process.pid));

const perf = '**/*.perf.spec.ts';
// Wall-clock budgets measure the machine as much as the code, so `npm run test:e2e` (and signoff)
// leaves them out. `npm run test:perf` runs them with SFH_E2E_PERF=1, alone, on an idle machine.
const perfRun = process.env.SFH_E2E_PERF === '1';
// Signoff runs a short set (`npm run test:e2e:signoff`), a release every test.
const signoffRun = process.env.SFH_E2E_SET === 'signoff';
// And with it every spec the branch changed, whole, since the commit SFH_E2E_SINCE names.
const changed = signoffRun ? changedSpecs(process.env.SFH_E2E_SINCE) : [];
// bench/** is the headed GPU benchmark, run only via `npm run bench:map`.
const ignored = ['fixtures/**', 'helpers/**', 'bench/**', perf];
// On a Mac headless Chromium draws in software unless told to use the graphics card, and a frame on
// the ground then takes 75 to 168 ms, not 17. Elsewhere it keeps its own choice.
const launchOptions =
  process.platform === 'darwin' ? { args: ['--use-angle=metal', '--enable-gpu'] } : {};
const desktop = { ...devices['Desktop Chrome'], launchOptions };
const mobile = {
  ...desktop,
  viewport: { width: 375, height: 812 },
  isMobile: true,
  hasTouch: true
};

// A direct run waits its turn in chreode's queue.
gate({ label: 'e2e' });

export default defineConfig({
  testDir: 'e2e',
  outputDir: `.wrangler/e2e/${run}/test-results`,
  fullyParallel: true,
  workers: perfRun
    ? 1
    : process.env.SFH_E2E_WORKERS
      ? Number(process.env.SFH_E2E_WORKERS)
      : workers(7),
  forbidOnly: !!process.env.CI,
  // One retry everywhere: a retried pass still passes, but chreode's reporter records it, and
  // from the third occurrence on, a signoff run that sees the same flake fails.
  retries: 1,
  reporter: process.env.CI
    ? [['github'], ['list'], ['@mindlace/chreode/reporters/playwright']]
    : [['list'], ['@mindlace/chreode/reporters/playwright']],
  // A failed first attempt keeps its trace, so a recorded flake has evidence to diagnose.
  use: { baseURL: port && `http://localhost:${port}`, trace: 'retain-on-failure' },
  projects: perfRun
    ? [
        { name: 'chromium-perf', testMatch: perf, use: desktop },
        { name: 'mobile-perf', testMatch: perf, use: mobile }
      ]
    : [
        {
          name: 'chromium',
          testIgnore: ignored,
          use: desktop,
          ...(signoffRun && { grep: grepOf(withChanged(DESKTOP_SET, changed)) })
        },
        {
          name: 'mobile',
          testIgnore: ignored,
          use: mobile,
          ...(signoffRun
            ? {
                grep: grepOf(
                  withChanged(
                    PHONE_SET,
                    changed.filter((file) => PHONE_FILES.includes(file))
                  )
                )
              }
            : { testMatch: PHONE_FILES.map((file) => `**/${file}.spec.ts`) })
        }
      ],
  webServer: {
    // VITE_E2E=1 compiles the map debug hook (window.__sfhMap) and the e2e seams into this build
    // only. wrangler dev also loads .dev.vars, and each --var overrides it: these pin what the
    // suite depends on, so a developer's .dev.vars (AUTH_METHODS=magic-link,password, say)
    // cannot change the configuration e2e proves. Specs switch methods per context instead.
    // The mail keys are pinned empty, so mail stays in log mode (the e2e sink keeps the links)
    // and a run never sends real mail, whatever provider keys .dev.vars holds. HISTORY_KEY names the
    // history page's fixture file, loaded into local R2 beside fixture-0 and fixture-1, the same
    // dataset stored by content (e2e/dataset-forms.spec.ts).
    command: `npx tsx scripts/e2e-server.ts --var ENVIRONMENT:development --var PUBLIC_DATASET_VERSION:fixture-0${historyVar} --var AUTH_METHODS:magic-link --var EMAIL_PROVIDER:ses --var SES_ACCESS_KEY_ID: --var SES_SECRET_ACCESS_KEY: --var RESEND_API_KEY: --var BETTER_AUTH_SECRET:e2e-local-secret-000000000000000000000000`,
    // scripts/e2e-server.ts picks a free port and prints this once /about answers; Playwright puts the
    // named group in the environment as SFH_E2E_PORT. No `url`: whichever came first would win.
    wait: { stdout: /e2e server ready on port (?<sfh_e2e_port>\d+)\./ },
    // Since 4.177 every wrangler command an agent runs warns on stderr to use the `cf` CLI, and
    // signoff fails on stderr. This is wrangler's own switch for that banner; it also hides
    // wrangler's update, Node version and deprecation notices.
    // CHOKIDAR_USEPOLLING: wrangler watches the built files and restarts the server on any notice of
    // them. On a busy disk macOS delivers the build's own notices half a minute late, and the
    // restart cut off the pages under test; polling goes by the files' times, which have not moved.
    env: { WRANGLER_HIDE_BANNER: 'true', CHOKIDAR_USEPOLLING: 'true' },
    timeout: 180_000
  }
});
