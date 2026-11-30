/// <reference types="@vitest/browser-playwright" />
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import type { Calibration } from '$lib/timelapse/types';
import type { SimPolicy4 } from './policy4';
import { outlookRef } from './rows';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import { roundsCalibration } from './test/rounds';
import InspectorHost from './test/InspectorHost.svelte';

const doc: SimPolicy4 = { schema: 4, kinds: { zoning: [], permitting: [], money: [] } };
const group = () => page.getByRole('combobox', { name: 'State and federal rounds' });

async function open(base: Calibration) {
  await page.viewport(1280, 900);
  const cal = outlookCalibration({ ...base, asOf: ASOF_2026 });
  await render(InspectorHost, {
    props: { doc, calibration: cal, playheadDay: cal.asOf, initial: outlookRef() }
  });
}

describe('the round setting in the Inspector', () => {
  it("renders the dataset's choices in the Outlook branch, under the outlook's one", async () => {
    await open(roundsCalibration());
    await expect.element(group()).toBeVisible();
    const outlook = page.getByRole('combobox', { name: 'Outlook' }).element();
    expect(
      outlook.compareDocumentPosition(group().element()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('hidden with no rounds model', async () => {
    await open(fixtureCalibration());
    await expect.element(page.getByRole('combobox', { name: 'Outlook' })).toBeVisible();
    expect(group().elements()).toHaveLength(0);
  });
});
