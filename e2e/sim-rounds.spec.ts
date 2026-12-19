// State and federal rounds on the simulation (closing, sec-design-fixture; money-page, U1): the
// round setting beside the Outlook changes the forecast, survives a reload and travels with a
// published policy; a project waiting for an award says where it stands on its card; Details
// counts each round programme's applications and awards. fixture-0's rounds model ("Today's rules
// hold" by default, "The 2021 crunch returns" beside it); the VITE_E2E build's debug hooks, never
// pixels.
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SfhFzpDebug } from '../src/lib/fzp/debug';
import type { CardFunding } from '../src/lib/fzp/card';
import { fundingName4 } from '../src/lib/timeline/owner';
import { DEFAULT_POLICY4 } from '../src/lib/timeline/policy4';
import type { Calibration } from '../src/lib/timelapse/types';
import { expectNoA11yViolations } from './helpers/a11y';
import { updating } from './helpers/play';
import { addPolicy, slider, waitFilled } from './helpers/run';
import {
  SIM_KEY,
  gotoHydrated,
  jumpAndIdle,
  openPublish,
  tapProject,
  type Win
} from './helpers/sharing';

type FzpWin = Win & { __sfhFzp?: SfhFzpDebug };

const CAL = JSON.parse(
  readFileSync(
    new URL('./fixtures/data/fixture-0/scenarios/fzp/calibration.json', import.meta.url),
    'utf8'
  )
) as Calibration;

const CRUNCH = 'crunch-2021';
const CRUNCH_LABEL = 'The 2021 crunch returns';

/**
 * Years from today (PageUp presses from Home) to a month where the round setting moves current
 * law's homes on fixture-0. A scratch run of the engine over the fixture (not committed), current
 * law under the default setting and under crunch-2021, found the homes differ only in months 27
 * to 53 (191 against 61 at months 45 to 50); four years on from 10 Oct 2026 is month 48.
 */
const YEARS_TO_DIFFERENCE = 4;

/**
 * A project waiting for an award, found by a scratch run of the card (parcelSummary) at months 1
 * to 120 for every fixture project with `affordable`, current law, the default setting (not
 * committed), on the final engine (2026-12-04): "Fixture Shipyard Block A" (AFF:FIXTURE-AFF-PHASE,
 * the site on lot 3512014) is City-backed; its City money is committed from month 23 to month 31
 * (Aug 2028 to Apr 2029) and it is awarded from month 32. The card is read in Jan 2029 (month 28):
 * two years on from today, then three months. Its programmes are the City's own, which the line
 * names as "City-backed". (The only standings applied with a loss are a sponsor's own project in
 * months 8 to 12 and PRJ:2026-000012PRJ in months 1 to 19, both naming no programme either.)
 */
const WAITING_ID = 'AFF:FIXTURE-AFF-PHASE';
const WAITING_LABEL = 'Fixture Shipyard Block A';
const WAITING_LOT = '3512014';
const WAITING_YEARS = 2;
const WAITING_MONTHS = 3;
const WAITING_FUNDING: CardFunding = {
  backing: 'city',
  programmes: [
    'baseline-city-debt',
    'baseline-city-ocoh',
    'baseline-city-general-fund',
    'baseline-city-impact-fees',
    'baseline-city-housing-trust-fund'
  ],
  standing: 'committed',
  lost: 0
};

/** Parcel label points (lng/lat), decoded from the chunk's 1e-7 degree integers. */
function labelPoint(id: string): [number, number] {
  const chunk = JSON.parse(
    readFileSync(new URL('./fixtures/data/fixture-0/parcels/50_25.json', import.meta.url), 'utf8')
  ) as { id: string[]; label: number[] };
  const i = chunk.id.indexOf(id);
  if (i < 0) throw new Error(`fixture-0 has no label point for ${id}`);
  return [chunk.label[2 * i] / 1e7, chunk.label[2 * i + 1] / 1e7];
}

/** `path` loaded and hydrated, the session ready and the forecast filled. */
async function gotoSim(page: Page, path = '/'): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoHydrated(page, path);
  await page.waitForFunction(() => (window as FzpWin).__sfhFzp?.phase === 'ready');
  await waitFilled(page);
}

const refillCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as FzpWin).__sfhFzp!.refills.length);

/** Waits for a refill after the `before`-th, and the forecast filled again. */
async function waitRefilled(page: Page, before: number): Promise<void> {
  await page.waitForFunction((n) => {
    const f = (window as FzpWin).__sfhFzp!;
    return f.refills.length > n && !f.stale && f.filledThrough === f.lastIndex;
  }, before);
}

const outlookBar = (page: Page): Locator => page.getByTestId('tl-outlook').getByRole('button');
const roundDetails = (page: Page): Locator => page.getByTestId('round-setting-details');
const roundSelect = (page: Page): Locator =>
  page.getByRole('combobox', { name: 'State and federal rounds' });

/** Presses the Outlook row's bar and waits for the round setting under its details. */
async function openOutlook(page: Page): Promise<void> {
  await outlookBar(page).click();
  await expect(roundDetails(page)).toBeVisible();
}

/** Closes the inspector, which every caller has open: waits for its Close, then presses it. */
async function closeEditor(page: Page): Promise<void> {
  const editor = page.getByTestId('inspector');
  const close = editor.getByRole('button', { name: 'Close editor' });
  await expect(close).toBeVisible();
  await close.click();
  await expect(editor).toHaveCount(0);
}

/** The playhead `years` years on from today, by the ruler's keys. */
async function playheadYearsOn(page: Page, years: number): Promise<void> {
  const ruler = slider(page);
  await ruler.focus();
  await page.keyboard.press('Home');
  const asOf = await page.evaluate(() => (window as FzpWin).__sfhFzp!.asOf);
  await expect.poll(() => page.evaluate(() => (window as FzpWin).__sfhFzp!.day)).toBe(asOf);
  for (let k = 0; k < years; k++) await page.keyboard.press('PageUp');
  await expect
    .poll(() => page.evaluate(() => (window as FzpWin).__sfhFzp!.day))
    .toBeGreaterThan(asOf + 365 * (years - 1));
}

/** The headline's homes ("1,234 homes by Oct 2030" → 1234), once the numbers are not stale. */
async function headlineHomes(page: Page): Promise<number> {
  await expect(updating(page)).toHaveCount(0);
  const text = (await page.getByTestId('score-bar').textContent()) ?? '';
  const m = /^\s*(-?[\d,]+) homes\b/.exec(text);
  if (!m) throw new Error(`the headline reads no homes: ${JSON.stringify(text)}`);
  return Number(m[1].replace(/,/g, ''));
}

/** The autosaved document's `rounds`, or undefined. */
const storedRounds = (page: Page): Promise<unknown> =>
  page.evaluate((k) => {
    const raw = localStorage.getItem(k);
    if (raw === null) return undefined;
    return (JSON.parse((JSON.parse(raw) as { plan: string }).plan) as { rounds?: unknown }).rounds;
  }, SIM_KEY);

/** Chooses the crunch setting under the Outlook and waits for the refill it causes. */
async function chooseCrunch(page: Page): Promise<void> {
  await openOutlook(page);
  await expect(roundSelect(page)).toHaveValue(CAL.rounds!.settings.default);
  const n = await refillCount(page);
  await roundSelect(page).selectOption({ label: CRUNCH_LABEL });
  await waitRefilled(page, n);
  await expect(roundSelect(page)).toHaveValue(CRUNCH);
}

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

test('changing the round setting updates the forecast and survives a reload', async ({ page }) => {
  await gotoSim(page);
  await playheadYearsOn(page, YEARS_TO_DIFFERENCE);
  const before = await headlineHomes(page);

  await chooseCrunch(page);
  await expect(outlookBar(page)).toContainText(CRUNCH_LABEL);
  await expectNoA11yViolations(page);
  await closeEditor(page);
  const after = await headlineHomes(page);
  expect(after).not.toBe(before);
  await expect.poll(() => storedRounds(page)).toBe(CRUNCH);

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-hydrated', '');
  await page.waitForFunction(() => (window as FzpWin).__sfhFzp?.phase === 'ready');
  await waitFilled(page);
  await expect(outlookBar(page)).toContainText(CRUNCH_LABEL);
  await playheadYearsOn(page, YEARS_TO_DIFFERENCE);
  expect(await headlineHomes(page)).toBe(after);
  await openOutlook(page);
  await expect(roundSelect(page)).toHaveValue(CRUNCH);
});

test('a policy published under a round setting opens with it', async ({ page }) => {
  await gotoSim(page);
  // Publish needs a policy in force.
  await addPolicy(page, 'Zoning', 'Transit rule');
  await closeEditor(page);
  await chooseCrunch(page);
  await closeEditor(page);
  const path = await publish(page);
  expect(path).toMatch(/^\/s\//);

  await gotoSim(page, path);
  await expect(outlookBar(page)).toContainText(CRUNCH_LABEL);
  await openOutlook(page);
  // Read-only: the setting in words, no choice.
  await expect(roundDetails(page).getByText(CRUNCH_LABEL, { exact: true })).toBeVisible();
  await expect(roundSelect(page)).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('a project waiting for an award shows where it stands', async ({ page, isMobile }) => {
  await gotoSim(page);
  await page.waitForFunction(
    () => document.querySelector('[data-testid="map-root"]')?.getAttribute('data-state') === 'ready'
  );
  await page.waitForFunction(() => !!(window as Win).__sfhMap?.map);
  await playheadYearsOn(page, WAITING_YEARS);
  for (let k = 0; k < WAITING_MONTHS; k++) await page.keyboard.press('ArrowRight');
  const at = labelPoint(WAITING_LOT);
  await jumpAndIdle(page, { center: at, zoom: 18.5, pitch: 0, bearing: 0 });
  // The map's clock at the playhead's day: until then the parts drawn are an earlier month's.
  await page.waitForFunction(() => {
    const f = (window as FzpWin).__sfhFzp!;
    return f.day > f.asOf && (window as Win).__sfhMap?.timelineSnapshot()?.day === f.day;
  });
  // Not yet built, the project is a ghost inside the lot's standing building (57 m, there until
  // construction), drawn with depth: it picks only where it shows past that roof, a few metres in
  // from the lot's edge, so the tap searches out from the label point.
  await tapProject(page, isMobile, WAITING_ID, at, { search: 32 });

  const card = page.getByRole('region', { name: WAITING_LABEL, exact: true });
  await expect(card).toBeVisible();
  // Who backs it, the programmes that fund it (the City's own are in "City-backed"), and where it
  // stands: the City's money committed, no award yet.
  const want = fundingName4(DEFAULT_POLICY4, CAL.baselineFunding, CAL.rounds)(WAITING_FUNDING);
  expect(want).toBe('City-backed · City money committed');
  await expect(card.getByTestId('card-funded-by')).toHaveText(want!);
  await expectNoA11yViolations(page);
});

test("Details shows each round programme's applications and awards", async ({ page }) => {
  await gotoSim(page);
  // The window's end: every first round of the fixture's programmes is behind the playhead.
  const ruler = slider(page);
  await ruler.focus();
  await page.keyboard.press('End');
  await waitFilled(page);
  const score = page.getByTestId('score-bar');
  if ((await score.getAttribute('aria-expanded')) !== 'true') await score.click();
  const face = page.getByTestId('tl-details');
  await expect(face).toBeVisible();
  const details = face.getByRole('button', { name: 'Money details' });
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'true');

  const rows = face.getByTestId('fzp-money-round');
  await expect(rows.first()).toBeVisible();
  const labels = new Set(CAL.rounds!.programmes.map((g) => g.label));
  const texts = await rows.allTextContents();
  expect(texts.length).toBeGreaterThan(0);
  const seen = new Set<string>();
  for (const t of texts) {
    const m = /^(.+): ([\d,]+) applied · ([\d,]+) awarded$/.exec(t.trim());
    expect(m, `a round row reads "<programme>: N applied · M awarded": ${t}`).not.toBeNull();
    const [, label, appliedText, awardedText] = m!;
    expect(labels.has(label), `${label} is a round programme`).toBe(true);
    expect(seen.has(label), `${label} has one row`).toBe(false);
    seen.add(label);
    const applied = Number(appliedText.replace(/,/g, ''));
    const awarded = Number(awardedText.replace(/,/g, ''));
    expect(Number.isInteger(applied) && applied > 0).toBe(true);
    expect(Number.isInteger(awarded) && awarded >= 0).toBe(true);
    expect(awarded).toBeLessThanOrEqual(applied);
  }
  await expectNoA11yViolations(page);
});
