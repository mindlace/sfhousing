/// <reference types="@vitest/browser-playwright" />
// /history (docs/dev/history-page.md, "The page") on the hand-built file: the real worker host runs
// in-process with the test's fetch (in-process-worker.ts), SimMap is a recording stub, and the
// page sits under the real SiteHeader so its pinned headline shows. No timer, no clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import { render } from 'vitest-browser-svelte';
import { cdp, page, userEvent } from 'vitest/browser';
import { flushSync, tick } from 'svelte';
import '../layout.css';
import { manifestUrl } from '$lib/data/manifest';
import { formatShortMonthYear } from '$lib/fzp/format';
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
let panelAnswer: () => Response | Promise<Response>;
let manifestAnswer: () => Response;
/** A dataset the layout may name that the file's shapes are not of. */
const OTHER = '2026-01-01-0123abcd';

beforeEach(async () => {
  stub.reset();
  inProcess.workers.length = 0;
  inProcess.crash = false;
  inProcess.headlineFails = false;
  inProcess.holdPanels = false;
  inProcess.fetch = async () => json(hand);
  manifestAnswer = () => json(manifestJson);
  key = (++keyNumber).toString(16).padStart(16, '0');
  panelAnswer = () => json(handPanel);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === manifestUrl('fixture-0')) return manifestAnswer();
    if (url === manifestUrl(OTHER)) return json({ ...manifestJson, datasetVersion: OTHER });
    if (url === `/history-data/${key}/panel/0.json`) return panelAnswer();
    return json({}, 404);
  });
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: 'light' },
      { name: 'prefers-reduced-motion', value: 'no-preference' }
    ]
  });
  await page.viewport(1280, 800);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await cdp().send('Emulation.setEmulatedMedia', { features: [] });
});

async function open(datasetVersion = 'fixture-0') {
  const view = await render(PageHost, {
    data: {
      key,
      datasetVersion,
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
function press(project: string, kind: TimelinePick['kind'] = 'tap', x = 10, y = 10) {
  const slot = [...slotOf].find(([, p]) => p === project)![0];
  stub.props.timelinePick!({ projectId: slot, parcelId: '3512019', x, y, kind });
}

/** The stub map has no camera: record each move the page asks of it, by how. */
function recordCamera() {
  const moves: { how: 'ease' | 'jump'; to: Record<string, unknown> }[] = [];
  const camera = stub.map as unknown as Record<string, (o: Record<string, unknown>) => void>;
  camera.easeTo = (to) => moves.push({ how: 'ease', to });
  camera.jumpTo = (to) => moves.push({ how: 'jump', to });
  return moves;
}

/** The panel requests the page sent its current worker, with their days. */
const panelDays = () =>
  inProcess.workers
    .at(-1)!
    .sent.filter((m) => m.type === 'panel')
    .map((m) => (m as { day: number }).day);

/** A panel bucket with one more event on the alteration beside the building. */
function bucketWith(extra: Record<string, unknown>) {
  const b = structuredClone(handPanel) as Record<string, { id: string; events: unknown[] }[]>;
  b['alteration-beside-building'][0].events.push(extra);
  return b;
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
    await expect.element(page.getByTestId('tl-play-label')).toMatchTextContent('Replay');
    expect(callsOf('setTime')).toEqual([[RECORD_DAY]]);
    await expect.element(page.getByTestId('tl-flag')).toMatchTextContent('Today');
    // The map's input, once: bars off, the update, the looks, the slots, the day, the hide lots.
    expect(callsOf('setBarMode')).toEqual([['off']]);
    expect(callsOf('setLotLooks')).toHaveLength(1);
    // The slots' projects, so a project model stands in for every slot of its project.
    expect(callsOf('setSlotProjects')).toEqual([[historyFeed(file).slotOf]]);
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
    await expect.element(panelName()).toMatchTextContent('14 Beside St');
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
    await expect.element(note).toMatchTextContent(NOTES.quiet('May 2016'));
    // "Approved, never begun" is the permit's, on its heading.
    await expect.element(page.getByTestId('history-row-note')).toMatchTextContent(NOTES.neverBegun);
    await expect.element(note).not.toMatchTextContent(NOTES.neverBegun);
  });

  it('Find an address opens the same panel by keyboard', async () => {
    await open();
    const moves = recordCamera();
    const field = page.getByRole('combobox', { name: 'Find an address' });
    await field.click();
    await userEvent.keyboard('14 beside street');
    await expect.element(page.getByRole('option', { name: '14 Beside St, 2012' })).toBeVisible();
    await expect.element(page.getByTestId('find-address-status')).toMatchTextContent('1 match');
    await userEvent.keyboard('{ArrowDown}');
    await expect.element(field).toHaveAttribute('aria-activedescendant');
    await userEvent.keyboard('{Enter}');
    await expect.element(panelName()).toMatchTextContent('14 Beside St');
    await expect.poll(() => document.activeElement?.tagName).toBe('H2');
    const lot = file.record.projects.find((p) => p.id === 'alteration-beside-building')!.things[0]
      .lots[0];
    expect(moves).toEqual([
      {
        how: 'ease',
        to: {
          center: file.shapes.lots[lot].anchor,
          zoom: 16,
          padding: { top: 0, right: 0, bottom: 0, left: 0 }
        }
      }
    ]);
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
    await expect.element(page.getByRole('alert')).toMatchTextContent(LOAD.failed);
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
    await expect.element(page.getByRole('alert')).toMatchTextContent(LOAD.failed);
    inProcess.crash = false;
    await page.getByRole('button', { name: LOAD.retry }).click();
    await expect.poll(() => callsOf('applyTimeline').length).toBe(1);
  });

  it('a panel bucket failure says so in the panel and leaves the map', async () => {
    await open();
    panelAnswer = () => json({}, 503);
    press('alteration-beside-building');
    await expect.element(page.getByText(PANEL.failed)).toBeVisible();
    await expect.element(panelName()).toMatchTextContent('14 Beside St');
    // The map goes on: no load line, nothing sent to it again.
    expect(document.querySelector('[data-testid="history-status"]')).toBeNull();
    expect(callsOf('applyTimeline')).toHaveLength(1);
    expect(callsOf('setLotLooks')).toHaveLength(1);
    panelAnswer = () => json(handPanel);
    await page.getByTestId('history-panel').getByRole('button', { name: PANEL.retry }).click();
    await expect.element(page.getByText('Application filed')).toBeVisible();
  });

  it('the panel at an earlier day gives the homes then, and what came later after a divider', async () => {
    await open();
    (slider().element() as HTMLElement).focus();
    await userEvent.keyboard('{Home}');
    press('alteration-beside-building');
    await expect.element(panelName()).toMatchTextContent('14 Beside St');
    await expect
      .element(page.getByTestId('history-panel-after').first())
      .toMatchTextContent('After Jan 2005');
    // Nothing was so in January 2005: no homes line.
    await expect.element(page.getByTestId('history-panel-homes')).not.toBeInTheDocument();
    await expect
      .element(page.getByTestId('history-panel-later').first())
      .toMatchTextContent('Application filed');
  });

  it('the open panel follows the playhead only while paused', async () => {
    await open();
    press('alteration-beside-building');
    await expect.element(page.getByText('Application filed')).toBeVisible();
    expect(panelDays()).toEqual([RECORD_DAY]);
    (slider().element() as HTMLElement).focus();
    await userEvent.keyboard('{Home}');
    await expect.poll(panelDays).toEqual([RECORD_DAY, START_DAY]);
    await expect.element(page.getByTestId('history-panel-after').first()).toBeVisible();
    // Playing: the day moves, the panel asks nothing.
    await page.getByTestId('tl-play').click();
    await expect
      .poll(() => Number(slider().element().getAttribute('aria-valuenow')))
      .toBeGreaterThan(START_DAY + 31);
    expect(panelDays()).toEqual([RECORD_DAY, START_DAY]);
    await page.getByTestId('tl-play').click();
    await expect.element(page.getByTestId('tl-play-label')).toMatchTextContent('Play');
    const rested = Number(slider().element().getAttribute('aria-valuenow'));
    await expect.poll(panelDays).toEqual([RECORD_DAY, START_DAY, rested]);
  });

  it('a drag with the panel open asks one day at a time, and the panel follows it', async () => {
    await open();
    press('alteration-beside-building');
    await expect.element(page.getByText('Application filed')).toBeVisible();
    const worker = inProcess.workers[0];
    inProcess.holdPanels = true;
    const ruler = slider().element() as HTMLElement;
    const box = ruler.getBoundingClientRect();
    const dayNow = () => Number(ruler.getAttribute('aria-valuenow'));
    const divider = () => page.getByTestId('history-panel-after').first();
    const status = () => page.getByTestId('history-panel').getByRole('status');
    // At most one request on its way, and the panel never goes to Loading.
    const steady = () => {
      expect(worker.held.length).toBeLessThanOrEqual(1);
      expect(status().element().textContent).not.toContain(PANEL.loading);
    };
    const drag = (type: string, share: number) => {
      ruler.dispatchEvent(
        new PointerEvent(type, {
          clientX: box.left + box.width * share,
          clientY: box.top + 5,
          pointerId: 1,
          button: 0,
          bubbles: true
        })
      );
      flushSync();
      steady();
    };
    const answer = async () => {
      steady();
      worker.held.shift()!();
      await tick();
      steady();
    };

    drag('pointerdown', 0.05);
    const first = dayNow();
    await expect.poll(panelDays).toEqual([RECORD_DAY, first]);
    for (const share of [0.1, 0.15, 0.2]) drag('pointermove', share);
    const passed = dayNow();
    // The record's day still shows, and nothing more was asked while the first is on its way.
    await expect.element(page.getByText('Application filed')).toBeVisible();
    expect(panelDays()).toEqual([RECORD_DAY, first]);
    // The day passed on the way is shown while the latest is asked.
    await answer();
    await expect.element(divider()).toMatchTextContent(PANEL.after(formatShortMonthYear(first)));
    await expect.poll(panelDays).toEqual([RECORD_DAY, first, passed]);
    drag('pointermove', 0.3);
    drag('pointerup', 0.3);
    const last = dayNow();
    await answer();
    await expect.element(divider()).toMatchTextContent(PANEL.after(formatShortMonthYear(passed)));
    await expect.poll(panelDays).toEqual([RECORD_DAY, first, passed, last]);
    await answer();
    await expect.element(divider()).toMatchTextContent(PANEL.after(formatShortMonthYear(last)));
    expect(panelDays().at(-1)).toBe(last);
    expect(worker.held).toHaveLength(0);
  });

  it('a second press while the first panel loads wins', async () => {
    await open();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    panelAnswer = async () => {
      await held;
      return json(handPanel);
    };
    press('approved-never-begun');
    await expect.element(panelName()).toMatchTextContent('2 Approved Ave');
    press('alteration-beside-building');
    await expect.element(panelName()).toMatchTextContent('14 Beside St');
    release();
    await expect.element(page.getByText('New building 201503020016')).toBeVisible();
    await expect.element(panelName()).toMatchTextContent('14 Beside St');
    await expect.poll(() => document.activeElement?.textContent?.trim()).toBe('14 Beside St');
  });

  it('a map that cannot start ends the loading line; its own alert speaks', async () => {
    stub.autoReady = false;
    await render(PageHost, {
      data: {
        key,
        datasetVersion: 'fixture-0',
        appRelease: 'dev',
        user: null,
        signInAvailable: false
      }
    });
    await expect.element(page.getByTestId('history-status')).toMatchTextContent(LOAD.loading);
    await expect.poll(() => typeof stub.props.onfailed).toBe('function');
    stub.props.onfailed!();
    await expect.element(page.getByTestId('history-status')).not.toBeInTheDocument();
  });

  it('a manifest failure gives the retry line, and Retry loads the map', async () => {
    manifestAnswer = () => json({}, 503);
    render(PageHost, {
      data: {
        key,
        datasetVersion: 'fixture-0',
        appRelease: 'dev',
        user: null,
        signInAvailable: false
      }
    });
    await expect.element(page.getByRole('alert')).toMatchTextContent(LOAD.failed);
    expect(callsOf('applyTimeline')).toHaveLength(0);
    manifestAnswer = () => json(manifestJson);
    await page.getByRole('button', { name: LOAD.retry }).click();
    await expect.poll(() => callsOf('applyTimeline').length).toBe(1);
  });

  it("reads the manifest for the file's own dataset", async () => {
    const asked: string[] = [];
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return base(url);
    });
    // The layout names another dataset; the file's shapes are of fixture-0.
    await open(OTHER);
    expect(asked).toContain(manifestUrl('fixture-0'));
    expect(stub.props.manifest!.datasetVersion).toBe('fixture-0');
    expect(callsOf('applyTimeline')).toHaveLength(1);
  });

  it('a headline that fails gives the retry line, and Retry brings it', async () => {
    inProcess.headlineFails = true;
    await open();
    await expect.element(page.getByRole('alert')).toMatchTextContent(LOAD.failed);
    inProcess.headlineFails = false;
    await page.getByRole('button', { name: LOAD.retry }).click();
    await expect.poll(headlineText).toBe(expectedAt(RECORD_DAY));
    // The map was fed once.
    expect(callsOf('applyTimeline')).toHaveLength(1);
  });

  it('a worker that fails after the feed: the panel says so and Retry answers', async () => {
    await open();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    panelAnswer = async () => {
      await held;
      return json(handPanel);
    };
    press('alteration-beside-building');
    await expect
      .element(page.getByTestId('history-panel').getByRole('status'))
      .toMatchTextContent(PANEL.loading);
    inProcess.workers[0].crashNow();
    release();
    await expect.element(page.getByText(PANEL.failed)).toBeVisible();
    // The page's load is fine: no retry line over the map.
    expect(document.querySelector('[data-testid="history-status"]')).toBeNull();
    await page.getByTestId('history-panel').getByRole('button', { name: PANEL.retry }).click();
    await expect.element(page.getByText('Application filed')).toBeVisible();
    expect(inProcess.workers).toHaveLength(2);
    expect(callsOf('applyTimeline')).toHaveLength(1);
  });

  it('a restarted worker that fails: the panel says so, and Retry starts another', async () => {
    await open();
    inProcess.workers[0].crashNow();
    // The restarted worker cannot read the file.
    inProcess.fetch = async () => json({}, 503);
    press('alteration-beside-building');
    await expect.element(page.getByText(PANEL.failed)).toBeVisible();
    expect(inProcess.workers).toHaveLength(2);
    expect(document.querySelector('[data-testid="history-status"]')).toBeNull();
    inProcess.fetch = async () => json(hand);
    await page.getByTestId('history-panel').getByRole('button', { name: PANEL.retry }).click();
    await expect.element(page.getByText('Application filed')).toBeVisible();
    expect(inProcess.workers).toHaveLength(3);
    expect(callsOf('applyTimeline')).toHaveLength(1);
  });

  it('a restarted worker that dies before its feed: the panel says so, and Retry answers', async () => {
    await open();
    inProcess.workers[0].crashNow();
    inProcess.crash = true;
    press('alteration-beside-building');
    await expect.element(page.getByText(PANEL.failed)).toBeVisible();
    inProcess.crash = false;
    await page.getByTestId('history-panel').getByRole('button', { name: PANEL.retry }).click();
    await expect.element(page.getByText('Application filed')).toBeVisible();
    expect(inProcess.workers).toHaveLength(3);
  });

  describe('a panel while the worker restarts ends ready or failed, never loading', () => {
    const status = () => page.getByTestId('history-panel').getByRole('status');
    const closeByMap = () => stub.props.timelinePick!({ projectId: null, kind: 'tap' });

    /** Kills the first worker and holds the next one's file until `release`. */
    async function crashAndHold() {
      await open();
      inProcess.workers[0].crashNow();
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const answer = { ok: true };
      inProcess.fetch = async () => {
        await held;
        return answer.ok ? json(hand) : json({}, 503);
      };
      return { release, answer };
    }

    /** What a worker posts to the page, by type, from now on. */
    function postsOf(w: (typeof inProcess.workers)[number]): string[] {
      const types: string[] = [];
      const deliver = w.onmessage!;
      w.onmessage = (e) => {
        types.push(e.data.type);
        deliver(e);
      };
      return types;
    }

    it('crash, open, close, feed, open', async () => {
      const { release } = await crashAndHold();
      press('alteration-beside-building');
      await expect.element(status()).toMatchTextContent(PANEL.loading);
      const posts = postsOf(inProcess.workers[1]);
      closeByMap();
      await expect.element(page.getByTestId('history-panel')).not.toBeInTheDocument();
      release();
      await expect.poll(() => posts).toContain('headline');
      press('stalled-floors');
      await expect.element(page.getByText('Stalled: 24 homes, since Jan 2017')).toBeVisible();
      expect(inProcess.workers).toHaveLength(2);
    });

    it('crash, open, close, the new worker fails, open', async () => {
      const { release, answer } = await crashAndHold();
      answer.ok = false;
      press('alteration-beside-building');
      await expect.poll(() => inProcess.workers.length).toBe(2);
      const posts = postsOf(inProcess.workers[1]);
      closeByMap();
      release();
      await expect.poll(() => posts).toContain('failed');
      inProcess.fetch = async () => json(hand);
      press('stalled-floors');
      await expect.element(page.getByText('Stalled: 24 homes, since Jan 2017')).toBeVisible();
      expect(inProcess.workers).toHaveLength(3);
    });

    it('crash, open A, open B, feed: B is shown', async () => {
      const { release } = await crashAndHold();
      press('alteration-beside-building');
      press('stalled-floors');
      await expect.element(panelName()).toMatchTextContent('6 Floors St');
      await expect.element(status()).toMatchTextContent(PANEL.loading);
      release();
      await expect.element(page.getByText('Stalled: 24 homes, since Jan 2017')).toBeVisible();
      expect(inProcess.workers[1].sent.filter((m) => m.type === 'panel')).toEqual([
        expect.objectContaining({ project: 'stalled-floors' })
      ]);
    });

    it('crash, open A, close, open B, feed', async () => {
      const { release } = await crashAndHold();
      press('alteration-beside-building');
      closeByMap();
      press('stalled-floors');
      release();
      await expect.element(page.getByText('Stalled: 24 homes, since Jan 2017')).toBeVisible();
    });

    it('crash, move, the restart fails: the panel says so each time, and Retry answers', async () => {
      await open();
      press('alteration-beside-building');
      await expect.element(page.getByText('Application filed')).toBeVisible();
      inProcess.workers[0].crashNow();
      (slider().element() as HTMLElement).focus();
      await userEvent.keyboard('{Home}');
      // The playhead starts no worker: the panel cannot follow it, and says so.
      const retry = page.getByTestId('history-panel').getByRole('button', { name: PANEL.retry });
      await expect.element(retry).toBeVisible();
      expect(inProcess.workers).toHaveLength(1);
      inProcess.fetch = async () => json({}, 503);
      await retry.click();
      await expect.element(retry).toBeVisible();
      expect(inProcess.workers).toHaveLength(2);
      inProcess.fetch = async () => json(hand);
      await retry.click();
      await expect.element(page.getByTestId('history-panel-after').first()).toBeVisible();
      expect(inProcess.workers).toHaveLength(3);
      expect(panelDays()).toEqual([START_DAY]);
    });

    it('feed in, headline fails, open: the same worker answers the panel', async () => {
      inProcess.headlineFails = true;
      await open();
      await expect.element(page.getByRole('alert')).toMatchTextContent(LOAD.failed);
      press('alteration-beside-building');
      await expect.element(page.getByText('Application filed')).toBeVisible();
      expect(inProcess.workers).toHaveLength(1);
      // The notice stays until a headline comes: Retry brings one and it goes.
      inProcess.headlineFails = false;
      await page.getByRole('button', { name: LOAD.retry }).click();
      await expect.poll(headlineText).toBe(expectedAt(RECORD_DAY));
      await expect.element(page.getByText(LOAD.failed)).not.toBeInTheDocument();
    });

    it('the same project reopened while its request is in flight is answered', async () => {
      // After a headline failure the worker still answers: the reopen waits on the same request.
      inProcess.headlineFails = true;
      await open();
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      panelAnswer = async () => {
        await held;
        return json(handPanel);
      };
      press('alteration-beside-building');
      await expect.element(status()).toMatchTextContent(PANEL.loading);
      closeByMap();
      press('alteration-beside-building');
      await expect.element(status()).toMatchTextContent(PANEL.loading);
      release();
      await expect.element(page.getByText('Application filed')).toBeVisible();
      expect(document.body.textContent).not.toContain(PANEL.failed);
    });

    it('the playhead moved while the worker restarts: the panel is of the new day', async () => {
      const { release } = await crashAndHold();
      press('alteration-beside-building');
      await expect.element(status()).toMatchTextContent(PANEL.loading);
      await expect.poll(() => inProcess.workers.length).toBe(2);
      (slider().element() as HTMLElement).focus();
      await userEvent.keyboard('{Home}');
      await expect.element(slider()).toHaveAttribute('aria-valuenow', String(START_DAY));
      release();
      await expect.element(page.getByTestId('history-panel-after').first()).toBeVisible();
      expect(panelDays()).toEqual([START_DAY]);
    });
  });

  it('another project opened while a restarted worker loads shows Loading, never the failure', async () => {
    await open();
    inProcess.workers[0].crashNow();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    inProcess.fetch = async () => {
      await held;
      return json(hand);
    };
    let failureShown = false;
    const watch = new MutationObserver(() => {
      if (document.body.textContent?.includes(PANEL.failed)) failureShown = true;
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      press('alteration-beside-building');
      await expect.element(panelName()).toMatchTextContent('14 Beside St');
      press('stalled-floors');
      await expect.element(panelName()).toMatchTextContent('6 Floors St');
      // The second press found the bucket and asked the worker, or waits on the feed: either way
      // the bucket is read before the feed comes.
      await expect.poll(() => inProcess.workers.length).toBe(2);
      await expect
        .element(page.getByTestId('history-panel').getByRole('status'))
        .toMatchTextContent(PANEL.loading);
      release();
      await expect.element(page.getByText('Stalled: 24 homes, since Jan 2017')).toBeVisible();
      expect(failureShown).toBe(false);
    } finally {
      watch.disconnect();
    }
  });

  it('under reduced motion Find jumps', async () => {
    await cdp().send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await open();
    const moves = recordCamera();
    await page.getByRole('combobox', { name: 'Find an address' }).click();
    await userEvent.keyboard('14 beside{Enter}');
    await expect.element(panelName()).toMatchTextContent('14 Beside St');
    expect(moves.map((m) => m.how)).toEqual(['jump']);
  });

  it('on a phone the found site is eased above the sheet, and the key is hidden', async () => {
    await page.viewport(390, 844);
    await open();
    const moves = recordCamera();
    await expect.element(page.getByTestId('map-key-toggle')).toBeVisible();
    await page.getByRole('combobox', { name: 'Find an address' }).click();
    await userEvent.keyboard('14 beside{Enter}');
    await expect.element(page.getByText('Application filed')).toBeVisible();
    const box = page.getByTestId('history-map-box').element().getBoundingClientRect();
    const sheet = page.getByTestId('history-panel').element().getBoundingClientRect();
    const padding = moves[0].to.padding as { bottom: number };
    // The padding keeps the site above the sheet at its tallest.
    expect(padding.bottom).toBeGreaterThanOrEqual(box.bottom - sheet.top);
    expect(padding.bottom).toBeLessThan(box.height);
    await expect.element(page.getByTestId('map-key-toggle')).not.toBeVisible();
    // The sheet leaves the map's credit row clear.
    expect(sheet.bottom).toBeLessThanOrEqual(box.bottom - 20);
  });

  it("on a phone the sheet is the map's full width, and the map's corner buttons hide under it", async () => {
    await page.viewport(375, 812);
    await open();
    // The map's own bottom-left controls (zoom and compass, or Reset view on a touch screen).
    const box = page.getByTestId('history-map-box').element();
    const zoom = document.createElement('div');
    zoom.className = 'maplibregl-ctrl-bottom-left';
    zoom.textContent = 'Zoom';
    const reset = document.createElement('button');
    reset.className = 'sim-map-reset';
    reset.textContent = 'Reset view';
    box.appendChild(zoom);
    box.appendChild(reset);
    const shown = () => [zoom, reset].map((e) => getComputedStyle(e).display !== 'none');
    expect(shown()).toEqual([true, true]);
    // 399 Fremont St's panel was narrower than the screen: a short panel is full width too.
    press('alteration-beside-building');
    await expect.element(page.getByText('Application filed')).toBeVisible();
    const sheet = page.getByTestId('history-panel').element().getBoundingClientRect();
    expect(sheet.width).toBeCloseTo(box.getBoundingClientRect().width, 0);
    expect(shown()).toEqual([false, false]);
    await page.getByRole('button', { name: PANEL.close }).click();
    await expect.element(page.getByTestId('history-panel')).not.toBeInTheDocument();
    expect(shown()).toEqual([true, true]);
  });

  it('on a phone a press under the sheet moves the site above it; one above does not', async () => {
    await page.viewport(390, 844);
    await open();
    const moves = recordCamera();
    press('alteration-beside-building', 'tap', 100, 40);
    await expect.element(page.getByText('Application filed')).toBeVisible();
    expect(moves).toEqual([]);
    const box = page.getByTestId('history-map-box').element().getBoundingClientRect();
    press('alteration-beside-building', 'tap', 100, box.height - 30);
    await expect.poll(() => moves.length).toBe(1);
    expect(moves[0].how).toBe('ease');
    expect((moves[0].to.padding as { bottom: number }).bottom).toBeGreaterThan(0);
    const { lng, lat } = stub.map.unproject([100, box.height - 30]);
    expect(moves[0].to.center).toEqual([lng, lat]);
    // On a desktop nothing is covered: no move.
  });

  it('on a phone a press with no ground under it moves nothing', async () => {
    await page.viewport(390, 844);
    await open();
    const moves = recordCamera();
    stub.sky = true;
    const box = page.getByTestId('history-map-box').element().getBoundingClientRect();
    press('alteration-beside-building', 'tap', 100, box.height - 30);
    await expect.element(page.getByText('Application filed')).toBeVisible();
    expect(moves).toEqual([]);
  });

  it('a source with several links: each opens a new tab with its rel, at 24 px', async () => {
    panelAnswer = () =>
      json(
        bucketWith({
          event: 'site-cleared',
          when: { month: '2013-04' },
          support: 'single',
          sources: [
            { name: 'Google Earth', link: 'https://earth.google.com/1' },
            { name: 'Google Earth', link: 'https://earth.google.com/2' }
          ]
        })
      );
    await open();
    press('alteration-beside-building');
    for (const k of [1, 2]) {
      const link = page.getByRole('link', { name: `Google Earth ${k}` });
      await expect.element(link).toHaveAttribute('href', `https://earth.google.com/${k}`);
      await expect.element(link).toHaveAttribute('target', '_blank');
      await expect.element(link).toHaveAttribute('rel', 'noopener noreferrer');
      const r = link.element().getBoundingClientRect();
      expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(24);
    }
  });

  it('record text holding markup is shown as text', async () => {
    const markup = '<img src=x onerror="window.hit=1"><b>bold</b>';
    panelAnswer = () =>
      json(
        bucketWith({
          event: 'reported',
          when: { year: 2013 },
          support: 'single',
          sources: [{ name: markup, title: markup, quote: markup }]
        })
      );
    await open();
    press('alteration-beside-building');
    const panel = page.getByTestId('history-panel');
    await expect.element(panel.getByText(markup).first()).toBeVisible();
    expect(panel.element().querySelector('img, b')).toBeNull();
  });

  it('closing a panel opened from the map puts focus on the map, not the page', async () => {
    await open();
    press('alteration-beside-building');
    await expect.element(page.getByText('Application filed')).toBeVisible();
    await page.getByTestId('history-panel-close').click();
    await expect.element(page.getByTestId('history-panel')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    // The stub's canvas is not in the page, so focus goes to the search; the real map's canvas
    // takes it.
    expect(document.activeElement).toBe(
      page.getByRole('combobox', { name: 'Find an address' }).element()
    );
  });

  it("the panel's status region is there before its words", async () => {
    await open();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    panelAnswer = async () => {
      await held;
      return json(handPanel);
    };
    press('alteration-beside-building');
    const status = page.getByTestId('history-panel').getByRole('status');
    await expect.element(status).toMatchTextContent(PANEL.loading);
    release();
    await expect.element(page.getByText('Application filed')).toBeVisible();
    // Still there, empty, for the next load.
    expect(
      page.getByTestId('history-panel').element().querySelector('[role="status"]')
    ).not.toBeNull();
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
