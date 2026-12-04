// The Outlook row on the simulation (outlook-ui; closing, sec-design-e2e): the row and its
// details, the choice in the open game and in a finished game and its survival across a reload,
// no choice in a game's rounds or on a published policy, and the accessibility check on each new
// state. fixture-0's outlooks are the live set (default "Today's costs hold"); the VITE_E2E build's
// debug hooks, never pixels.
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SfhFzpDebug } from '../src/lib/fzp/debug';
import { expectNoA11yViolations } from './helpers/a11y';
import { seedRuns, waitSim } from './helpers/play';
import { addPolicy, waitFilled } from './helpers/run';
import { SIM_KEY, gotoHydrated, openPublish, type Win } from './helpers/sharing';

type FzpWin = Win & { __sfhFzp?: SfhFzpDebug };

const DEFAULT_LABEL = "Today's costs hold";
const LOW_LABEL = 'Controller, low growth';
/**
 * The outlook under which current law's forecast moves on fixture-0 (ruling closing-11). A scratch
 * run of the engine (not committed) stepped current law under each of the fixture's four outlooks:
 * only tariffs-end changes it: beside the value path the controller outlooks share, its materials
 * cost falls to 0.943 from January 2028. A commitment is priced at its month's cost step, so the
 * public money current law spends falls from month 24 on, and completed net homes differ in months
 * 169, 267, 294, 295 and 335 (the end is equal, 467). Value alone leaves current law unchanged.
 */
const TARIFFS = 'tariffs-end';
const TARIFFS_LABEL = 'Tariffs end';
/** today-holds' one change, in words, with its size's and date's sources. */
const DEFAULT_LINE = "Today's slowdown held";

/** `path` loaded and hydrated, the session ready and the forecast filled. */
async function gotoSim(page: Page, path = '/'): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoHydrated(page, path);
  await page.waitForFunction(() => (window as FzpWin).__sfhFzp?.phase === 'ready');
  await waitFilled(page);
}

const row = (page: Page): Locator => page.getByTestId('tl-outlook');
const bar = (page: Page): Locator => row(page).getByRole('button');
const details = (page: Page): Locator => page.getByTestId('outlook-details');
const select = (page: Page): Locator => page.getByRole('combobox', { name: 'Outlook' });

const refillCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as FzpWin).__sfhFzp!.refills.length);

/** Waits for a refill after the `before`-th, and the forecast filled again. */
async function waitRefilled(page: Page, before: number): Promise<void> {
  await page.waitForFunction((n) => {
    const f = (window as FzpWin).__sfhFzp!;
    return f.refills.length > n && !f.stale && f.filledThrough === f.lastIndex;
  }, before);
}

/** Closes the policy editor if it shows. */
async function closeEditor(page: Page): Promise<void> {
  const editor = page.getByTestId('inspector');
  const close = editor.getByRole('button', { name: 'Close editor' });
  if (await close.isVisible()) await close.click();
  await expect(editor).toHaveCount(0);
}

/** Presses the row's bar and waits for its details. */
async function openOutlook(page: Page): Promise<void> {
  await bar(page).click();
  await expect(details(page)).toBeVisible();
}

/** Chooses `label` in the Outlook select and waits for the refill it causes. */
async function chooseOutlook(page: Page, label: string): Promise<void> {
  const n = await refillCount(page);
  await select(page).selectOption({ label });
  await waitRefilled(page, n);
}

/** The world's completed net homes per filled month, the forecast filled. */
async function forecast(page: Page): Promise<number[]> {
  await waitFilled(page);
  return page.evaluate(() => (window as FzpWin).__sfhFzp!.completedNet());
}

/** The autosaved document's `world`, or undefined. */
const storedWorld = (page: Page): Promise<unknown> =>
  page.evaluate((k) => {
    const raw = localStorage.getItem(k);
    if (raw === null) return undefined;
    return (JSON.parse((JSON.parse(raw) as { plan: string }).plan) as { world?: unknown }).world;
  }, SIM_KEY);

/** Publishes the page's policy and returns its `/s/<id>` path. */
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
  return new URL(link).pathname;
}

test('the Outlook row shows on the simulation and opens its details', async ({ page }) => {
  await gotoSim(page);
  await expect(row(page).getByText('Outlook', { exact: true })).toBeVisible();
  // Above the kinds.
  const above = await row(page).evaluate(
    (el) =>
      !!(
        el.compareDocumentPosition(document.querySelector('[data-testid="tl-kind-zoning"]')!) &
        Node.DOCUMENT_POSITION_FOLLOWING
      )
  );
  expect(above).toBe(true);
  await expect(bar(page)).toContainText(DEFAULT_LABEL);
  await openOutlook(page);
  await expect(details(page).getByText(DEFAULT_LINE, { exact: true })).toBeVisible();
  const sources = details(page).locator('details').first();
  await sources.locator('summary', { hasText: 'Sources' }).click();
  await expect(sources).toHaveAttribute('open', '');
  await expect(sources.getByText('Size', { exact: true })).toBeVisible();
  await expect(sources.getByText('Date', { exact: true })).toBeVisible();
});

test('in the open game another outlook changes the forecast and survives a reload', async ({
  page
}) => {
  await gotoSim(page);
  const before = await forecast(page);
  await openOutlook(page);
  await expect(select(page)).toHaveValue('today-holds');
  await chooseOutlook(page, TARIFFS_LABEL);
  await expect(bar(page)).toContainText(TARIFFS_LABEL);
  // On fixture-0 cheaper materials move current law's completions in some months (TARIFFS).
  const after = await forecast(page);
  expect(after).toHaveLength(before.length);
  expect(after).not.toEqual(before);
  await expect.poll(() => storedWorld(page)).toEqual({ kind: 'named', outlook: TARIFFS });

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-hydrated', '');
  await page.waitForFunction(() => (window as FzpWin).__sfhFzp?.phase === 'ready');
  await waitFilled(page);
  await expect(bar(page)).toContainText(TARIFFS_LABEL);
  await openOutlook(page);
  await expect(select(page)).toHaveValue(TARIFFS);
});

test('a finished game offers the outlook choice', async ({ page }) => {
  await seedRuns(page, { phase: 'runs', round: 4, finished: true });
  await gotoSim(page);
  await waitSim(page);
  await openOutlook(page);
  await expect(select(page)).toBeVisible();
  await expect(select(page).locator('option', { hasText: 'Custom' })).toHaveCount(1);
});

test('a game round has no outlook choice', async ({ page }) => {
  await seedRuns(page);
  await gotoSim(page);
  await waitSim(page);
  await expect(bar(page)).toContainText(DEFAULT_LABEL);
  await openOutlook(page);
  await expect(details(page).getByText(DEFAULT_LINE, { exact: true })).toBeVisible();
  await expect(select(page)).toHaveCount(0);
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(details(page).getByText('Custom')).toHaveCount(0);
});

test('a published policy opens on the outlook it was published with and offers no choice', async ({
  page
}) => {
  await gotoSim(page);
  // Publish needs a policy in force.
  await addPolicy(page, 'Zoning', 'Transit rule');
  await closeEditor(page);
  await openOutlook(page);
  await chooseOutlook(page, LOW_LABEL);
  const path = await publish(page);
  expect(path).toMatch(/^\/s\/[1-9A-HJ-NP-Za-km-z]{8}$/);
  await gotoSim(page, path);
  await expect(bar(page)).toContainText(LOW_LABEL);
  await openOutlook(page);
  await expect(select(page)).toHaveCount(0);
  await expect(details(page).getByText('Custom')).toHaveCount(0);
});

test('each outlook state passes the accessibility check', async ({ page }) => {
  await gotoSim(page);
  // The row's details open.
  await openOutlook(page);
  await details(page).locator('summary', { hasText: 'Sources' }).first().click();
  await expectNoA11yViolations(page);
  // The select focused (a native list draws outside the page).
  await select(page).focus();
  await expectNoA11yViolations(page);
  // The custom editor open, with a change.
  await chooseOutlook(page, 'Custom');
  const removes = details(page).getByRole('button', { name: 'Remove' });
  const had = await removes.count();
  const n = await refillCount(page);
  await details(page).getByRole('button', { name: 'Add a change' }).click();
  await waitRefilled(page, n);
  await expect(removes).toHaveCount(had + 1);
  await expectNoA11yViolations(page);
  // The reset notice: an autosave whose outlook the dataset lacks opens on the default, noticed.
  // The custom change's own autosave lands first: written later, it would replace the edit below.
  await expect
    .poll(async () => {
      const w = (await storedWorld(page)) as { kind?: string; changes?: unknown[] } | undefined;
      return w?.kind === 'custom' ? (w.changes?.length ?? 0) : -1;
    })
    .toBe(had + 1);
  await page.evaluate((k) => {
    const rec = JSON.parse(localStorage.getItem(k)!) as { plan: string };
    const doc = JSON.parse(rec.plan) as Record<string, unknown>;
    doc.world = { kind: 'named', outlook: 'gone-outlook' };
    localStorage.setItem(k, JSON.stringify({ ...rec, plan: JSON.stringify(doc) }));
  }, SIM_KEY);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-hydrated', '');
  await page.waitForFunction(() => (window as FzpWin).__sfhFzp?.phase === 'ready');
  await waitFilled(page);
  await expect(page.getByText('Outlook reset: gone-outlook')).toBeVisible();
  await expect(bar(page)).toContainText(DEFAULT_LABEL);
  await expectNoA11yViolations(page);
});
