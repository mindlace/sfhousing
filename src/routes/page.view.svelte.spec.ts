// The map's layer switches on the main page (transit spec §6.3; map-on-screen Task 6: the Layers
// toggle in the map's toolbar, beside Key): shown only with a transit network, seeded from and
// persisted to `sfhousing:view`, and passed through BrushEditor to the map. A stub SimMap
// records the `view` it receives (a separate file: vi.mock is file-wide).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import type { Manifest } from '$lib/data/manifest';
import { stubProps } from '$lib/brush/test/sim-map-stub';
import { VIEW_KEY } from '$lib/view/prefs';
import manifestJson from '../../e2e/fixtures/data/fixture-0/manifest.json';
import { homeData } from './test/home-data';
import PageHost from './test/PageHost.svelte';
import { PageWorker, pageWorkers, scoreDiff, scoreOf } from './test/page-worker';

vi.mock('$lib/map/SimMap.svelte', async () => import('$lib/brush/test/SimMapStub.svelte'));
vi.mock('$lib/sim-page/SimRoute.svelte', () => import('./test/SimRouteStub.svelte'));
// Retry after a failed manifest load reloads it through here.
vi.mock('$lib/sim/manifest', async () => ({
  loadManifest: async () => ({
    manifest: (await import('../../e2e/fixtures/data/fixture-0/manifest.json')).default,
    fellBack: false
  })
}));

const manifest = manifestJson as unknown as Manifest;

const data = (m: Manifest | null = manifest) =>
  homeData({ manifest: m, manifestError: m === null });

const layersToggle = () => page.getByRole('button', { name: 'Map layers' });
const layersPanel = () => page.getByRole('group', { name: 'Map layers' });
const stored = () => JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
const headerSlot = () => document.querySelector('[data-testid="header-actions"]')!;

describe('/ map layers', () => {
  beforeEach(async () => {
    // From md the dock is open, so the Paint tab's tools are on screen.
    await page.viewport(1024, 768);
    pageWorkers.length = 0;
    vi.stubGlobal('Worker', PageWorker);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    stubProps.view = undefined;
  });

  it('the header has no View; with manifest.transit the map toolbar has Layers, without it none', async () => {
    const first = await render(PageHost, { props: { data: data() } });
    await expect.element(layersToggle()).toBeVisible();
    expect(layersToggle().element().textContent!.trim()).toBe('Layers');
    // In the map's toolbar, before Key; never in the header, whose one action is Publish.
    const toolbar = page.getByTestId('map-key-control').element();
    expect(toolbar.contains(layersToggle().element())).toBe(true);
    expect(headerSlot().contains(layersToggle().element())).toBe(false);
    expect(page.getByRole('button', { name: 'View', exact: true }).elements()).toEqual([]);
    // Publish (its button and its dialog) is the first and only action; no layer switch.
    const items = [...headerSlot().children];
    expect(items[0].contains(page.getByRole('button', { name: /Publish/ }).element())).toBe(true);
    expect(
      headerSlot().querySelectorAll('input[type="checkbox"], [aria-label="Map layers"]')
    ).toHaveLength(0);
    // Paint never sends the history's hide lots.
    expect(stubProps.historyLots).toBeUndefined();
    expect(stubProps.view).toEqual({
      transitStops: false,
      transitAccess: false,
      heightLimits: true,
      carsPerHousehold: false
    });
    await first.unmount();

    const { transit: _omit, ...plain } = manifest;
    await render(PageHost, { props: { data: data(plain as Manifest) } });
    await expect.element(page.getByRole('radiogroup', { name: 'Tool' })).toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: 'Map key' })).toBeInTheDocument();
    expect(layersToggle().elements()).toHaveLength(0);
    expect(document.querySelector('[data-testid="map-layers-toggle"]')).toBeNull();
  });

  it('a stored transit choice is on when Layers opens, and a toggle writes it back', async () => {
    // /sim's heightLimits: / never shows it, and writes back the value it read.
    localStorage.setItem(
      VIEW_KEY,
      JSON.stringify({ transitStops: false, transitAccess: true, heightLimits: false })
    );
    const first = await render(PageHost, { props: { data: data() } });
    expect(stubProps.view).toEqual({
      transitStops: false,
      transitAccess: true,
      heightLimits: false,
      carsPerHousehold: false
    });
    await layersToggle().click();
    await expect.element(layersPanel()).toBeVisible();
    expect(page.getByRole('checkbox', { name: 'Zoning height limits' }).query()).toBeNull();
    await expect.element(page.getByRole('checkbox', { name: 'Transit stops' })).not.toBeChecked();
    await expect.element(page.getByRole('checkbox', { name: /Transit capacity/ })).toBeChecked();

    await page.getByRole('checkbox', { name: /Transit capacity/ }).click();
    await expect
      .poll(() => stubProps.view)
      .toEqual({
        transitStops: false,
        transitAccess: false,
        heightLimits: false,
        carsPerHousehold: false
      });
    expect(stored()).toEqual({
      transitStops: false,
      transitAccess: false,
      heightLimits: false,
      carsPerHousehold: false
    });

    // A fresh page load reads the persisted value back.
    await first.unmount();
    await render(PageHost, { props: { data: data() } });
    expect(stubProps.view).toEqual({
      transitStops: false,
      transitAccess: false,
      heightLimits: false,
      carsPerHousehold: false
    });
  });

  it('gates Layers on the manifest the map renders: a reload after a failed load brings it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await render(PageHost, { props: { data: data(null) } });
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect.element(retry).toBeInTheDocument();
    expect(layersToggle().elements()).toHaveLength(0);
    (retry.element() as HTMLElement).click();
    await expect.element(layersToggle()).toBeInTheDocument();
  });
});

describe('/ score: the header score and the Details face', () => {
  beforeEach(async () => {
    await page.viewport(1024, 768);
    pageWorkers.length = 0;
    vi.stubGlobal('Worker', PageWorker);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const pinned = () => page.getByTestId('header-pinned');
  const scoreButton = () => page.getByTestId('score-bar');
  const results = () => page.getByRole('region', { name: 'Details' });

  it('pressing the headline shows Details, with the goal rows', async () => {
    await render(PageHost, { props: { data: data() } });
    // Before the worker's first score: the empty score.
    await expect.element(scoreButton()).toMatchTextContent('Room for 0 homes');
    await expect.poll(() => pageWorkers.length).toBe(1);
    const w = pageWorkers[0];
    w.ready();
    // The polite region speaks 1,000 ms after the text settles: only the timeout is faked.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      w.emit(scoreDiff(scoreOf(1234)));
      await expect.element(scoreButton()).toMatchTextContent('Room for 1,234 homes');
      await expect.element(page.getByTestId('score-detail')).toMatchTextContent('1.5% of the goal');
      vi.advanceTimersByTime(1000);
      await expect
        .poll(() => page.getByTestId('score-live').element().textContent)
        .toBe('Room for 1,234 homes, 1.5% of the goal');
    } finally {
      vi.useRealTimers();
    }
    // No meter, no effect line: a painted plan has no clock and no FZP comparison.
    expect(pinned().getByRole('meter').elements()).toHaveLength(0);
    expect(document.querySelector('[data-testid="score-delta"]')).toBeNull();
    // It controls the Paint dock, which is on its Paint tab.
    const dock = page.getByRole('region', { name: 'Paint', exact: true });
    expect(scoreButton().element().getAttribute('aria-controls')).toBe(dock.element().id);
    await expect.element(scoreButton()).toHaveAttribute('aria-expanded', 'false');
    expect(results().elements()).toHaveLength(0);

    await scoreButton().click();
    await expect.element(scoreButton()).toHaveAttribute('aria-expanded', 'true');
    // The goal rows at the header's share; no badge, no repeated headline, no RHNA.
    const goalRow = results().getByTestId('goal-row-goal');
    await expect.element(goalRow).toBeVisible();
    await expect.element(goalRow.getByText('1.5%', { exact: true })).toBeVisible();
    await expect.element(results().getByTestId('goal-row-buffer')).toBeVisible();
    await expect.element(results().getByText('By neighborhood')).toBeVisible();
    await expect.element(results().getByText('What room for homes means')).toBeVisible();
    expect(results().element().textContent).not.toMatch(/RHNA|Theoretical max|net new homes/);
    expect(page.getByRole('radiogroup', { name: 'Tool' }).elements()).toHaveLength(0);
    const flip = page.getByRole('button', { name: 'Back to painting' });
    await expect.element(flip).toMatchTextContent('Paint');

    await flip.click();
    await expect.element(page.getByRole('radiogroup', { name: 'Tool' })).toBeVisible();
    await expect.element(scoreButton()).toHaveAttribute('aria-expanded', 'false');
    expect(results().elements()).toHaveLength(0);

    // The score toggles: Details, then the Paint tab again.
    await scoreButton().click();
    await expect.element(results()).toBeVisible();
    await scoreButton().click();
    await expect.element(page.getByRole('radiogroup', { name: 'Tool' })).toBeVisible();

    // Folded to the rail, the score opens the dock on Details, and focus moves in (as on /sim).
    await page.getByRole('button', { name: 'Collapse Paint' }).click();
    await expect.element(page.getByTestId('dock-rail')).toBeVisible();
    await scoreButton().click();
    await expect.element(scoreButton()).toHaveAttribute('aria-expanded', 'true');
    await expect.element(results().getByTestId('goal-row-goal')).toBeVisible();
    await expect.poll(() => document.activeElement).toBe(flip.element());
  });

  it("Details' Retry for failed parcel areas asks the worker again", async () => {
    await render(PageHost, { props: { data: data() } });
    await expect.poll(() => pageWorkers.length).toBe(1);
    const w = pageWorkers[0];
    w.ready();
    w.emit({ type: 'chunks', status: { a: 'error' }, pending: 0, failed: ['a'] });
    await scoreButton().click();
    // The goal name opens under the pointer (in flow, as this host has no styles): dismiss it so
    // it does not shift the panel while the pointer moves to Retry.
    await userEvent.keyboard('{Escape}');
    const retry = results().getByRole('button', { name: 'Retry' });
    await expect.element(retry).toBeVisible();
    await retry.click();
    expect(w.allOf('retryChunks')).toHaveLength(1);
  });

  it('there is no Housing scoreboard region', async () => {
    await render(PageHost, { props: { data: data() } });
    await expect.element(scoreButton()).toBeInTheDocument();
    expect(page.getByRole('region', { name: 'Housing scoreboard' }).elements()).toHaveLength(0);
    expect(document.querySelector('.sfh-scoreboard, [data-testid="scorebar-text"]')).toBeNull();
    // One score on the page: the header's.
    expect(page.getByTestId('score-live').elements()).toHaveLength(1);
  });
});
