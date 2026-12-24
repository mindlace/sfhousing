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
import type { RoundsModel } from '$lib/timelapse/types';
import { dayFromUtc } from './time';
import { expectNoMoneyJargon } from '$lib/timeline/test/jargon';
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
      .toMatchTextContent('Funded homes finished: 3.');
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

describe('MoneyResults, rounds, waiting and the note', () => {
  const at = (k: number, v: number) => (k >= 4 ? v : 0);
  const roundMoney = {
    ...money,
    pools: [
      {
        ...money.pools[0],
        id: 'federal',
        label: 'Federal credits',
        kind: 'federal',
        round: true,
        applications: Array.from({ length: MONTHS }, (_, k) => (k === 2 ? 3 : k === 6 ? 2 : 0)),
        awards: Array.from({ length: MONTHS }, (_, k) => (k === 3 ? 2 : k === 7 ? 1 : 0))
      },
      ...money.pools
    ],
    waiting: Array.from({ length: MONTHS }, (_, k) => at(k, 1240)),
    pipeline: Array.from({ length: MONTHS }, (_, k) => at(k, 5310))
  } as MoneyView;
  const rounds = {
    programmes: [{ pool: 'federal', label: 'Federal tax credits' }]
  } as unknown as RoundsModel;
  const roundProps = (i: number) => ({
    ...props(dayFromUtc(2030, 3, 1), i),
    score: { money: roundMoney } as unknown as TimelineScore,
    rounds
  });

  it('the round rows at two playhead months, with the rounds model as a prop', async () => {
    const r = await render(MoneyResults, { props: roundProps(3) });
    await page.getByRole('button', { name: /Money details/ }).click();
    await expect
      .element(page.getByTestId('fzp-money-round'))
      .toMatchTextContent('Federal tax credits: 3 applied · 2 awarded');
    await r.rerender(roundProps(7));
    await expect
      .element(page.getByTestId('fzp-money-round'))
      .toMatchTextContent('Federal tax credits: 5 applied · 3 awarded');
  });

  it('no round rows without the rounds model', async () => {
    render(MoneyResults, { props: { ...roundProps(7), rounds: undefined } });
    expect(page.getByTestId('fzp-money-round').elements()).toHaveLength(0);
  });

  it('the waiting row, then the City pipeline row', async () => {
    render(MoneyResults, { props: roundProps(5) });
    await page.getByRole('button', { name: /Money details/ }).click();
    const w = page.getByTestId('fzp-money-waiting');
    const p = page.getByTestId('fzp-money-pipeline');
    await expect.element(w).toMatchTextContent('Waiting for an award: 1,240 homes');
    await expect.element(p).toMatchTextContent('City pipeline: 5,310 homes');
    expect(
      w.element().compareDocumentPosition(p.element()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('the note under the per-home rows reads "High early in the forecast; falls as projects finish."', async () => {
    render(MoneyResults, { props: roundProps(5) });
    const note = page.getByTestId('fzp-money-note');
    await expect.element(note).toBeVisible();
    await expect
      .element(note)
      .toMatchTextContent('High early in the forecast; falls as projects finish.');
    const all = page.getByTestId('fzp-money-all').element();
    expect(
      all.compareDocumentPosition(note.element()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('regression check: no Lapsed, closed or displaced line', async () => {
    render(MoneyResults, { props: roundProps(5) });
    await page.getByRole('button', { name: /Money details/ }).click();
    for (const id of ['fzp-money-lapsed', 'fzp-money-closed', 'fzp-money-displaced']) {
      expect(page.getByTestId(id).elements(), id).toHaveLength(0);
    }
  });

  it('no money jargon; passes axe in light and dark', async () => {
    try {
      for (const v of ['light', 'dark'] as const) {
        await scheme(v);
        // The page's own surface is not here: give the body the one the scheme has.
        document.body.style.backgroundColor = v === 'dark' ? '#1c1d1f' : '';
        document.body.style.color = v === 'dark' ? '#e8e4dc' : '';
        const r = await render(MoneyResults, { props: roundProps(7) });
        await page.getByRole('button', { name: /Money details/ }).click();
        const el = page.getByTestId('fzp-money').element();
        expectNoMoneyJargon(el);
        const a = await axe.run(el, {
          runOnly: {
            type: 'tag',
            values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
          }
        });
        expect(a.violations).toEqual([]);
        await r.unmount();
      }
    } finally {
      document.body.style.backgroundColor = '';
      document.body.style.color = '';
    }
  });
});
