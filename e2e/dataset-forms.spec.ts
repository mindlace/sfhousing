// A published plan and policy open on their own dataset whichever form its files are stored in:
// fixture-0 has readable paths under the version, and fixture-1 is the same dataset stored by
// content (`npm run data:fixture:content`), its files named only by its manifest.
import { expect, test, type Page } from '@playwright/test';
import { monthDay } from './helpers/play';
import { slider, waitFilled } from './helpers/run';
import {
  FRAME,
  headerScore,
  jumpAndIdle,
  seedPlanRow,
  settledNet,
  smallText,
  waitForMap
} from './helpers/sharing';

const READABLE = 'fixture-0';
const CONTENT = 'fixture-1';
/**
 * What the header says of the plan and the policy, whichever form the dataset is stored in. A
 * change to the engine or the fixture that moves these homes moves them for both forms.
 */
const SHOWN = {
  room: 'Room for 56 homes',
  headline: expect.stringContaining('589 homes by Sep 2066 +122 from your policy')
};

const planText = (version: string): string =>
  JSON.stringify({ ...JSON.parse(smallText), datasetVersion: version });

/** Homes allowed near regional rail, so the forecast reads the transit file too. */
const policyText = (version: string): string =>
  JSON.stringify({
    schema: 4,
    kind: 'sim',
    datasetVersion: version,
    policy: {
      schema: 4,
      kinds: {
        zoning: [
          {
            id: 'near-rail',
            label: 'Near rail',
            preset: null,
            on: true,
            where: { tag: 'transit', stopTypes: ['regionalRail'] },
            spans: [
              {
                from: monthDay(2026, 11),
                to: null,
                what: { tag: 'bands', bands: [{ maxM: 3219, stories: 12 }] }
              }
            ]
          }
        ],
        permitting: [],
        money: []
      }
    }
  });

/** Every response under /data/ from now on, as its status and path. */
function dataResponses(page: Page): { status: number; path: string }[] {
  const seen: { status: number; path: string }[] = [];
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith('/data/')) seen.push({ status: r.status(), path });
  });
  return seen;
}

/** Opens a plan and a policy published on `version` and returns what the header says of each. */
async function openBoth(page: Page, version: string): Promise<{ room: string; headline: string }> {
  const responses = dataResponses(page);
  const plan = await seedPlanRow(page.request, {
    body: planText(version),
    datasetVersion: version
  });
  await page.goto(`/p/${plan}`);
  await waitForMap(page);
  await jumpAndIdle(page, FRAME);
  const room = await settledNet(page);
  expect(room).toMatch(/^Room for [1-9]/);
  await expect(page.getByText(/older map dataset|no longer available/)).toHaveCount(0);

  const policy = await seedPlanRow(page.request, {
    body: policyText(version),
    datasetVersion: version,
    kind: 'sim'
  });
  await page.goto(`/s/${policy}`);
  await waitFilled(page);
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready');
  await jumpAndIdle(page, FRAME);
  // Today's count is 0: read the headline at the window's last month.
  await slider(page).press('End');
  await expect(headerScore(page)).toHaveAttribute('aria-busy', 'false');
  await expect(headerScore(page)).toHaveText(/^[1-9][\d,]* homes/);
  const headline = (await page.getByRole('banner').getByTestId('score-box').textContent()) ?? '';
  await expect(page.getByText(/older map dataset|no longer available/)).toHaveCount(0);

  // The pages read this dataset, none of the other's files, and every file was there.
  const own =
    version === CONTENT
      ? /^\/data\/(files\/|fixture-1\/manifest\.json$)/
      : new RegExp(`^/data/${version}/`);
  expect(responses.length).toBeGreaterThan(0);
  expect(responses.filter((r) => r.status >= 400 || !own.test(r.path))).toEqual([]);
  return { room, headline };
}

for (const [form, version] of [
  ['with readable paths', READABLE],
  ['stored by content', CONTENT]
])
  test(`a plan and a policy published on a dataset ${form} open`, async ({ page }) => {
    expect(await openBoth(page, version)).toEqual(SHOWN);
  });
