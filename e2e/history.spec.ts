// /history in the browser (docs/dev/history-page.md, "The page"): the hand-built file on fixture-0,
// served from local R2 under the key playwright.config.ts passes as HISTORY_KEY (the folder
// `cli.ts fixture` writes, e2e/fixtures/history/<key>/). Reads the map's debug hook
// (window.__sfhMap, VITE_E2E build) and the page's own state; every wait is a state, never a time.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SfhFzpDebug } from '../src/lib/fzp/debug';
import type { SfhMapDebug } from '../src/lib/map/debug';
import type { TimelineSnapshot } from '../src/lib/map/timelapse/types';
import { expectNoA11yViolations } from './helpers/a11y';
import { HISTORY_FIXTURE_DIR, historyFixtureKey } from './helpers/history-fixture';
import { waitFilled } from './helpers/run';
import { FRAME, jumpAndIdle, type LngLat } from './helpers/sharing';

type Win = Window & { __sfhMap?: SfhMapDebug; __sfhFzp?: SfhFzpDebug };

type HandFile = {
  record: { recordDate: string; rulerStart: string };
  shapes: { lots: Record<string, { anchor: LngLat }> };
};
/**
 * The fixture's file, read in `beforeAll`: without the fixture only these tests fail, naming the
 * command that writes it.
 */
let hand: HandFile;

/** The page's day number of a calendar day: whole days since 1970-01-01, UTC. */
const dayOf = (text: string): number => {
  const [y, m, d] = text.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};
let RECORD_DAY = 0;
let START_DAY = 0;
/** The stalled project's lot: work began 2015, paused 2017, never resumed. */
const STALLED = { project: 'stalled-floors', name: '6 Floors St', lot: '3512008' };

const slider = (page: Page) => page.getByRole('slider', { name: 'Date in the record' });
const panel = (page: Page) => page.getByTestId('history-panel');
const snap = (page: Page): Promise<TimelineSnapshot | null> =>
  page.evaluate(() => (window as Win).__sfhMap?.timelineSnapshot() ?? null);
const headlineText = (page: Page): Promise<string> =>
  page.evaluate(() =>
    ['history-headline-first', 'history-headline-rest']
      .map((id) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? '')
      .join(' | ')
  );

/** The page's paths of the dataset's calibration: the history page reads none. */
function scenarioRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.includes('/scenarios/')) urls.push(r.url());
  });
  return urls;
}

/** Opens /history and waits for its map to hold the file: the loading line gone, looks in. */
async function openHistory(page: Page): Promise<void> {
  const res = await page.goto('/history');
  expect(res?.status()).toBe(200);
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready');
  await page.waitForFunction(() => {
    const s = (window as Win).__sfhMap?.timelineSnapshot();
    return !!s && s.looks > 0 && s.pending === 0;
  });
  // The map has the file, so the loading line has gone, and no failure shows.
  await expect(page.getByTestId('history-status')).toHaveCount(0);
}

/**
 * The map at rest on the playhead's day: the timeline holds that day with nothing queued and the
 * demolish pump done, and MapLibre idle with every tile in after a repaint.
 */
async function settled(page: Page): Promise<TimelineSnapshot> {
  const day = Number(await slider(page).getAttribute('aria-valuenow'));
  await page.waitForFunction((d) => {
    const s = (window as Win).__sfhMap?.timelineSnapshot();
    return !!s && s.day === d && s.pending === 0;
  }, day);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
        map.once('idle', () => resolve());
        map.triggerRepaint();
      })
  );
  return (await snap(page))!;
}

/** A mouse drag along the ruler from day `from` to day `to`, through `steps` moves. */
async function scrub(page: Page, from: number, to: number, steps = 12): Promise<void> {
  const box = (await slider(page).boundingBox())!;
  const x = (day: number) => box.x + ((day - START_DAY) / (RECORD_DAY - START_DAY)) * box.width;
  const y = box.y + box.height / 2;
  await page.mouse.move(Math.min(x(from), box.x + box.width - 1), y);
  await page.mouse.down();
  await page.mouse.move(x(to), y, { steps });
  await page.mouse.up();
}

/** The page point where a press picks `project`'s lot look on `lot`, once one does. */
async function lookPoint(page: Page, project: string, lot: LngLat): Promise<[number, number]> {
  const handle = await page.waitForFunction(
    ([id, ll]) => {
      const debug = (window as Win).__sfhMap;
      const map = debug?.map;
      if (!debug || !map) return null;
      const canvas = map.getCanvas();
      const r = canvas.getBoundingClientRect();
      const p = map.project(ll);
      for (const [dx, dy] of [
        [0, 0],
        [0, -6],
        [0, 6],
        [-6, 0],
        [6, 0]
      ]) {
        const point: [number, number] = [r.left + p.x + dx, r.top + p.y + dy];
        if (document.elementFromPoint(point[0], point[1]) !== canvas) continue;
        if (debug.lotAt(p.x + dx, p.y + dy)?.projectId === id) return point;
      }
      return null;
    },
    [project, lot] as const
  );
  return (await handle.jsonValue())!;
}

/** The page point of a lot's anchor on the map. */
const pointOf = (page: Page, ll: LngLat): Promise<{ x: number; y: number; canvas: boolean }> =>
  page.evaluate((at) => {
    const map = (window as Win).__sfhMap!.map!;
    const canvas = map.getCanvas();
    const r = canvas.getBoundingClientRect();
    const p = map.project(at);
    const x = r.left + p.x;
    const y = r.top + p.y;
    return { x, y, canvas: document.elementFromPoint(x, y) === canvas };
  }, ll);

/**
 * The colour the screen shows at a page point, `[r, g, b]`: a one-pixel screenshot, decoded by the
 * page itself.
 */
async function pixelAt(page: Page, x: number, y: number): Promise<number[]> {
  const png = await page.screenshot({
    clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 },
    scale: 'css'
  });
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(1, 1).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, png.toString('base64'));
}

/**
 * The colour of a look's near swatch in the map key, `[r, g, b]`: the theme's own token. Opens the
 * key to read it when closed, and leaves it as it was.
 */
async function keyColour(page: Page, look: string): Promise<number[]> {
  const toggle = page.getByTestId('map-key-toggle');
  const panel = page.getByTestId('map-key-panel');
  const wasOpen = (await toggle.getAttribute('aria-expanded')) === 'true';
  if (!wasOpen) await toggle.click();
  const floors = panel.locator(`[data-key-row="${look}"] [data-part="floors"]`);
  await expect(floors).toBeVisible();
  const css = await floors.evaluate((el) => getComputedStyle(el).backgroundColor);
  if (!wasOpen) {
    await toggle.click();
    await expect(panel).toBeHidden();
  }
  return css.match(/\d+/g)!.slice(0, 3).map(Number);
}

/** The project of the lot look a press at the page point would pick now, else null. */
const lotAtPoint = (page: Page, at: { x: number; y: number }): Promise<string | null> =>
  page.evaluate((p) => {
    const debug = (window as Win).__sfhMap!;
    const r = debug.map!.getCanvas().getBoundingClientRect();
    return debug.lotAt(p.x - r.left, p.y - r.top)?.projectId ?? null;
  }, at);

/** A tap on the phone, a click on the desktop. */
async function press(page: Page, isMobile: boolean, x: number, y: number): Promise<void> {
  if (isMobile) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

test.use({ reducedMotion: 'reduce' });

test.describe('/history', () => {
  test.beforeAll(() => {
    const file = join(HISTORY_FIXTURE_DIR, historyFixtureKey(), 'history.json');
    hand = JSON.parse(readFileSync(file, 'utf8')) as HandFile;
    RECORD_DAY = dayOf(hand.record.recordDate);
    START_DAY = dayOf(hand.record.rulerStart);
  });

  test("opens paused at the record's date", async ({ page }) => {
    const scenarios = scenarioRequests(page);
    await openHistory(page);
    await expect(slider(page)).toHaveAttribute('aria-valuenow', String(RECORD_DAY));
    await expect(slider(page)).toHaveAttribute('aria-valuemin', String(START_DAY));
    await expect(page.getByTestId('tl-play-label')).toHaveText('Replay');
    expect(await headlineText(page)).toMatch(/completed in the last 12 months \| .* stalled$/);
    const s = (await snap(page))!;
    expect(s.day).toBe(RECORD_DAY);
    expect(s.barMode).toBe('off');
    expect(scenarios).toEqual([]);
  });

  test('plays and the headline moves', async ({ page }) => {
    const scenarios = scenarioRequests(page);
    await openHistory(page);
    // From January 2019: 14 Beside St completes 23 homes on 11 March 2019, a few frames on.
    const from = dayOf('2019-01-01');
    await slider(page).focus();
    await page.keyboard.press('Home');
    for (let year = 2005; year < 2019; year++) await page.keyboard.press('PageUp');
    await expect(slider(page)).toHaveAttribute('aria-valuenow', String(from));
    const atStart = await headlineText(page);
    await page.getByTestId('tl-play').click();
    await expect(page.getByTestId('tl-play-label')).toHaveText('Pause');
    await expect.poll(() => headlineText(page)).not.toBe(atStart);
    expect(Number(await slider(page).getAttribute('aria-valuenow'))).toBeGreaterThan(from);
    expect(scenarios).toEqual([]);
  });

  test('scrubs to 2019 from both sides to the same picture', async ({ page }) => {
    await openHistory(page);
    await jumpAndIdle(page, { ...FRAME, zoom: 17.5 });
    const target = dayOf('2019-06-15');
    const canvas = page.locator('canvas.maplibregl-canvas');

    await scrub(page, START_DAY, target);
    const fromBefore = await settled(page);
    const pictureFromBefore = await canvas.screenshot();
    const day = fromBefore.day;
    expect(new Date(day * 86_400_000).getUTCFullYear()).toBe(2019);

    await scrub(page, RECORD_DAY, target);
    const fromAfter = await settled(page);
    expect(fromAfter.day).toBe(day);
    const pictureFromAfter = await canvas.screenshot();

    const seen = (s: TimelineSnapshot) => ({
      day: s.day,
      looksShown: s.looksShown,
      parts: s.parts,
      demolishApplied: s.demolish.applied
    });
    expect(seen(fromAfter)).toEqual(seen(fromBefore));
    expect(fromBefore.looksShown).toBeGreaterThan(0);
    expect(pictureFromAfter.equals(pictureFromBefore)).toBe(true);

    // The look follows the day on the GPU: 6 Floors St's stalled floors (from 30 Jan 2017) are
    // drawn and picked in 2019, and neither in June 2016, while the building rises.
    const anchor = hand.shapes.lots[STALLED.lot].anchor;
    const at = await pointOf(page, anchor);
    expect(at.canvas).toBe(true);
    expect(await lotAtPoint(page, at)).toBe(STALLED.project);
    // The floors' colour as the key draws it (the theme's look-stalled); the mesh layer lights the
    // roof as MapLibre lights its extrusions (fillExtrusionLit), which scales every channel by about
    // one factor. For this grey the directional term is at most 1, so only the shader's ambient
    // `color += 0.03` lifts a channel past its token: at most 1 + 0.03 / c, plus a byte's rounding.
    const token = await keyColour(page, 'stalled');
    const stalled = await pixelAt(page, at.x, at.y);
    const shade = stalled.map((c, i) => c / token[i]);
    expect(Math.max(...shade) - Math.min(...shade)).toBeLessThan(0.015);
    expect(shade[0]).toBeGreaterThan(0.3);
    expect(shade[0]).toBeLessThanOrEqual(1 + 0.03 / (token[0] / 255) + 0.01);
    await scrub(page, target, dayOf('2016-06-15'));
    await settled(page);
    const rising = await pixelAt(page, at.x, at.y);
    expect(Math.max(...rising.map((c, i) => Math.abs(c - stalled[i])))).toBeGreaterThan(24);
    expect(await lotAtPoint(page, at)).toBeNull();

    // The pixels see the day: the record's date draws another picture.
    await slider(page).focus();
    await page.keyboard.press('End');
    await settled(page);
    expect((await canvas.screenshot()).equals(pictureFromBefore)).toBe(false);
  });

  test('presses the stalled lot and opens its panel', async ({ page, isMobile }) => {
    await openHistory(page);
    await jumpAndIdle(page, { ...FRAME, center: hand.shapes.lots[STALLED.lot].anchor, zoom: 18 });
    const [x, y] = await lookPoint(page, STALLED.project, hand.shapes.lots[STALLED.lot].anchor);
    await press(page, isMobile, x, y);
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText(STALLED.name);
    await expect(page.getByTestId('history-panel-homes')).toContainText(
      'Stalled: 24 homes, since Jan 2017'
    );
  });

  test('finds an address and opens its panel by keyboard', async ({ page }) => {
    await openHistory(page);
    const field = page.getByRole('combobox', { name: 'Find an address' });
    await field.focus();
    await page.keyboard.type('6 floors');
    await expect(page.getByRole('option', { name: /^6 Floors St/ })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText(STALLED.name);
    await expect(panel(page).getByRole('heading', { level: 2 })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(field).toBeFocused();
  });

  test('passes the accessibility check open and with the panel', async ({ page }) => {
    await openHistory(page);
    await expectNoA11yViolations(page);
    const field = page.getByRole('combobox', { name: 'Find an address' });
    await field.focus();
    await page.keyboard.type('6 floors');
    await expect(page.getByRole('option', { name: /^6 Floors St/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('history-panel-homes')).toBeVisible();
    await expectNoA11yViolations(page);
  });
});

test('the simulation draws no lot looks', async ({ page }) => {
  // The open game: `/` is the simulation tool with its forecast filled.
  await page.goto('/');
  await page.waitForFunction(() => (window as Win).__sfhFzp?.phase === 'ready');
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready');
  await waitFilled(page);
  await page.waitForFunction(() => {
    const s = (window as Win).__sfhMap?.timelineSnapshot();
    return !!s && s.cells > 0 && s.pending === 0;
  });
  const s = (await snap(page))!;
  expect(s.looks).toBe(0);
  expect(s.looksShown).toBe(0);
  expect(s.barMode).toBe('far');
});
