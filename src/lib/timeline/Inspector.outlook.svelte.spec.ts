/// <reference types="@vitest/browser-playwright" />
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import { OPEN_LIMITS } from '$lib/game/limits';
import type { PolicyStore } from '$lib/sim-page/policy-store.svelte';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import type { SimPolicy4 } from './policy4';
import { outlookRef } from './rows';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import { limitsWith } from './test/limits';
import InspectorHost from './test/InspectorHost.svelte';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const doc: SimPolicy4 = { schema: 4, kinds: { zoning: [], permitting: [], money: [] } };

async function open(props: { readonly?: boolean; limits?: ReturnType<typeof limitsWith> }) {
  await page.viewport(1280, 900);
  await render(InspectorHost, {
    props: {
      doc,
      calibration: cal,
      playheadDay: cal.asOf,
      initial: outlookRef(),
      onready: ({ store }: { store: PolicyStore<SimPolicy4> }) =>
        store.reset(doc, { kind: 'named', outlook: 'tariffs-end' }),
      ...props
    }
  });
}

describe('the Outlook in the Inspector', () => {
  it('names the row and shows the outlook in play under the rounds limits', async () => {
    await open({ limits: limitsWith({ whole: false }) });
    await expect.element(page.getByRole('heading', { name: 'Outlook' })).toBeVisible();
    await expect.element(page.getByText('The world · whole window')).toBeVisible();
    // not in play: the default outlook, controller-low
    await expect.element(page.getByText('Home values 7% higher from Nov 2028')).toBeVisible();
  });

  it('shows the document outlook read-only when it is in play', async () => {
    await open({ readonly: true, limits: OPEN_LIMITS });
    await expect.element(page.getByText('Materials 6% lower from Jan 2028')).toBeVisible();
    expect(page.getByRole('combobox').elements()).toHaveLength(0);
  });
});
