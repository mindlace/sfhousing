/// <reference types="@vitest/browser-playwright" />
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page } from 'vitest/browser';
import axe from 'axe-core';
import '../../routes/layout.css';
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance';
import type { TimelineScore } from '$lib/sim/protocol';
import type { MoneyView } from '$lib/sim/world/score/types';
import type { Day } from '$lib/timelapse/time';
import { dayFromUtc } from './time';
import MoneyResults from './MoneyResults.svelte';

const CITY = 'City: general-obligation bonds and other debt';
const MONTHS = 60;
const zeros = () => Array.from({ length: MONTHS }, () => 0);
const nulls = () => Array.from({ length: MONTHS }, () => null);

const money: MoneyView = {
  pools: [
    {
      id: 'go',
      label: CITY,
      kind: 'goBond',
      received: zeros(),
      committed: zeros(),
      out: zeros(),
      spent: zeros(),
      repaid: zeros(),
      lost: zeros(),
      lostCredit: zeros(),
      round: false,
      applications: zeros(),
      awards: zeros()
    }
  ],
  fundedHomes: zeros(),
  publicSpent: zeros(),
  waiting: zeros(),
  pipeline: zeros(),
  owed: [],
  limits: [],
  perFundedHome: { all: null, city: null },
  perFundedHomeByMonth: { all: nulls(), city: nulls() }
};

const score = { money } as unknown as TimelineScore;

function props(at: Day, i = 0) {
  return {
    score,
    i,
    at,
    terms: resolveTerms(MARKET_TERMS),
    pending: false,
    part: 'money' as const
  };
}

async function scheme(value: 'light' | 'dark') {
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value }]
  });
}

afterEach(async () => {
  await scheme('light');
});

describe('MoneyResults, per funded home', () => {
  const funded = {
    ...money,
    fundedHomes: Array.from({ length: MONTHS }, (_, k) => (k >= 5 ? 3 : 0))
  } as MoneyView;
  const fundedProps = (i: number) => ({
    ...props(dayFromUtc(2030, 3, 1), i),
    score: { money: funded } as unknown as TimelineScore
  });

  it('reads the funded line, with no lapsed, ran-out or displaced block', async () => {
    render(MoneyResults, { props: fundedProps(5) });
    await page.getByRole('button', { name: /Money details/ }).click();
    await expect
      .element(page.getByTestId('fzp-money-funded'))
      .toHaveTextContent('Funded homes finished: 3.');
    for (const id of ['fzp-money-lapsed', 'fzp-money-closed', 'fzp-money-displaced']) {
      expect(page.getByTestId(id).elements(), id).toHaveLength(0);
    }
  });

  it('axe: clean with Money details open, in light', async () => {
    // Other files' tests share the emulated colour scheme: light, as the page's own background is
    // not here.
    await scheme('light');
    render(MoneyResults, { props: fundedProps(5) });
    await page.getByRole('button', { name: /Money details/ }).click();
    await expect.element(page.getByTestId('fzp-money-funded')).toBeVisible();
    const r = await axe.run(page.getByTestId('fzp-money').element(), {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
      }
    });
    expect(r.violations).toEqual([]);
  });
});
