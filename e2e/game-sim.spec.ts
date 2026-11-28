// The game on the simulation (game-sim): a game's page is the simulation tool, its lanes held to
// the rounds offered, and the published view outside the game. Runs against the VITE_E2E build on
// fixture-0 with the goal amount 1; every wait is on the page (the tool's dock) or
// `window.__sfhFzp`.
import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
  type TestInfo
} from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { SfhFzpDebug } from '../src/lib/fzp/debug';
import { EARLIEST } from '../src/lib/sim-page/funding-sources';
import { fundingPresets, presetStartMonth } from '../src/lib/sim-page/funding-presets';
import { WINDOW_MONTHS } from '../src/lib/sim/timeline-client';
import { monthFirstDay } from '../src/lib/sim/world/months';
import { parseCalibration } from '../src/lib/timelapse/model';
import { spanEdgeText } from '../src/lib/timeline/rows';
import { policyRowNamed, seedRuns, waitSim } from './helpers/play';
import { addPolicy, openKind } from './helpers/run';
import { gotoHydrated, openHeaderMenu, openPublish, type Win } from './helpers/sharing';

type FzpWin = Win & { __sfhFzp?: SfhFzpDebug };

const BOND = 'A housing bond';

// ---- the game's limits --------------------------------------------------------------------------

test('the tool offers no Public money before round 1', async ({ page }) => {
  await seedRuns(page, { phase: 'runs', round: 0 });
  await gotoHydrated(page, '/');
  await waitSim(page);
  const money = page.getByTestId('tl-kind-money');
  await expect(money).toBeAttached();
  await expect(money.locator('button.plus')).toHaveCount(0);
});

// ---- a round's money policy --------------------------------------------------------------------

/** fixture-0's calibration, as the page parses it. */
const FIXTURE_CAL = parseCalibration(
  JSON.parse(
    readFileSync(
      new URL('./fixtures/data/fixture-0/scenarios/fzp/calibration.json', import.meta.url),
      'utf8'
    )
  ) as unknown
);

test("a round's money policy starts in its month on the timeline", async ({ page }) => {
  // Round 1 offers the housing bond, whose earliest start is eleven months after the next
  // election at least six months off (EARLIEST): on fixture-0's date, model month 28.
  expect(EARLIEST['housing-bond']).toBeDefined();
  const preset = fundingPresets(FIXTURE_CAL).find((p) => p.id === 'housing-bond')!;
  const month = presetStartMonth(preset, FIXTURE_CAL.asOf, WINDOW_MONTHS);
  expect(month).toBeGreaterThan(1);
  const from = spanEdgeText(
    { from: monthFirstDay(FIXTURE_CAL.asOf, month), to: null, what: {} } as Parameters<
      typeof spanEdgeText
    >[0],
    FIXTURE_CAL.asOf
  ).from;
  expect(from).toBe('9 Jan 2029');

  await seedRuns(page);
  await gotoHydrated(page, '/');
  await waitSim(page);
  await openKind(page, 'Public money');
  const bar = policyRowNamed(page, 'Housing bond').getByRole('button', {
    name: new RegExp(`, Housing bond, ${from} to no end`)
  });
  await expect(bar).toHaveCount(1);
  await expect(bar).toBeVisible();
  // The document agrees: its one span starts on that month's first day.
  const spans = await page.evaluate(
    () =>
      (window as FzpWin).__sfhFzp!.policy.kinds.money.find((p) => p.label === 'Housing bond')?.spans
  );
  expect(spans?.map((s) => s.from)).toEqual([monthFirstDay(FIXTURE_CAL.asOf, month)]);
});

// ---- the published view -------------------------------------------------------------------------

/** `path` loaded and hydrated, the session ready and the forecast filled. */
async function gotoSim(page: Page, path: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoHydrated(page, path);
  await page.waitForFunction(() => (window as FzpWin).__sfhFzp?.phase === 'ready');
  await page.waitForFunction(() => {
    const f = (window as FzpWin).__sfhFzp;
    return !!f && f.lastIndex >= 0 && f.filledThrough === f.lastIndex && !f.stale;
  });
}

/** Closes the editor if it shows. */
async function closeEditor(page: Page): Promise<void> {
  const editor = page.getByTestId('inspector');
  const close = editor.getByRole('button', { name: 'Close editor' });
  if (await close.isVisible()) await close.click();
  await expect(editor).toHaveCount(0);
}

/** A policy's rows (`tl-policy`) by its label. */
const policyRows = (page: Page, label: string): Locator =>
  page.getByTestId('tl-policy').filter({ hasText: label });

/** A second context on this project's device, with its own storage and no game: the open game. */
async function otherPage(browser: Browser, testInfo: TestInfo): Promise<Page> {
  const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } = testInfo.project.use;
  const ctx = await browser.newContext({
    viewport,
    isMobile,
    hasTouch,
    userAgent,
    deviceScaleFactor
  });
  return ctx.newPage();
}

/** Publishes the page's policy and returns the `/s/<id>` path. */
async function publish(page: Page): Promise<string> {
  const opener = await openPublish(page);
  await expect(opener).toBeEnabled();
  await opener.click();
  const dialog = page.getByRole('dialog', { name: /Publish this policy|Published/ });
  await expect(dialog.getByRole('heading', { name: 'Publish this policy' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Publish' }).click();
  await expect(dialog.getByRole('heading', { name: 'Published' })).toBeVisible();
  const link = await dialog.getByLabel('Link').inputValue();
  await dialog.getByRole('button', { name: 'Done' }).click();
  const path = new URL(link).pathname;
  expect(path).toMatch(/^\/s\/[1-9A-HJ-NP-Za-km-z]{8}$/);
  return path;
}

/** Publishes `choice` of `kind` from the open game's `/` in another context; returns the path. */
async function publishFromOpenGame(
  browser: Browser,
  testInfo: TestInfo,
  kind: string,
  choice: string
): Promise<string> {
  const author = await otherPage(browser, testInfo);
  try {
    await gotoSim(author, '/');
    await addPolicy(author, kind, choice);
    await closeEditor(author);
    return await publish(author);
  } finally {
    await author.context().close();
  }
}

/**
 * The view outside the game: no pinned goal, no round label in the bar or the Menu, nothing fixed
 * or locked, no Remix.
 */
async function expectOutsideGame(page: Page): Promise<void> {
  await expect(page.getByTestId('tl-mode')).toBeVisible();
  await expect(page.getByTestId('goal-headline')).toHaveCount(0);
  await openHeaderMenu(page);
  await expect(page.getByTestId('round-label')).toHaveCount(0);
  await expect(page.getByTestId('round-label-menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-policy-new')).toHaveCount(0);
  await expect(page.locator('[data-testid="tl-policy"][data-locked]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Remix/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Remix/ })).toHaveCount(0);
}

test('a published policy runs in full outside the game', async ({ page, browser }, testInfo) => {
  const path = await publishFromOpenGame(browser, testInfo, 'Zoning', 'Transit rule');

  await seedRuns(page);
  await gotoSim(page, path);
  await expectOutsideGame(page);
  await openKind(page, 'Zoning');
  await expect(policyRows(page, 'Transit rule')).not.toHaveCount(0);
  for (const row of await policyRows(page, 'Transit rule').all())
    await expect(row).not.toHaveAttribute('data-locked');
});

test('a published given measure runs in full outside the game', async ({
  page,
  browser
}, testInfo) => {
  const path = await publishFromOpenGame(browser, testInfo, 'Public money', BOND);

  await seedRuns(page);
  await gotoSim(page, path);
  await expectOutsideGame(page);
  await openKind(page, 'Public money');
  await expect(policyRows(page, BOND)).not.toHaveCount(0);
  for (const row of await policyRows(page, BOND).all())
    await expect(row).not.toHaveAttribute('data-locked');
  const money = await page.evaluate(() => (window as FzpWin).__sfhFzp!.policy.kinds.money);
  expect(money[0].preset).toBe('housing-bond');
});
