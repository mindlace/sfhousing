/// <reference types="@vitest/browser-playwright" />
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { monthFirstDay } from '$lib/sim/world/months';
import { parseCalibration } from '$lib/timelapse/model';
import { miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import { outlookRowText } from './round-setting-view';
import { outlookMarks, outlookViewOf, type OutlookView } from './outlook-view';
import type { SimPolicy4 } from './policy4';
import { outlookRef } from './rows';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import TimelineHost from './test/TimelineHost.svelte';
import type { WorldSetting } from './world-setting';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const asOf = cal.asOf;
const doc: SimPolicy4 = { schema: 4, kinds: { zoning: [], permitting: [], money: [] } };
const view = (w: WorldSetting) => outlookViewOf(cal, asOf, w, false);

async function setup(outlook: OutlookView, width = 1280, outlookText?: string) {
  await page.viewport(width, 900);
  const onselect = vi.fn();
  await render(TimelineHost, {
    props: {
      policy: doc,
      calibration: cal,
      asOf,
      readonly: false,
      selected: null,
      onselect,
      onedit: vi.fn(),
      onadd: vi.fn(),
      playheadMonth: 1,
      playheadDay: monthFirstDay(asOf, 1),
      outlook,
      ...(outlookText === undefined ? {} : { outlookText })
    }
  });
  return { onselect };
}

describe('the Outlook row', () => {
  it('shows the outlook, marks its days, sits above the kinds and selects', async () => {
    const { onselect } = await setup(view({ kind: 'named', outlook: 'controller-high' }));
    const row = page.getByTestId('tl-outlook');
    await expect.element(row.getByText('Outlook', { exact: true })).toBeVisible();
    await expect.element(row.getByRole('button')).toMatchTextContent('Controller, high growth');
    expect(row.getByTestId('tl-fixed-mark').elements()).toHaveLength(2);
    const txt = row.element().querySelector('.txt') as HTMLElement;
    expect(getComputedStyle(txt).backgroundColor).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(
      row.element().compareDocumentPosition(page.getByTestId('tl-kind-zoning').element()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const box = row.getByRole('button').element().getBoundingClientRect();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
    await row.getByRole('button').click();
    expect(onselect).toHaveBeenLastCalledWith(outlookRef());
    // the market row has no mark and its bar is 20 px tall, as today
    const market = page.getByTestId('tl-world').getByRole('button');
    expect(market.element().querySelectorAll('[data-testid=tl-fixed-mark]')).toHaveLength(0);
    expect(market.element().getBoundingClientRect().height).toBe(20);
  });

  it('draws one mark for two changes on one day', async () => {
    const d = monthFirstDay(asOf, 30);
    const v = view({
      kind: 'custom',
      changes: [
        { what: 'materials', from: d, to: 0.9 },
        { what: 'labour', from: d, to: 1.1 }
      ]
    });
    expect(outlookMarks(v)).toHaveLength(1);
    await setup(v);
    expect(page.getByTestId('tl-outlook').getByTestId('tl-fixed-mark').elements()).toHaveLength(1);
  });

  it('keeps a 24 px control when the outlook has no changes', async () => {
    await setup(
      outlookViewOf(
        outlookCalibration({ ...mini, asOf }, { outlooks: null }),
        asOf,
        undefined,
        false
      )
    );
    const row = page.getByTestId('tl-outlook');
    expect(row.getByTestId('tl-fixed-mark').elements()).toHaveLength(0);
    const box = row.getByRole('button').element().getBoundingClientRect();
    expect(box.height).toBeGreaterThanOrEqual(24);
  });

  it('shows and selects at 375 px', async () => {
    const { onselect } = await setup(view({ kind: 'named', outlook: 'tariffs-end' }), 375);
    const btn = page.getByTestId('tl-outlook').getByRole('button');
    await expect.element(btn).toBeVisible();
    await btn.click();
    expect(onselect).toHaveBeenLastCalledWith(outlookRef());
  });

  describe('and the round setting', () => {
    const withRounds = { ...cal, rounds: miniRoundsModel() };
    const named = view({ kind: 'named', outlook: 'controller-high' });

    it("the Outlook's row names a setting that is not the default", async () => {
      await setup(named, 1280, outlookRowText(named, withRounds, 'crunch-2021'));
      await expect
        .element(page.getByTestId('tl-outlook').getByRole('button'))
        .toMatchTextContent('Controller, high growth · Crunch of 2021');
    });

    it("the Outlook's row names no setting for the default", async () => {
      await setup(named, 1280, outlookRowText(named, withRounds, 'today-holds'));
      await expect
        .element(page.getByTestId('tl-outlook').getByRole('button'))
        .toMatchTextContent(/^Controller, high growth$/);
    });
  });
});
