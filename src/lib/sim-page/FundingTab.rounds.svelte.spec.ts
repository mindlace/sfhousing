/// <reference types="@vitest/browser-playwright" />
// The Funding tab's State and federal rows (money-page spec, "The Funding tab", "Presets"): each
// programme's next round and odds, or "No round"; the riders and added sources listed under it;
// no amount on a round group; the City group as before; the coverage disclosure's sentence; and
// "source", never "pool", in the tab, its editors and the Add money menu.
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page, userEvent } from 'vitest/browser';
import '../../routes/layout.css';
import { dayOf } from '$lib/sim/world/dates';
import { COVERAGE_OFF_SHORT_SENTENCE4, COVERAGE_RUN_SENTENCE4 } from '$lib/timeline/money-copy';
import { expectNoMoneyJargon } from '$lib/timeline/test/jargon';
import { roundsCalibration } from '$lib/timeline/test/rounds';
import type { Calibration, Pool } from '$lib/timelapse/types';
import { groupPaysText, perYearText } from './funding-copy';
import type { FundingDrafts } from './funding-drafts.svelte';
import { baselineGroups } from './funding-view';
import type { SimPolicy } from './policy';
import type { PolicyStore } from './policy-store.svelte';
import type { RoundAt, RoundSchedule } from './round-view';
import { BOND_POLICY, policyWith } from './test/funding';
import FundingTabHost from './test/FundingTabHost.svelte';

const cal = roundsCalibration();
const MARCH_2027 = dayOf(2027, 3, 15);
const JUNE_2027 = dayOf(2027, 6, 1);

/** An added State source, a further source of the second State programme in this schedule. */
const STATE_SOURCE: Pool = {
  id: 'u-pool-2',
  kind: 'state',
  label: 'Second state bond',
  inflows: [{ kind: 'yearly', from: cal.asOf + 1, to: null, dollarsPerYear: 1_000_000 }],
  debt: null,
  leverage: 1
};

/** A hand-made schedule: federal at `federalOdds` in March 2027, AHSC at 1, Prop 1 no round. */
function scheduleOf(federalOdds = 0.74): RoundSchedule {
  const held = new Map<string, RoundAt[]>([
    ['federal-tax-credits', [{ day: MARCH_2027, odds: federalOdds }]],
    ['state-ahsc', [{ day: JUNE_2027, odds: 1 }]]
  ]);
  return {
    held,
    ridden: new Map([['state-tax-credits', [{ day: MARCH_2027, odds: 0.25 }]]]),
    programmeOf: new Map([['u-pool-2', 'state-prop-1-2026']]),
    labels: new Map([['u-pool-2', 'Second state bond']])
  };
}

function setup(
  opts: {
    policy?: SimPolicy;
    schedule?: RoundSchedule | null;
    calibration?: Calibration;
  } = {}
) {
  let store!: PolicyStore<SimPolicy>;
  let drafts!: FundingDrafts;
  render(FundingTabHost, {
    props: {
      policy: opts.policy ?? policyWith({}),
      calibration: opts.calibration ?? cal,
      schedule: opts.schedule === undefined ? scheduleOf() : opts.schedule,
      onready: (s: PolicyStore<SimPolicy>, d: FundingDrafts) => {
        store = s;
        drafts = d;
      }
    }
  });
  return { store, drafts };
}

const groupRow = (group: string) => document.querySelector(`[data-funding-row="group:${group}"]`)!;
const groupButton = (name: RegExp) => page.getByRole('button', { name });
/** The text of each programme row of a group, its parts joined by " | ". */
const roundTexts = (group: string) =>
  [...groupRow(group).querySelectorAll('[data-round-rows] > li')].map((li) =>
    [...li.querySelectorAll(':scope > span, :scope > span > span, :scope > ul > li')]
      .filter((e) => e.children.length === 0)
      .map((e) => e.textContent?.trim())
      .join(' | ')
  );

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

async function scheme(value: 'light' | 'dark') {
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value }]
  });
}

describe('the Funding tab with rounds', () => {
  afterEach(async () => {
    await scheme('light');
    document.body.style.background = '';
    document.body.style.color = '';
    await page.viewport(1280, 900);
  });

  it('a programme at odds 0.74 reads "Next round: March 2027" and "Wins 74%"', async () => {
    setup();
    await expect.element(groupButton(/^Federal/)).toBeVisible();
    expect(roundTexts('federal')).toEqual([
      'Federal tax credits | Next round: March 2027 | Wins 74% | State tax credits'
    ]);
  });

  it('at odds 1 reads "Wins 100%"', async () => {
    setup({ schedule: scheduleOf(1) });
    await expect.element(groupButton(/^Federal/)).toBeVisible();
    expect(roundTexts('federal')[0]).toContain('Wins 100%');
    expect(roundTexts('state')[0]).toBe('State AHSC | Next round: June 2027 | Wins 100%');
  });

  it('with no round to come reads "No round" in place of both', async () => {
    setup();
    await expect.element(groupButton(/^State/)).toBeVisible();
    // Prop 1 holds no round in this schedule; the rider and the added source sit under it.
    expect(roundTexts('state')[1]).toBe(
      'State Prop 1 | No round | State MHP general fund | Second state bond'
    );
  });

  it('the City group is unchanged', async () => {
    setup();
    const g = baselineGroups(policyWith({}).funding, cal.baselineFunding!, cal.asOf)[0];
    expect(g.group).toBe('city');
    const city = groupButton(/^City/);
    await expect.element(city).toMatchTextContent(`${g.name} · ${perYearText(g.perYear)}`);
    await expect.element(city).toMatchTextContent(groupPaysText(g.perHome));
    expect(groupRow('city').querySelector('[data-round-rows]')).toBeNull();
  });

  it('a round group shows no balance, level or "ran out"', async () => {
    setup();
    await expect.element(groupButton(/^State/)).toBeVisible();
    for (const group of ['state', 'federal']) {
      const text = groupRow(group).textContent ?? '';
      expect(text).not.toMatch(/a year|ran out|% left|No ceiling/);
    }
  });

  it('with no rounds model the groups read as today', async () => {
    const { rounds: _rounds, ...plain } = cal;
    void _rounds;
    setup({ calibration: plain });
    const g = baselineGroups(policyWith({}).funding, cal.baselineFunding!, cal.asOf);
    const federal = g.find((x) => x.group === 'federal')!;
    await expect
      .element(groupButton(/^Federal/))
      .toMatchTextContent(`${federal.name} · ${perYearText(federal.perYear)}`);
    expect(document.querySelector('[data-round-rows]')).toBeNull();
  });

  it('with no schedule the groups read as today', async () => {
    setup({ schedule: null });
    await expect.element(groupButton(/^State/)).toMatchTextContent(/a year/);
    expect(document.querySelector('[data-round-rows]')).toBeNull();
  });

  const coverageTitle =
    "the coverage disclosure reads COVERAGE_OFF_SHORT_SENTENCE4's three sentences exactly, and " +
    'COVERAGE_RUN_SENTENCE4 as before';
  it(coverageTitle, async () => {
    setup();
    await page.getByRole('button', { name: /^Coverage over time/ }).click();
    const sentence =
      'Switching a source off takes it out of every offer. City money that runs short makes ' +
      'projects wait for more. State and federal money is won in rounds; a project that loses ' +
      'applies to the next.';
    expect(COVERAGE_OFF_SHORT_SENTENCE4).toBe(sentence);
    await expect.element(page.getByText(sentence, { exact: true })).toBeVisible();
    await expect.element(page.getByText(COVERAGE_RUN_SENTENCE4, { exact: true })).toBeVisible();
    expect(sentence).not.toMatch(/closes|lower odds/);
  });

  const keptTitle =
    'a round group\'s row has no "$X a year" or "No ceiling"; its "Pays $Y per home", ' +
    'button and editor stay';
  it(keptTitle, async () => {
    setup();
    const g = baselineGroups(policyWith({}).funding, cal.baselineFunding!, cal.asOf);
    const state = g.find((x) => x.group === 'state')!;
    const button = groupButton(/^State/);
    await expect.element(button).toMatchTextContent(groupPaysText(state.perHome));
    expect(button.element().textContent).not.toMatch(/a year|No ceiling/);
    await expect.element(button).toHaveAttribute('aria-pressed', 'false');
    await button.click();
    await expect.element(button).toHaveAttribute('aria-pressed', 'true');
    expect(groupRow('state').querySelector('[data-funding-editor]')).not.toBeNull();
    // The sibling status speaks the first programme's round in place of the amount.
    const status = groupRow('state').querySelector('[role="status"]')!.textContent;
    expect(status).toBe(
      `State: State AHSC, Next round: June 2027, Wins 100%; ${groupPaysText(state.perHome)}`
    );
  });

  it('a dated change reads "Changes from …" as a City source\'s', async () => {
    const from = dayOf(2029, 7, 1);
    setup({ policy: policyWith({ baselineScale: [{ pool: 'state-ahsc', from, scale: 0 }] }) });
    await expect.element(groupButton(/^State/)).toMatchTextContent('Changes from July 2029');
  });

  it('no horizontal scroll at 375 px; passes axe in light and dark', async () => {
    await page.viewport(375, 800);
    setup({ policy: policyWith({ pools: [STATE_SOURCE] }) });
    await expect.element(groupButton(/^Federal/)).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
    for (const s of ['light', 'dark'] as const) {
      await scheme(s);
      // The page is light: the tab sits on the surface of the scheme, as in the Inspector.
      const root = getComputedStyle(document.documentElement);
      const dark = s === 'dark';
      document.body.style.background = root.getPropertyValue(
        dark ? '--color-surface-dark' : '--color-surface'
      );
      document.body.style.color = root.getPropertyValue(dark ? '--color-ink-dark' : '--color-ink');
      const res = await axe.run(document.body, { runOnly: TAGS });
      expect(
        res.violations.map((v) => `${s} ${v.id}: ${v.nodes.map((n) => n.html).join(' / ')}`)
      ).toEqual([]);
    }
  });

  const jargonTitle =
    'the tab and each of its editors, opened in turn, hold no "pool", "queue", "lapse" or ' +
    '"displaced" in text or accessible name';
  it(jargonTitle, async () => {
    const policy = policyWith({
      pools: [...BOND_POLICY.funding.pools, STATE_SOURCE],
      programmes: BOND_POLICY.funding.programmes
    });
    setup({ policy });
    await expect.element(groupButton(/^City · \$/)).toBeVisible();
    expectNoMoneyJargon(document.body);
    await page.getByRole('button', { name: /^Coverage over time/ }).click();
    expectNoMoneyJargon(document.body);
    for (const name of [/^City · \$/, /^State/, /^Federal/]) {
      await groupButton(name).click();
      await expect.element(groupButton(name)).toHaveAttribute('aria-pressed', 'true');
      expectNoMoneyJargon(document.body);
    }
    // An added source's row expanded, then its programme's editor open.
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    const prog = document.querySelector<HTMLElement>('[data-prog-row="u-prog-1"] button')!;
    prog.click();
    await expect.element(page.getByRole('button', { name: /^Grant/, pressed: true })).toBeVisible();
    expectNoMoneyJargon(document.body);
    await page.getByRole('button', { name: /^Second state bond ·/ }).click();
    expectNoMoneyJargon(document.body);
    await page.getByRole('button', { name: 'Add money', exact: true }).click();
    expectNoMoneyJargon(document.body);
  });

  const menuTitle =
    'the menu\'s own entry reads "Your own source"; adding it announces "Added: your own source"';
  it(menuTitle, async () => {
    const { store } = setup();
    await page.getByRole('button', { name: 'Add money', exact: true }).click();
    await page.getByRole('button', { name: 'Your own source', exact: true }).click();
    const amount = page.getByRole('spinbutton', { name: /^Amount, \$ million/ });
    await amount.fill('5');
    await userEvent.keyboard('{Enter}');
    expect(store.undoLabel).toBe('Added: your own source');
    const said = [...document.querySelectorAll('[data-testid="announced"] li')].map(
      (li) => li.textContent
    );
    expect(said.some((m) => m?.startsWith('Added: your own source.'))).toBe(true);
  });
});
