// The win's gift in full motion (win-gift-reveal spec): the one e2e journey that runs the box, the
// deal, the turn and the landing as a visitor sees them, on both projects. The game specs run with
// reduced motion; this one does not. Every wait is a state: the goal's `data-arrival`, the dialog's
// and the timeline's `data-phase`, the goal's `data-state`.
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  FIXTURE_AMOUNT,
  ROUND_0_RUNS,
  frameMap,
  policyRow,
  seedRuns,
  toEnd,
  waitResult
} from './helpers/play';

/** Current law's win, the gift in the goal and the arrival beat over; the gift pressed. */
async function wonPage(page: Page): Promise<Locator> {
  await seedRuns(page, ROUND_0_RUNS, FIXTURE_AMOUNT);
  await page.goto('/');
  await frameMap(page);
  await toEnd(page);
  await waitResult(page, 'win');
  await expect(page.getByTestId('goal-headline')).not.toHaveAttribute('data-arrival');
  await page.getByTestId('goal-gift').click();
  return page.getByTestId('reward-dialog');
}

/** The opening and the landing take as long as their animations and scrolls, which is longer than
 *  an expect's own wait on a slow machine: wait without a timeout of its own, bounded by the
 *  test's. */
const settled = (page: Page) =>
  page.waitForFunction(
    () =>
      document.querySelector('[data-testid=tl-timeline]')?.getAttribute('data-phase') === 'settled'
  );
const atAccept = (page: Page) =>
  page.waitForFunction(
    () =>
      document.querySelector('[data-testid=reward-dialog]')?.getAttribute('data-phase') === 'accept'
  );

test('the win, the box, Accept and the landing end settled', async ({ page, isMobile }) => {
  const dialog = await wonPage(page);
  await atAccept(page);
  await expect(dialog).toHaveAttribute('data-phase', 'accept');
  await page.getByTestId('reward-accept').click();
  await settled(page);
  await expect(dialog).toHaveCount(0);
  await waitResult(page, 'pending');
  // One row per round-1 entry on fixture-0, so each kind reads '1 new'.
  if (isMobile) {
    for (const kind of ['zoning', 'permitting', 'money'])
      await expect(page.getByTestId(`tl-kind-${kind}`).getByTestId('tl-new-count')).toHaveText(
        '1 new'
      );
    await expect(page.getByTestId('tl-kind-zoning').locator('button.toggle')).toBeFocused();
  } else {
    await expect(policyRow(page, 'housing-bond').getByTestId('tl-policy-new')).toBeFocused();
  }
});

test('a press during the deal skips to Accept; a press during the landing settles', async ({
  page
}) => {
  const dialog = await wonPage(page);
  // Checked every animation frame: a short beat is never missed.
  const atPhase = (phase: string) =>
    page.waitForFunction(
      (want) =>
        document.querySelector('[data-testid=reward-dialog]')?.getAttribute('data-phase') === want,
      phase,
      { polling: 'raf' }
    );
  await atPhase('deal');
  await dialog.click();
  await expect(dialog).toHaveAttribute('data-phase', 'accept');
  await expect(page.getByTestId('reward-figure').first()).toHaveText('7 stories');
  await page.getByTestId('reward-accept').click();
  await atPhase('land');
  await dialog.click();
  await settled(page);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-withheld]')).toHaveCount(0);
});
