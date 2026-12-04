/// <reference types="@vitest/browser-playwright" />
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import type { Calibration } from '$lib/timelapse/types';
import { createMoneyTrack } from '$lib/sim/world/policy/money';
import { monthFirstDay } from '$lib/sim/world/months';
import type { Policy, SimPolicy4 } from './policy4';
import { outlookRef } from './rows';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import { roundsCalibration, withoutRounds } from './test/rounds';
import InspectorHost from './test/InspectorHost.svelte';

// The money track as it is, counted (when the page builds a round schedule's frames).
vi.mock('$lib/sim/world/policy/money', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/sim/world/policy/money')>();
  return { ...real, createMoneyTrack: vi.fn(real.createMoneyTrack) };
});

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
    await open(withoutRounds(fixtureCalibration()));
    await expect.element(page.getByRole('combobox', { name: 'Outlook' })).toBeVisible();
    expect(group().elements()).toHaveLength(0);
  });
});

describe("the Funding tab's rounds in the Inspector", () => {
  it('moving the playhead does not rebuild the frames', async () => {
    await page.viewport(1280, 900);
    const cal = roundsCalibration();
    const scale: Policy = {
      id: 'b1',
      label: 'City funding scale',
      preset: null,
      on: true,
      where: { tag: 'baseline' },
      spans: [{ from: monthFirstDay(cal.asOf, 1), to: null, what: { tag: 'scales', entries: [] } }]
    };
    const withScale: SimPolicy4 = { ...doc, kinds: { ...doc.kinds, money: [scale] } };
    const built = vi.mocked(createMoneyTrack);
    const before = built.mock.calls.length;
    const { rerender } = await render(InspectorHost, {
      props: {
        doc: withScale,
        calibration: cal,
        playheadDay: cal.asOf,
        initial: { kind: 'money', id: 'b1', span: 0 }
      }
    });
    // state-ahsc's first round to come is 1 June 2027.
    await expect.element(page.getByText('Next round: June 2027').first()).toBeVisible();
    expect(built.mock.calls.length).toBe(before + 1);
    // Six moves, February to July 2027: past 1 June the next round is a year on; one track.
    for (let m = 5; m <= 10; m++) await rerender({ playheadDay: monthFirstDay(cal.asOf, m) + 3 });
    await expect.element(page.getByText('Next round: June 2028').first()).toBeVisible();
    expect(built.mock.calls.length).toBe(before + 1);
  });
});
