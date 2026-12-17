/// <reference types="@vitest/browser-playwright" />
// /history (docs/dev/history-page.md, "The page") on the hand-built file: the real worker host runs
// in-process with the test's fetch (in-process-worker.ts), SimMap is a recording stub, and the
// page sits under the real SiteHeader so its pinned headline shows. No timer, no clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import { render } from 'vitest-browser-svelte';
import { cdp, page, userEvent } from 'vitest/browser';
import '../layout.css';
import { manifestUrl } from '$lib/data/manifest';
import { callsOf, stub } from '$lib/fzp/test/sim-map-stub';
import { Headline } from '$lib/history/count';
import { HEADLINE, LOAD, NOTES, PANEL, RULER_NAME } from '$lib/history/copy';
import { dayOfText } from '$lib/history/days';
import { historyFeed } from '$lib/history/feed';
import { parseHistoryFile } from '$lib/history/file';
import hand from '$lib/history/fixtures/hand.json';
import handPanel from '$lib/history/fixtures/hand-panel.json';
import { inProcess } from '$lib/history/test/in-process-worker';
import type { TimelinePick } from '$lib/map/types';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import PageHost from './test/PageHost.svelte';

vi.mock('$lib/map/SimMap.svelte', () => import('$lib/fzp/test/FzpSimMapStub.svelte'));
vi.mock('$lib/history/client', async (orig) => {
  const { InProcessWorker } = await import('$lib/history/test/in-process-worker');
  return {
    ...(await orig<typeof import('$lib/history/client')>()),
    spawnHistoryWorker: () => new InProcessWorker()
  };
});

const file = parseHistoryFile(hand);
const headline = new Headline(file);
const slotOf = historyFeed(file).slotOf;
const RECORD_DAY = dayOfText('2026-12-04');
const START_DAY = dayOfText('2005-01-01');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A key per test, so the page's memo of panel buckets never carries one test into another. */
let keyNumber = 0;
let key = '';
/** What the page's own fetch (the manifest, the panel buckets) answers. */
let panelAnswer: () => Response;

beforeEach(async () => {
  stub.reset();
  inProcess.workers.length = 0;
  inProcess.crash = false;
  inProcess.fetch = async () => json(hand);
  key = (++keyNumber).toString(16).padStart(16, '0');
  panelAnswer = () => json(handPanel);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === manifestUrl('fixture-0')) return json(manifestJson);
    if (url === `/history-data/${key}/panel/0.json`) return panelAnswer();
    return json({}, 404);
  });
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }]
  });
  await page.viewport(1280, 800);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function open() {
  const view = await render(PageHost, {
    data: {
      key,
      datasetVersion: 'fixture-0',
      appRelease: 'dev',
      user: null,
      signInAvailable: false
    }
  });
  await expect.poll(() => callsOf('applyTimeline').length).toBe(1);
  return view;
}

const slider = () => page.getByRole('slider', { name: RULER_NAME });
const headlineText = () =>
  [
    document.querySelector('[data-testid="history-headline-first"]')?.textContent,
    document.querySelector('[data-testid="history-headline-rest"]')?.textContent
  ].join(' | ');
const expectedAt = (day: number) => {
  const at = headline.at(day);
  return [
    HEADLINE.completed(at.completed),
    HEADLINE.rest(at.removed, at.underWay, at.stalled)
  ].join(' | ');
};

/** A map press on the first slot of `project`. */
function press(project: string, kind: TimelinePick['kind'] = 'tap') {
  const slot = [...slotOf].find(([, p]) => p === project)![0];
  stub.props.timelinePick!({ projectId: slot, parcelId: '3512019', x: 10, y: 10, kind });
}

const panelName = () => page.getByRole('heading', { level: 2 });

async function noViolations() {
  const result = await axe.run(document.body, {
    runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
  });
  expect(
    result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)
  ).toEqual([]);
}

describe('/history', () => {
  it("opens at the record's date, paused, with the ruler from 2005", async () => {
    await open();
    await expect.element(slider()).toHaveAttribute('aria-valuenow', String(RECORD_DAY));
    await expect.element(slider()).toHaveAttribute('aria-valuemin', String(START_DAY));
    await expect.element(slider()).toHaveAttribute('aria-valuemax', String(RECORD_DAY));
    // At the ruler's end, paused: Play replays from 2005.
    await expect.element(page.getByTestId('tl-play-label')).toHaveTextContent('Replay');
    expect(callsOf('setTime')).toEqual([[RECORD_DAY]]);
    await expect.element(page.getByTestId('tl-flag')).toHaveTextContent('Today');
    // The map's input, once: bars off, the update, the looks, the day, the hide lots.
    expect(callsOf('setBarMode')).toEqual([['off']]);
    expect(callsOf('setLotLooks')).toHaveLength(1);
    expect(callsOf('setTime')).toEqual([[RECORD_DAY]]);
    expect(stub.props.historyLots).toEqual(historyFeed(file).hideLots);
    await expect.element(page.getByTestId('history-status')).not.toBeInTheDocument();
  });

  it("the headline reads the playhead's day", async () => {
    await open();
    await expect.poll(headlineText).toBe(expectedAt(RECORD_DAY));
    (slider().element() as HTMLElement).focus();
    await userEvent.keyboard('{Home}');
    await expect.poll(headlineText).toBe(expectedAt(START_DAY));
    for (let i = 0; i < 12; i++) await userEvent.keyboard('{PageUp}');
    const mid = dayOfText('2017-01-01');
    await expect.poll(headlineText).toBe(expectedAt(mid));
    // The three days differ, so a page stuck on one would fail.
    expect(new Set([RECORD_DAY, START_DAY, mid].map(expectedAt)).size).toBe(3);
    // Moving the playhead only sets the map's day: nothing else reaches the map.
    expect(callsOf('applyTimeline')).toHaveLength(1);
    expect(callsOf('setLotLooks')).toHaveLength(1);
    expect(callsOf('setTime').at(-1)).toEqual([mid]);
  });

  it("a press on a slot opens its project's panel with both tracks", async () => {
    await open();
    press('alteration-beside-building', 'hover');
    expect(document.querySelector('[data-testid="history-panel"]')).toBeNull();
    stub.props.timelinePick!({ projectId: '', parcelId: '3512019', x: 1, y: 1, kind: 'tap' });
    expect(document.querySelector('[data-testid="history-panel"]')).toBeNull();
    press('alteration-beside-building');
    await expect.element(panelName()).toHaveTextContent('14 Beside St');
    await expect.element(page.getByRole('heading', { name: PANEL.planning })).toBeVisible();
    await expect.element(page.getByRole('heading', { name: PANEL.permits })).toBeVisible();
    await expect.element(page.getByText('Planning case 2012-000201PRJ')).toBeVisible();
    await expect.element(page.getByText('New building 201503020016')).toBeVisible();
    await expect.element(page.getByText('Completed: 23 homes')).toBeVisible();
    await expect.element(page.getByText('Application filed')).toBeVisible();
    // A press on nothing closes it.
    stub.props.timelinePick!({ projectId: null, kind: 'tap' });
    await expect.element(page.getByTestId('history-panel')).not.toBeInTheDocument();
  });

  it('a panel image reading links to its image', async () => {
    await open();
    press('stalled-slab');
    // A source's link reads its title where it has one, else its name.
    const link = page.getByRole('link', { name: 'Hand-built image reading' });
    await expect
      .element(link)
      .toHaveAttribute('href', 'https://planetarycomputer.microsoft.com/dataset/naip');
    await expect.element(link).toHaveAttribute('target', '_blank');
    await expect.element(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect.element(page.getByText('May 2017 – Feb 2018')).toBeVisible();
  });

  it('a quiet project says since when', async () => {
    await open();
    press('approved-never-begun');
    const note = page.getByTestId('history-panel-note');
    await expect.element(note).toHaveTextContent(NOTES.quiet('May 2016'));
    await expect.element(note).toHaveTextContent(NOTES.neverBegun);
  });

  it('Find an address opens the same panel by keyboard', async () => {
    await open();
    // The stub map has no camera: record where the page sends it.
    const moves: unknown[] = [];
    const camera = stub.map as unknown as Record<string, (o: unknown) => void>;
    camera.easeTo = camera.jumpTo = (o) => moves.push(o);
    const field = page.getByRole('combobox', { name: 'Find an address' });
    await field.click();
    await userEvent.keyboard('14 beside street');
    await expect.element(page.getByRole('option', { name: /^14 Beside St\W+2012$/ })).toBeVisible();
    await expect.element(page.getByTestId('find-address-status')).toHaveTextContent('1 match');
    await userEvent.keyboard('{ArrowDown}');
    await expect.element(field).toHaveAttribute('aria-activedescendant');
    await userEvent.keyboard('{Enter}');
    await expect.element(panelName()).toHaveTextContent('14 Beside St');
    await expect.poll(() => document.activeElement?.tagName).toBe('H2');
    const lot = file.record.projects.find((p) => p.id === 'alteration-beside-building')!.things[0]
      .lots[0];
    expect(moves).toEqual([{ center: file.shapes.lots[lot].anchor, zoom: 16 }]);
    await expect.element(page.getByText('New building 201503020016')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByTestId('history-panel')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(field.element());
  });

  it('shows a retry line when the file fails and loads after Retry', async () => {
    inProcess.fetch = async () => json({}, 404);
    render(PageHost, {
      data: {
        key,
        datasetVersion: 'fixture-0',
        appRelease: 'dev',
        user: null,
        signInAvailable: false
      }
    });
    await expect.element(page.getByRole('alert')).toHaveTextContent(LOAD.failed);
    expect(callsOf('applyTimeline')).toHaveLength(0);
    inProcess.fetch = async () => json(hand);
    await page.getByRole('button', { name: LOAD.retry }).click();
    await expect.poll(() => callsOf('applyTimeline').length).toBe(1);
    await expect.element(page.getByText(LOAD.failed)).not.toBeInTheDocument();
    // The first worker is gone; the second loaded.
    expect(inProcess.workers.map((w) => w.terminated)).toEqual([true, false]);
  });

  it('a failure in the worker takes the same retry line', async () => {
    inProcess.crash = true;
    render(PageHost, {
      data: {
        key,
        datasetVersion: 'fixture-0',
        appRelease: 'dev',
        user: null,
        signInAvailable: false
      }
    });
    await expect.element(page.getByRole('alert')).toHaveTextContent(LOAD.failed);
    inProcess.crash = false;
    await page.getByRole('button', { name: LOAD.retry }).click();
    await expect.poll(() => callsOf('applyTimeline').length).toBe(1);
  });

  it('a panel bucket failure says so in the panel and leaves the map', async () => {
    await open();
    panelAnswer = () => json({}, 503);
    press('alteration-beside-building');
    await expect.element(page.getByText(PANEL.failed)).toBeVisible();
    await expect.element(panelName()).toHaveTextContent('14 Beside St');
    // The map goes on: no load line, nothing sent to it again.
    expect(document.querySelector('[data-testid="history-status"]')).toBeNull();
    expect(callsOf('applyTimeline')).toHaveLength(1);
    expect(callsOf('setLotLooks')).toHaveLength(1);
    panelAnswer = () => json(handPanel);
    await page.getByTestId('history-panel').getByRole('button', { name: PANEL.retry }).click();
    await expect.element(page.getByText('Application filed')).toBeVisible();
  });

  for (const scheme of ['light', 'dark'] as const)
    it(`passes the accessibility check: the page, the panel, the key and the search (${scheme})`, async () => {
      await cdp().send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: scheme }]
      });
      await open();
      await expect.poll(headlineText).toBe(expectedAt(RECORD_DAY));
      await noViolations();
      press('alteration-beside-building');
      await expect.element(page.getByText('Application filed')).toBeVisible();
      await noViolations();
      await page.getByTestId('map-key-toggle').click();
      await expect.element(page.getByTestId('map-key-panel')).toBeVisible();
      await noViolations();
      await page.getByRole('combobox', { name: 'Find an address' }).click();
      await userEvent.keyboard('st');
      await expect.element(page.getByRole('listbox')).toBeVisible();
      await noViolations();
    });
});
