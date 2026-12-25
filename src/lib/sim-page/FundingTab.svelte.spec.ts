/// <reference types="@vitest/browser-playwright" />
// The Funding tab (funding-ui spec 4.4, 4.5, 4.9, 4.10, 4.16): the coverage line and its
// disclosure, today's funding rows and the group editor with dated changes, "Money you add"
// when empty, and the selection clearing on an undo that removes the selected row.
import { tick, type ComponentProps } from 'svelte';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page, userEvent } from 'vitest/browser';
import '../../routes/layout.css';
import { LEGACY_UNCAPPED_DOLLARS } from '$lib/timelapse/model';
import type { Calibration } from '$lib/timelapse/types';
import { formatDollarsExact } from '$lib/fzp/format';
import { coverageShortLine } from '$lib/timeline/money-copy';
import { dayOf } from '$lib/sim/world/dates';
import type { FinanceLevers } from '$lib/sim/levers/types';
import {
  dateRangeError,
  AMOUNT_ERROR,
  CUSTOM_LINE,
  DRAFT_LINE,
  DRAFT_OPEN_DESC,
  GUARANTEE_DISABLED_DESC,
  GUARANTEE_NEEDS_TERM,
  INCOME_MIX_DESC,
  PAST_LINE,
  POOL_LIMIT_DESC,
  PROGRAMME_LIMIT_DESC,
  RATE_CUT_DESC,
  RATE_CUT_ERROR,
  SCALE_AMOUNT_DESC,
  STATE_AMOUNT_HINT,
  TERM_IN_USE_DESC,
  YOUR_MIX_LINE,
  YOUR_VALUE_LINE,
  addProgrammeName,
  clearTermName,
  coverageSummaryText,
  limitAlert,
  removeChangeName,
  scaleLimitDesc,
  sourcedLine
} from './funding-copy';
import type { FundingDrafts } from './funding-drafts.svelte';
import { addPresetEdit, isRefused, newProgramme } from './funding-edit';
import { fundingPresets, nextFiscal, offeredPresets, type FundingPreset } from './funding-presets';
import { NO_LOAN_RATE } from './funding-sources';
import {
  baselineGroups,
  coverageSteps,
  programmePreview,
  programmeSentence,
  windowEnd,
  windowLastMonth
} from './funding-view';
import type { SimPolicy } from './policy';
import type { PolicyStore } from './policy-store.svelte';
import { BOND_POLICY, FUND_ASOF, fundingCalibration, policyWith } from './test/funding';
import FundingTabHost from './test/FundingTabHost.svelte';
import { renewalOf } from '$lib/timeline/test/renewals';

/** The renewals renewalPresets gives while set; the real ones while null. */
const renewals = vi.hoisted(() => ({ list: null as FundingPreset[] | null }));
vi.mock('./funding-renewals', async (orig) => {
  const real = await orig<typeof import('./funding-renewals')>();
  return {
    ...real,
    renewalPresets: vi.fn((c: Calibration) => renewals.list ?? real.renewalPresets(c))
  };
});
afterEach(() => {
  renewals.list = null;
});

const JULY = nextFiscal(FUND_ASOF);
const YEAR = new Date(JULY * 86_400_000).getUTCFullYear();

function setup(
  policy: SimPolicy = policyWith({}),
  extra: {
    only?: ComponentProps<typeof FundingTabHost>['only'];
    priceDay?: number;
    termsReadOnly?: boolean;
    calibration?: Calibration;
  } = {}
) {
  const { calibration = fundingCalibration(), ...rest } = extra;
  let store!: PolicyStore<SimPolicy>;
  let drafts!: FundingDrafts;
  render(FundingTabHost, {
    props: {
      policy,
      calibration,
      ...rest,
      onready: (s: PolicyStore<SimPolicy>, d: FundingDrafts) => {
        store = s;
        drafts = d;
      }
    }
  });
  return { store, drafts, calibration };
}

const row = (name: RegExp) => page.getByRole('button', { name });
const announced = () =>
  [...document.querySelectorAll('[data-testid="announced"] li')].map((li) => li.textContent);

describe('FundingTab', () => {
  it('rows and amounts from the fragment', async () => {
    const { calibration } = setup();
    const groups = baselineGroups(policyWith({}).funding, calibration.baselineFunding!, FUND_ASOF);
    await expect.element(row(/^City · \$200 million a year/)).toBeVisible();
    await expect.element(row(/^State · \$100 million a year/)).toBeVisible();
    await expect.element(row(/^Federal tax credits · \$50 million a year/)).toBeVisible();
    for (const g of groups) {
      const r = row(new RegExp(`^${g.name} ·`));
      await expect.element(r).toHaveAttribute('aria-pressed', 'false');
      await expect
        .element(r)
        .toMatchTextContent(`pays ${formatDollarsExact(g.perHome)} of each home`);
    }
  });

  it('Nothing added yet.', async () => {
    setup();
    await expect.element(page.getByRole('heading', { name: 'Money you add' })).toBeVisible();
    await expect.element(page.getByText('Nothing added yet.')).toBeVisible();
    await expect.element(page.getByRole('button', { name: 'Add money' })).toBeVisible();
  });

  it('selecting a row expands its editor; again collapses', async () => {
    setup();
    const city = row(/^City ·/);
    await city.click();
    await expect.element(city).toHaveAttribute('aria-pressed', 'true');
    await expect.element(page.getByRole('heading', { name: 'Dated changes' })).toBeVisible();
    await expect.element(page.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
    await city.click();
    await expect.element(city).toHaveAttribute('aria-pressed', 'false');
    expect(document.querySelector('[data-funding-editor]')).toBeNull();
  });

  it('City-group dated change shows as one line', async () => {
    setup(
      policyWith({
        baselineScale: [
          { pool: 'city-gf', from: JULY, scale: 0 },
          { pool: 'city-tax', from: JULY, scale: 0 }
        ]
      })
    );
    await expect.element(row(/^City ·/)).toMatchTextContent(`Changes from July ${YEAR}`);
    await row(/^City ·/).click();
    const removes = page.getByRole('button', {
      name: removeChangeName(JULY, 'City money'),
      exact: true
    });
    expect(removes.elements()).toHaveLength(1);
    const lines = document.querySelectorAll('[data-scale-line]');
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toContain('City money');
    expect(lines[0].textContent).toContain(`From July ${YEAR}: switched off`);
  });

  describe('the State group with two streams', () => {
    const twoStreams = (): Calibration => {
      const cal = fundingCalibration();
      const b = cal.baselineFunding!;
      const first = b.pools.find((p) => p.id === 'state')!;
      first.label = 'State housing capital';
      b.pools.splice(b.pools.indexOf(first) + 1, 0, {
        ...structuredClone(first),
        id: 'state-two',
        label: 'State bond money'
      });
      return cal;
    };

    it('lists both streams under Sources, each with its own control and no group-wide one', async () => {
      setup(policyWith({}), { calibration: twoStreams() });
      await row(/^State ·/).click();
      await expect
        .element(page.getByRole('heading', { name: 'Sources', exact: true }))
        .toBeVisible();
      const items = document.querySelectorAll('[data-funding-editor] section:first-child li');
      expect(items).toHaveLength(2);
      expect(items[0].textContent).toContain('State housing capital: $100 million a year');
      expect(items[1].textContent).toContain('State bond money: $100 million a year');
      expect(page.getByRole('button', { name: /^Change from a date/ }).elements()).toHaveLength(2);
      expect(
        page.getByRole('button', { name: 'Change from a date', exact: true }).elements()
      ).toHaveLength(0);
    });

    it('one click writes one entry for that stream and shows one line naming it', async () => {
      const { store } = setup(policyWith({}), { calibration: twoStreams() });
      await row(/^State ·/).click();
      await page
        .getByRole('button', { name: /^Change from a date\s*, State housing capital/ })
        .click();
      await page.getByRole('button', { name: 'Apply change' }).click();
      await tick();
      expect(store.policy.funding.baselineScale).toEqual([{ pool: 'state', from: JULY, scale: 0 }]);
      const lines = document.querySelectorAll('[data-scale-line]');
      expect(lines).toHaveLength(1);
      expect(lines[0].textContent).toContain('State housing capital');
      expect(lines[0].textContent).toContain('switched off');
    });

    it('an entry naming state shows as one State money line with Remove', async () => {
      setup(policyWith({ baselineScale: [{ pool: 'state', from: JULY, scale: 0 }] }), {
        calibration: (() => {
          const cal = twoStreams();
          const b = cal.baselineFunding!;
          b.pools.find((p) => p.id === 'state')!.id = 'state-one';
          b.programmes.find((g) => g.pool === 'state')!.pool = 'state-one';
          return cal;
        })()
      });
      await row(/^State ·/).click();
      const lines = document.querySelectorAll('[data-scale-line]');
      expect(lines).toHaveLength(1);
      expect(lines[0].textContent).toContain('State money');
      expect(
        page
          .getByRole('button', { name: removeChangeName(JULY, 'State money'), exact: true })
          .elements()
      ).toHaveLength(1);
    });
  });

  it('the State group with one pool keeps its one group control and no Sources', async () => {
    setup();
    await row(/^State ·/).click();
    expect(page.getByRole('heading', { name: 'Sources', exact: true }).elements()).toHaveLength(0);
    expect(
      page.getByRole('button', { name: 'Change from a date', exact: true }).elements()
    ).toHaveLength(1);
  });

  it('+ Change from a date is aria-disabled near 24', async () => {
    const baselineScale: FinanceLevers['baselineScale'] = [];
    for (let i = 0; i < 11; i++)
      baselineScale.push({ pool: 'federal', from: dayOf(YEAR + i, 7, 1), scale: i % 2 });
    for (let i = 0; i < 12; i++)
      baselineScale.push({ pool: 'state', from: dayOf(YEAR + i, 7, 1), scale: 0.5 });
    expect(baselineScale).toHaveLength(23);
    setup(policyWith({ baselineScale }));
    await row(/^City ·/).click();
    const add = page.getByRole('button', { name: 'Change from a date', exact: true });
    await expect.element(add).toHaveAttribute('aria-disabled', 'true');
    await expect.element(add).toHaveAccessibleDescription(scaleLimitDesc(2));
    // Playwright will not click an aria-disabled control; a user's click still reaches it.
    (add.element() as HTMLElement).click();
    await tick();
    expect(page.getByRole('button', { name: 'Apply change' }).elements()).toHaveLength(0);
  });

  it('state switch-off: coverage text and announcement', async () => {
    const { store, calibration } = setup();
    await row(/^State ·/).click();
    await page.getByRole('button', { name: 'Change from a date', exact: true }).click();
    // The entry opens on its "From" month, July of the next year, at 0%.
    await expect.element(page.getByRole('combobox', { name: /^Month/ })).toHaveFocus();
    await expect.element(page.getByRole('combobox', { name: /^Month/ })).toHaveValue('7');
    await expect.element(page.getByRole('spinbutton', { name: /^Year/ })).toHaveValue(YEAR);
    await expect
      .element(page.getByRole('spinbutton', { name: /^Amount, % of today's/ }))
      .toHaveValue(0);
    await page.getByRole('button', { name: 'Apply change' }).click();

    expect(store.undoLabel).toBe(`Today's funding: state switched off from July ${YEAR}`);
    // The change is what the retired state-off preset, resolved by id, holds: a stored
    // "No state money" policy reads the same.
    const stateOff = presetById('state-off');
    expect(stateOff).toMatchObject({ available: true, retired: true });
    expect(store.policy.funding.baselineScale).toEqual(stateOff.baselineScale);
    const steps = coverageSteps(
      store.policy.funding,
      calibration.baselineFunding!,
      FUND_ASOF,
      windowEnd(FUND_ASOF)
    );
    const summary = coverageSummaryText(steps);
    // sec-files: it reads fully funded now that the City pays the state part.
    expect(summary).toBe(`Affordable homes: fully funded today; from July ${YEAR}, fully funded.`);
    const said = announced();
    expect(said).toHaveLength(1);
    expect(said[0]!.startsWith(`Today's funding: state switched off from July ${YEAR}.`)).toBe(
      true
    );
    expect(said[0]).toContain(summary);

    const disclosure = page.getByRole('button', { name: 'Coverage over time' });
    await disclosure.click();
    await expect.element(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect
      .element(
        page.getByText(
          new RegExp(`^From July ${YEAR}: fully funded; the City pays \\$418,417 of each home`)
        )
      )
      .toBeVisible();
    await expect.element(row(/^State ·/)).toMatchTextContent(`Changes from July ${YEAR}`);
  });

  it('the coverage disclosure carries no R22 or R24 caveat, and private projects in one sentence', async () => {
    // A City programme of 50 homes or more beside today's 20 (sizes mixed from today), and the
    // federal credits off from July 2028 (a later step): where the removed size sentence and the
    // step's size clause would have shown.
    const g = {
      ...BOND_POLICY.funding.programmes[0],
      id: 'u-prog-50',
      pool: 'city-tax',
      from: FUND_ASOF,
      minHomes: 50
    };
    setup(
      policyWith({
        programmes: [g],
        baselineScale: [{ pool: 'federal', from: dayOf(2028, 7, 1), scale: 0 }]
      })
    );
    const disclosure = page.getByRole('button', { name: 'Coverage over time' });
    await expect.element(disclosure).toHaveAttribute('aria-expanded', 'false');
    await disclosure.click();
    await expect.element(disclosure).toHaveAttribute('aria-expanded', 'true');
    const region = document.getElementById(disclosure.element().getAttribute('aria-controls')!);
    expect(region).not.toBeNull();
    // money-page sec-tests: nothing says the pipeline is funded outside the sources, that a
    // partly funded project keeps an offer, or that an added programme reaches private or
    // smaller projects.
    for (const re of [
      /outside the (pools|sources)/i,
      /taken as funded/i,
      /keeps the offer/i,
      /partly funded/i,
      /(add|added) for (them|smaller|private)/i,
      /reach(es)? (them|smaller|private)/i,
      /reach their size/i,
      /smaller projects/i,
      /homes or more/i
    ]) {
      expect(region!.textContent).not.toMatch(re);
    }
    expect(region!.lastElementChild!.textContent).toBe('Public money funds affordable homes only.');
  });

  it('no draggable element', async () => {
    setup();
    await row(/^City ·/).click();
    await page.getByRole('button', { name: 'Change from a date', exact: true }).click();
    await page.getByRole('button', { name: 'Coverage over time' }).click();
    expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(0);
  });

  it('undo of the selected preset clears the selection', async () => {
    const { store, calibration } = setup();
    const preset = fundingPresets(calibration).find((p) => p.available && p.pools.length > 0)!;
    const e = addPresetEdit(store.policy, preset);
    if (isRefused(e)) throw new Error(e.refused);
    store.apply(e.change, e.label);
    const pool = store.policy.funding.pools[0];
    const r = row(new RegExp(`^${pool.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ·`));
    await r.click();
    await expect.element(r).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('[data-funding-editor]')).not.toBeNull();
    store.undo();
    await expect.element(page.getByText('Nothing added yet.')).toBeVisible();
    expect(document.querySelector('[data-funding-editor]')).toBeNull();
    expect(document.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
    // Redo brings the pool back, but not its selection (the vanished row was forgotten).
    store.redo();
    await expect.element(r).toBeVisible();
    await expect.element(r).toHaveAttribute('aria-pressed', 'false');
    expect(document.querySelector('[data-funding-editor]')).toBeNull();
    expect(document.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
  });

  it('re-applying the same dated change is no store change and no announcement', async () => {
    const { store } = setup();
    await row(/^State ·/).click();
    for (let k = 0; k < 2; k++) {
      await page.getByRole('button', { name: 'Change from a date', exact: true }).click();
      await page.getByRole('button', { name: 'Apply change' }).click();
    }
    expect(announced()).toHaveLength(1);
    store.undo();
    expect(store.canUndo).toBe(false);
  });

  it('Coverage over time lists only the dates the bundle changes', async () => {
    setup();
    const disclosure = page.getByRole('button', { name: 'Coverage over time' });
    await disclosure.click();
    const region = document.getElementById(disclosure.element().getAttribute('aria-controls')!)!;
    // No change dates on the default policy: today's step is the coverage line, not a list item.
    expect(region.querySelectorAll('li')).toHaveLength(0);
    expect(region.textContent).not.toMatch(/^From /m);
  });

  it('the group editor words baseline programmes per 4.5 and names + What it pays for', async () => {
    setup();
    await row(/^City ·/).click();
    await expect
      .element(
        page.getByText(
          'Grants to affordable homes of 20 or more: 20% of the uncovered cost ' +
            '(52% very low, 31% low, 17% moderate)'
        )
      )
      .toBeVisible();
    const add = page.getByRole('button', { name: addProgrammeName('City'), exact: true });
    await expect.element(add).toBeVisible();
    expect(add.element().textContent).toContain('What it pays for');
  });
});

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

async function scheme(value: 'light' | 'dark') {
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value }]
  });
}

/** `fundingCalibration` with an older dataset's federal pool, as `parseCalibration` reads it. */
function olderCalibration(): Calibration {
  const cal = fundingCalibration();
  const funding = cal.baselineFunding!;
  cal.baselineFunding = {
    ...funding,
    pools: funding.pools.map((p) =>
      p.kind === 'federal'
        ? {
            ...p,
            inflows: [
              { kind: 'yearly', from: FUND_ASOF, to: null, dollarsPerYear: LEGACY_UNCAPPED_DOLLARS }
            ]
          }
        : p
    )
  };
  return cal;
}

describe('FundingTab: the federal group', () => {
  afterEach(async () => {
    await scheme('light');
  });

  const federal = () => row(/^Federal tax credits ·/);
  const openChange = async () => {
    await federal().click();
    await page.getByRole('button', { name: 'Change from a date', exact: true }).click();
  };
  const amount = () => page.getByRole('spinbutton', { name: /^Amount, % of today's/ });

  it("the federal group's change entry is the group editor", async () => {
    setup();
    await openChange();
    await expect.element(page.getByRole('combobox', { name: /^Month/ })).toHaveFocus();
    await expect.element(amount()).toHaveValue(0);
    await expect.element(amount()).toHaveAccessibleDescription(new RegExp(`^${SCALE_AMOUNT_DESC}`));
    expect(page.getByRole('radio', { name: 'Switched back on' }).elements()).toHaveLength(0);
    expect(page.getByRole('radio', { name: 'Switched off' }).elements()).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Switched back on');
  });

  it('applies a 150% change on the federal group', async () => {
    const { store } = setup();
    await openChange();
    await amount().fill('150');
    await page.getByRole('button', { name: 'Apply change' }).click();
    expect(store.policy.funding.baselineScale).toEqual([
      { pool: 'federal', from: JULY, scale: 1.5 }
    ]);
    expect(store.undoLabel).toBe(`Today's funding: federal 150% from July ${YEAR}`);
    await expect.element(federal()).toMatchTextContent(`Changes from July ${YEAR}`);
    const lines = [...document.querySelectorAll('[data-scale-line]')].map((l) => l.textContent);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`From July ${YEAR}: 150% of today's amount`);
  });

  it('reads Federal tax credits · No ceiling on an older-dataset baseline', async () => {
    setup(policyWith({}), { calibration: olderCalibration() });
    await expect.element(row(/^Federal tax credits · No ceiling/)).toBeVisible();
    await expect.element(row(/^State · \$100 million a year/)).toBeVisible();
  });

  it('switched off from today, the federal row reads switched off', async () => {
    setup(policyWith({ baselineScale: [{ pool: 'federal', from: FUND_ASOF, scale: 0 }] }));
    await expect.element(row(/^Federal tax credits · switched off/)).toBeVisible();
    await expect.element(row(/^State · \$100 million a year/)).toBeVisible();
  });

  it('the City row and its sources count one-time money arriving in the year', async () => {
    const cal = fundingCalibration();
    const funding = cal.baselineFunding!;
    cal.baselineFunding = {
      ...funding,
      pools: funding.pools.map((p) =>
        p.id === 'city-tax'
          ? {
              ...p,
              inflows: [
                { kind: 'once', day: FUND_ASOF, dollars: 30_000_000 },
                { kind: 'once', day: FUND_ASOF + 400, dollars: 9_000_000 }
              ]
            }
          : p.id === 'city-gf'
            ? {
                ...p,
                inflows: [
                  {
                    kind: 'yearly',
                    from: FUND_ASOF,
                    to: null,
                    dollarsPerYear: LEGACY_UNCAPPED_DOLLARS
                  }
                ]
              }
            : p
      )
    };
    setup(policyWith({}), { calibration: cal });
    const city = row(/^City · \$30 million a year/);
    await expect.element(city).toBeVisible();
    await city.click();
    await expect.element(page.getByText('city-tax: $30 million a year')).toBeVisible();
    await expect.element(page.getByText('city-gf: No ceiling')).toBeVisible();
  });

  it('the open federal entry passes axe in light and dark', async () => {
    setup();
    await openChange();
    await expect.element(amount()).toBeVisible();
    const editor = document.querySelector('[data-funding-editor]')!;
    expect(editor).not.toBeNull();
    for (const s of ['light', 'dark'] as const) {
      await scheme(s);
      const res = await axe.run(editor, { runOnly: TAGS });
      expect(res.violations.map((v) => v.id)).toEqual([]);
    }
  });
});

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const addMoney = () => page.getByRole('button', { name: 'Add money', exact: true });
const ownPool = () => page.getByRole('button', { name: 'Your own source', exact: true });
const kindSelect = () => page.getByRole('combobox', { name: /^Kind of money/ });
const amountInput = () => page.getByRole('spinbutton', { name: /^Amount, \$ million/ });
/** The pool editor's always-present alert for a field (the one referenced by its input). */
const errorOf = (el: Element) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id))
    .find((x) => x?.getAttribute('role') === 'alert');

function applyPreset(store: PolicyStore<SimPolicy>, preset: FundingPreset) {
  const e = addPresetEdit(store.policy, preset);
  if (isRefused(e)) throw new Error(e.refused);
  store.apply(e.change, e.label);
}

const presetById = (id: string) => fundingPresets(fundingCalibration()).find((p) => p.id === id)!;

/** A hand-made pool: once in July of next year, or yearly from it. */
const ownPoolOf = (id: string, kind: 'generalRevenue' | 'goBond' = 'generalRevenue') => ({
  id,
  kind,
  label: `Pool ${id}`,
  inflows: [{ kind: 'once' as const, day: JULY, dollars: 10_000_000 }],
  debt: kind === 'goBond' ? { rate: 0.06, termYears: 20 } : null,
  leverage: 1
});

describe('FundingTab: adding money (4.6, 4.7)', () => {
  it('presets grouped under their group heading with their description', async () => {
    const { calibration } = setup();
    // Offered presets only: a retired one (state-double) is in no menu.
    const presets = offeredPresets(fundingPresets(calibration));
    expect(presets.map((p) => p.id)).not.toContain('state-double');
    const add = addMoney();
    await expect.element(add).toHaveAttribute('aria-expanded', 'false');
    await add.click();
    await expect.element(add).toHaveAttribute('aria-expanded', 'true');
    const chooser = document.getElementById(add.element().getAttribute('aria-controls')!)!;
    expect(chooser).not.toBeNull();
    const titles: Record<FundingPreset['group'], string> = {
      city: 'City money',
      bank: 'The public bank',
      state: 'State money',
      federal: 'Federal money'
    };
    const order = (['city', 'bank', 'state', 'federal'] as const).filter((g) =>
      presets.some((p) => p.group === g)
    );
    expect([...chooser.querySelectorAll('h4')].map((h) => h.textContent?.trim())).toEqual(
      order.map((g) => titles[g])
    );
    for (const p of presets) {
      const b = page.getByRole('button', { name: p.label, exact: true });
      await expect.element(b).toHaveAccessibleDescription(p.description);
      const desc = document.getElementById(b.element().getAttribute('aria-describedby')!)!;
      expect(desc.textContent?.trim()).toBe(p.description);
      // Under its group's heading: the nearest h4 before it.
      const heads = [...chooser.querySelectorAll('h4')].filter(
        (h) => h.compareDocumentPosition(b.element()) & Node.DOCUMENT_POSITION_FOLLOWING
      );
      expect(heads.at(-1)?.textContent?.trim()).toBe(titles[p.group]);
    }
    for (const p of fundingPresets(calibration).filter((x) => !x.available))
      expect(page.getByRole('button', { name: p.label, exact: true }).elements()).toHaveLength(0);
    // "Your own pool" comes last.
    const buttons = [...chooser.querySelectorAll('button')];
    expect(buttons.at(-1)?.textContent?.trim()).toBe('Your own source');
  });

  it('a preset adds one undo step with its label and focuses the first field', async () => {
    const { store } = setup();
    const preset = presetById('housing-bond');
    await addMoney().click();
    await page.getByRole('button', { name: preset.label, exact: true }).click();
    expect(store.undoLabel).toBe(`Added: ${preset.label}`);
    await expect.element(kindSelect()).toHaveFocus();
    await expect.element(addMoney()).toHaveAttribute('aria-expanded', 'false');
    const pool = store.policy.funding.pools[0];
    await expect
      .element(page.getByRole('button', { name: new RegExp(`^${esc(pool.label)} ·`) }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(announced()[0]!.startsWith(`Added: ${preset.label}.`)).toBe(true);
    store.undo();
    expect(store.canUndo).toBe(false);
  });

  it('a preset-made pool shows a source line under every field valueSource covers', async () => {
    const { store } = setup();
    const preset = presetById('housing-bond');
    await addMoney().click();
    await page.getByRole('button', { name: preset.label, exact: true }).click();
    const editor = document.querySelector('[data-funding-editor]')!;
    const text = editor.textContent ?? '';
    const pool = store.policy.funding.pools[0];
    // The amount and the bond terms are sourced; the date is a starting value (tier 4).
    expect(pool.inflows[0].kind).toBe('once');
    expect(text).toContain('From A bond of what 0.01 point on the bond tax rate supports (tier 2)');
    expect(text.match(/From Bond interest rate and term \(tier 2\)/g)).toHaveLength(2);
    expect(text).toContain(CUSTOM_LINE);
    // The name and the kind are choices: no line.
    const lines = [...editor.querySelectorAll('[data-source-line]')].map((x) => x.textContent);
    expect(lines).toHaveLength(4);
  });

  it('draft pool: Not added yet, Discard, disables Add money and presets, no store change', async () => {
    const { store, drafts } = setup();
    const before = store.policy;
    await addMoney().click();
    await ownPool().click();
    await expect.element(page.getByText(DRAFT_LINE)).toBeVisible();
    const name = `City general fund, ${YEAR}`;
    await expect
      .element(page.getByRole('button', { name: `Discard ${name}`, exact: true }))
      .toBeVisible();
    await expect.element(kindSelect()).toHaveFocus();
    await expect.element(kindSelect()).toHaveValue('generalRevenue');
    await expect.element(page.getByRole('radio', { name: /^Every year/ })).toBeChecked();
    // The empty amount shows its error at once.
    const amount = amountInput();
    await expect.element(amount).toHaveAttribute('aria-invalid', 'true');
    expect(errorOf(amount.element())?.textContent?.trim()).toBe(AMOUNT_ERROR);
    await expect.element(addMoney()).toHaveAttribute('aria-disabled', 'true');
    await expect.element(addMoney()).toHaveAccessibleDescription(DRAFT_OPEN_DESC);
    const chooser = document.getElementById(addMoney().element().getAttribute('aria-controls')!)!;
    for (const b of chooser.querySelectorAll('button'))
      expect(b.getAttribute('aria-disabled')).toBe('true');
    // A press does nothing.
    (addMoney().element() as HTMLElement).click();
    await tick();
    await expect.element(addMoney()).toHaveAttribute('aria-expanded', 'false');
    expect(store.canUndo).toBe(false);
    expect(store.policy).toBe(before);
    expect(drafts.isOpen).toBe(true);
    // Discard: gone, focus on "+ Add money".
    await page.getByRole('button', { name: `Discard ${name}`, exact: true }).click();
    expect(drafts.isOpen).toBe(false);
    expect(page.getByText(DRAFT_LINE).elements()).toHaveLength(0);
    await expect.element(addMoney()).toHaveFocus();
    expect(store.policy).toBe(before);
  });

  it('draft pool becomes a row with Added: your own pool once its amount is valid', async () => {
    const { store, drafts } = setup();
    await addMoney().click();
    await ownPool().click();
    await amountInput().fill('60');
    await userEvent.keyboard('{Enter}');
    expect(store.undoLabel).toBe('Added: your own source');
    expect(drafts.isOpen).toBe(false);
    const pool = store.policy.funding.pools[0];
    expect(pool.id).toBe('u-pool-1');
    expect(pool.inflows).toEqual([
      { kind: 'yearly', from: JULY, to: windowLastMonth(FUND_ASOF), dollarsPerYear: 60_000_000 }
    ]);
    expect(page.getByText(DRAFT_LINE).elements()).toHaveLength(0);
    const r = page.getByRole('button', { name: new RegExp(`^City general fund, ${YEAR} ·`) });
    await expect.element(r).toHaveAttribute('aria-pressed', 'true');
    // Focus stays in the field the user committed, now in the row.
    await expect.element(amountInput()).toHaveFocus();
    await expect.element(amountInput()).toHaveValue(60);
    expect(
      document.activeElement?.closest('[data-funding-row]')?.getAttribute('data-funding-row')
    ).toBe('pool:u-pool-1');
    store.undo();
    expect(store.policy.funding.pools).toHaveLength(0);
    expect(store.canUndo).toBe(false);
  });

  it('amount error has role=alert and aria-invalid, and clears on undo', async () => {
    const { store } = setup();
    applyPreset(store, presetById('general-revenue'));
    const pool = store.policy.funding.pools[0];
    await page.getByRole('button', { name: new RegExp(`^${esc(pool.label)} ·`) }).click();
    const amount = amountInput();
    await expect.element(amount).toHaveValue(36.7);
    await amount.fill('5');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.pools[0].inflows[0]).toMatchObject({ dollarsPerYear: 5_000_000 });
    const after = store.policy;
    await amount.fill('0');
    await userEvent.keyboard('{Enter}');
    await expect.element(amount).toHaveAttribute('aria-invalid', 'true');
    const alert = errorOf(amount.element())!;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent?.trim()).toBe(AMOUNT_ERROR);
    expect(store.policy).toBe(after);
    store.undo();
    await expect.element(amount).toHaveValue(36.7);
    await expect.element(amount).not.toHaveAttribute('aria-invalid', 'true');
    expect(alert.textContent?.trim()).toBe('');
    // Redo brings back the value the error was typed over, but not the error or its text.
    store.redo();
    await expect.element(amount).toHaveValue(5);
    await expect.element(amount).not.toHaveAttribute('aria-invalid', 'true');
    expect(alert.textContent?.trim()).toBe('');
  });

  it('a preset-made bond rate changed by hand reads Custom, not sourced.', async () => {
    const { store } = setup();
    applyPreset(store, presetById('housing-bond'));
    const pool = store.policy.funding.pools[0];
    await page.getByRole('button', { name: new RegExp(`^${esc(pool.label)} ·`) }).click();
    const rate = page.getByRole('spinbutton', { name: /^Interest rate, %/ });
    await rate.fill('5');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.pools[0].debt?.rate).toBe(0.05);
    const rateLine = () =>
      rate.element().closest('label')!.parentElement!.querySelector('[data-source-line]')
        ?.textContent;
    await expect.poll(rateLine).toBe(CUSTOM_LINE);
    // The hand-made form ("Your value … Sourced: …") is not used on a preset-made pool.
    const editor = document.querySelector('[data-funding-editor]')!;
    expect(editor.textContent).not.toContain('Your value (custom, not sourced). Sourced:');
    expect(editor.textContent).toContain('From Bond interest rate and term (tier 2)');
  });

  it('a generated name follows kind, first year and money-in rows until edited', async () => {
    const { store } = setup();
    await addMoney().click();
    await ownPool().click();
    await amountInput().fill('60');
    await userEvent.keyboard('{Enter}');
    const label = () => store.policy.funding.pools[0].label;
    expect(label()).toBe(`City general fund, ${YEAR}`);
    // Kind (M5).
    await kindSelect().selectOptions('goBond');
    expect(label()).toBe(`City bond, ${YEAR}`);
    // First year (M5).
    const year0 = page.getByRole('spinbutton', { name: /^Year\s?, From, row 1/ });
    await year0.fill(String(YEAR + 2));
    await userEvent.keyboard('{Enter}');
    expect(label()).toBe(`City bond, ${YEAR + 2}`);
    // A new row copies the last: the first year, and the name, stay.
    await page.getByRole('button', { name: /^Add money in/ }).click();
    expect(store.policy.funding.pools[0].inflows).toHaveLength(2);
    expect(label()).toBe(`City bond, ${YEAR + 2}`);
    // Row 1 earlier, then removed: the name follows row 2's year.
    const year1 = page.getByRole('spinbutton', { name: /^Year\s?, From, row 1/ });
    await year1.fill(String(YEAR));
    await userEvent.keyboard('{Enter}');
    expect(label()).toBe(`City bond, ${YEAR}`);
    await page.getByRole('button', { name: 'Remove money in, row 1', exact: true }).click();
    expect(store.policy.funding.pools[0].inflows).toHaveLength(1);
    expect(label()).toBe(`City bond, ${YEAR + 2}`);
    expect(store.undoLabel).toMatch(/^Removed money in: /);
    // Once / every year keeps the generated name.
    await page.getByRole('radio', { name: /^Once\s?, row 1/ }).click();
    expect(store.policy.funding.pools[0].inflows[0].kind).toBe('once');
    expect(label()).toBe(`City bond, ${YEAR + 2}`);
    // Once the user edits the name, it is kept.
    const name = page.getByRole('textbox', { name: /^Name/ });
    await name.fill('My bond');
    await userEvent.keyboard('{Enter}');
    expect(label()).toBe('My bond');
    await kindSelect().selectOptions('cop');
    expect(label()).toBe('My bond');
    await page.getByRole('button', { name: /^Add money in/ }).click();
    expect(label()).toBe('My bond');
  });

  it('the draft pool row is no toggle: no aria-pressed control (final M5)', async () => {
    setup();
    await addMoney().click();
    await ownPool().click();
    const draftRow = document.querySelector('[data-funding-row="draft"]')!;
    expect(draftRow).not.toBeNull();
    expect(draftRow.querySelectorAll('[aria-pressed]')).toHaveLength(0);
  });

  it('Sources and tiers lists an added preset under its label (final M3)', async () => {
    const { store, calibration } = setup();
    const presets = fundingPresets(calibration);
    const sourced = presets.find((p) => p.available && p.provenance.length > 0)!;
    const scaleOnly = presetById('federal-credits-off');
    applyPreset(store, sourced);
    applyPreset(store, scaleOnly);
    await page.getByText('Sources and tiers').click();
    const text = document.querySelector('details')!.textContent!;
    expect(text).toContain(`${sourced.label}:`);
    expect(text).toContain(sourced.provenance[0].label);
    // A dated-change preset carries no provenance today: no empty heading for it.
    expect(scaleOnly.provenance).toEqual([]);
    expect(text).not.toContain(`${scaleOnly.label}:`);
  });

  it('a dated-change preset selects its group and focuses the new change', async () => {
    const { store } = setup();
    const preset = presetById('federal-credits-off');
    expect(preset.pools).toHaveLength(0);
    await addMoney().click();
    await page.getByRole('button', { name: preset.label, exact: true }).click();
    expect(store.undoLabel).toBe(`Added: ${preset.label}`);
    await expect.element(row(/^Federal tax credits ·/)).toHaveAttribute('aria-pressed', 'true');
    const from = preset.baselineScale[0].from;
    await expect
      .poll(() => (document.activeElement as HTMLElement | null)?.dataset.scaleFrom)
      .toBe(String(from));
    expect(document.activeElement?.hasAttribute('data-scale-line')).toBe(true);
  });

  it('the chooser alert clears when the chooser closes', async () => {
    const baselineScale: FinanceLevers['baselineScale'] = [];
    for (let i = 0; i < 12; i++)
      baselineScale.push({ pool: 'federal', from: dayOf(YEAR + i, 7, 1), scale: i % 2 });
    for (let i = 0; i < 12; i++)
      baselineScale.push({ pool: 'city-tax', from: dayOf(YEAR + i, 7, 1), scale: 0.5 });
    const { store } = setup(policyWith({ baselineScale }));
    const before = store.policy;
    const preset = presetById('federal-credits-off');
    await addMoney().click();
    await page.getByRole('button', { name: preset.label, exact: true }).click();
    expect(store.policy).toBe(before);
    const chooser = document.getElementById(addMoney().element().getAttribute('aria-controls')!)!;
    const alert = () => chooser.parentElement!.querySelector('[role="alert"]')!.textContent?.trim();
    expect(alert()).toBe(limitAlert('baselineScale'));
    await addMoney().click();
    await expect.element(addMoney()).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(alert).toBe('');
  });

  it('Add money aria-disabled at 12 pools', async () => {
    const pools = Array.from({ length: 12 }, (_, i) => ownPoolOf(`u-pool-${i + 1}`));
    setup(policyWith({ pools }));
    const add = addMoney();
    await expect.element(add).toHaveAttribute('aria-disabled', 'true');
    await expect.element(add).toHaveAccessibleDescription(POOL_LIMIT_DESC);
    (add.element() as HTMLElement).click();
    await tick();
    await expect.element(add).toHaveAttribute('aria-expanded', 'false');
  });

  it('focus after removing the last pool goes to Add money', async () => {
    const { store } = setup(BOND_POLICY);
    const name = BOND_POLICY.funding.pools[0].label;
    await page.getByRole('button', { name: new RegExp(`^${esc(name)} ·`) }).click();
    await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click();
    expect(store.undoLabel).toBe(`Removed: ${name} and its programme`);
    expect(store.policy.funding.programmes).toHaveLength(0);
    await expect.element(addMoney()).toHaveFocus();
  });

  it('focus after removing a pool goes to the row now at its index', async () => {
    setup(policyWith({ pools: [ownPoolOf('u-pool-1'), ownPoolOf('u-pool-2')] }));
    await page.getByRole('button', { name: /^Pool u-pool-1 ·/ }).click();
    await page.getByRole('button', { name: 'Remove Pool u-pool-1', exact: true }).click();
    await expect.element(page.getByRole('button', { name: /^Pool u-pool-2 ·/ })).toHaveFocus();
  });

  it('hand-made goBond starts at POOL_KIND_DEFAULTS rate and term with their source line', async () => {
    const { store } = setup(policyWith({ pools: [ownPoolOf('u-pool-1')] }));
    await page.getByRole('button', { name: /^Pool u-pool-1 ·/ }).click();
    // A general fund pool has no evidence field: no line.
    expect(document.querySelectorAll('[data-funding-editor] [data-source-line]')).toHaveLength(0);
    await kindSelect().selectOptions('goBond');
    expect(store.policy.funding.pools[0]).toMatchObject({
      kind: 'goBond',
      debt: { rate: 0.06, termYears: 20 }
    });
    expect(store.undoLabel).toBe(
      'Changed kind: Pool u-pool-1 is City housing bond (general obligation)'
    );
    const rate = page.getByRole('spinbutton', { name: /^Interest rate, %/ });
    await expect.element(rate).toHaveValue(6);
    await expect.element(rate).toHaveAttribute('step', 'any');
    await expect.element(page.getByRole('spinbutton', { name: /^Years to repay/ })).toHaveValue(20);
    const lines = () =>
      [...document.querySelectorAll('[data-funding-editor] [data-source-line]')].map((x) =>
        x.textContent?.trim()
      );
    expect(lines()).toEqual([
      'From Bond interest rate and term (tier 2)',
      'From Bond interest rate and term (tier 2)'
    ]);
    await rate.fill('5');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.pools[0].debt?.rate).toBe(0.05);
    await expect
      .poll(lines)
      .toEqual([
        'Your value (custom, not sourced). Sourced: 6% from Bond interest rate and term.',
        'From Bond interest rate and term (tier 2)'
      ]);
  });

  it('a pre-asOf inflow shows Before the simulation starts: not counted.', async () => {
    const past = dayOf(2020, 7, 1);
    const pool = {
      ...ownPoolOf('u-pool-1'),
      inflows: [
        { kind: 'once' as const, day: past, dollars: 1_000_000 },
        { kind: 'once' as const, day: JULY, dollars: 2_000_000 }
      ]
    };
    const gone = { ...ownPoolOf('u-pool-2'), inflows: [pool.inflows[0]] };
    setup(policyWith({ pools: [pool, gone] }));
    // A pool none of whose money arrives in the simulation: the line under its row.
    const goneRow = document.querySelector('[data-funding-row="pool:u-pool-2"]')!;
    expect(goneRow.textContent).toContain(PAST_LINE);
    const row1 = document.querySelector('[data-funding-row="pool:u-pool-1"]')!;
    expect(row1.textContent).not.toContain(PAST_LINE);
    await page.getByRole('button', { name: /^Pool u-pool-1 ·/ }).click();
    await expect.element(page.getByText(PAST_LINE).first()).toBeVisible();
    // Only the first row of money in is before the start.
    expect(row1.textContent!.split(PAST_LINE)).toHaveLength(2);
  });
});

const progRow = (name: RegExp) => page.getByRole('button', { name });
const radio = (name: string) => page.getByRole('radio', { name, exact: true });

describe('FundingTab: programmes and market terms (4.8, 4.8a, 4.10)', () => {
  it('+ What it pays for under the City group shows Pays from', async () => {
    const { store } = setup();
    await row(/^City ·/).click();
    await page.getByRole('button', { name: addProgrammeName('City'), exact: true }).click();
    // A grant has every field: it is added at once, on the first City pool in dataset order.
    expect(store.undoLabel).toMatch(/^Added: Grant to affordable homes of 20 homes or more/);
    const g = store.policy.funding.programmes[0];
    expect(g).toMatchObject({ id: 'u-prog-1', pool: 'city-tax', reach: 'affordable' });
    expect(g.instrument).toEqual({ kind: 'grant', share: 0.35 });
    const paysFrom = page.getByRole('combobox', { name: /^Pays from/ });
    await expect.element(paysFrom).toHaveFocus();
    const options = [...(paysFrom.element() as unknown as HTMLSelectElement).options].map(
      (o) => o.text
    );
    expect(options).toEqual(['city-tax', 'city-gf']);
    await paysFrom.selectOptions('city-gf');
    expect(store.policy.funding.programmes[0].pool).toBe('city-gf');
    expect(store.undoLabel).toMatch(/^Changed: Grant to affordable homes/);
    // The added programme is a nested row with "Added" before its sentence.
    await expect.element(progRow(/^Added Grant to affordable homes/)).toBeVisible();
  });

  it('a loan on a generalRevenue pool starts with an empty rate and its Unsourced reason', async () => {
    const { store, drafts } = setup(policyWith({ pools: [ownPoolOf('u-pool-1')] }));
    await page.getByRole('button', { name: /^Pool u-pool-1 ·/ }).click();
    await page
      .getByRole('button', { name: addProgrammeName('Pool u-pool-1'), exact: true })
      .click();
    expect(store.policy.funding.programmes).toHaveLength(1);
    await expect.element(page.getByRole('group', { name: /^For/ })).toBeVisible();
    await expect.element(page.getByRole('radio', { name: /^Affordable homes/ })).toHaveFocus();
    const before = store.policy;
    await radio('Loan').click();
    // A loan on a kind with no sourced rate is a draft: nothing reaches the store.
    expect(store.policy).toBe(before);
    expect(drafts.isOpen).toBe(true);
    await expect.element(page.getByText(DRAFT_LINE)).toBeVisible();
    await expect.element(addMoney()).toHaveAttribute('aria-disabled', 'true');
    const rate = page.getByRole('spinbutton', { name: /^Loan interest rate, %/ });
    await expect.element(rate).toHaveValue(null);
    await expect.element(rate).toHaveAccessibleDescription(NO_LOAN_RATE);
    const add = page.getByRole('button', { name: addProgrammeName('Pool u-pool-1'), exact: true });
    await expect.element(add).toHaveAttribute('aria-disabled', 'true');
    await expect.element(add).toHaveAccessibleDescription(DRAFT_OPEN_DESC);
    await rate.fill('4');
    await userEvent.keyboard('{Enter}');
    expect(drafts.isOpen).toBe(false);
    expect(store.undoLabel).toBe(
      'Changed: Loan to affordable homes of 20 homes or more: 60% of the building cost at 4%'
    );
    expect(store.policy.funding.programmes[0]).toMatchObject({
      id: 'u-prog-1',
      instrument: { kind: 'loan', costShare: 0.6, rate: 0.04, requiredReturn: null }
    });
    await expect.element(rate).toHaveValue(4);
    await expect.element(rate).toHaveFocus();
  });

  it('guarantee option aria-disabled until a rate cut is typed, then enabled; Clear aria-disabled while the guarantee exists', async () => {
    const { store } = setup(BOND_POLICY);
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    await progRow(/^Grant to affordable homes/).click();
    const guarantee = radio('Loan guarantee');
    await expect.element(guarantee).toHaveAttribute('aria-disabled', 'true');
    await expect.element(guarantee).toHaveAccessibleDescription(GUARANTEE_DISABLED_DESC);
    (guarantee.element() as HTMLElement).click();
    await tick();
    expect(store.policy.funding.programmes[0].instrument.kind).toBe('grant');
    await expect.element(guarantee).not.toBeChecked();
    await page.getByRole('button', { name: 'Go to Market terms you set' }).click();
    const cut = page.getByRole('spinbutton', { name: /^Guarantee rate cut, percentage points/ });
    await expect.element(cut).toHaveFocus();
    await expect.element(cut).toHaveAccessibleDescription(RATE_CUT_DESC);
    await cut.fill('9');
    await userEvent.keyboard('{Enter}');
    await expect.element(cut).toHaveAttribute('aria-invalid', 'true');
    expect(errorOf(cut.element())!.textContent?.trim()).toBe(RATE_CUT_ERROR);
    expect(store.policy.funding.terms).toEqual({});
    await cut.fill('0.5');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.terms).toEqual({ guaranteeRateCut: 0.005 });
    expect(store.undoLabel).toBe('Market term: guarantee rate cut 0.5 points');
    await expect.element(cut).not.toHaveAttribute('aria-invalid', 'true');
    await expect.element(page.getByText(YOUR_VALUE_LINE, { exact: true })).toBeVisible();
    await expect.element(guarantee).not.toHaveAttribute('aria-disabled', 'true');
    await guarantee.click();
    expect(store.policy.funding.programmes[0].instrument).toEqual({
      kind: 'guarantee',
      costShare: 0.6,
      reserve: 0.1
    });
    expect(store.undoLabel).toBe(
      'Changed: Loan guarantee to affordable homes of 20 homes or more: 60% of the building ' +
        'cost, 10% reserve'
    );
    // The preview lists the typed term as custom.
    await expect
      .element(page.getByText('Guarantee rate cut: your value (custom, not sourced)').first())
      .toBeVisible();
    const clear = page.getByRole('button', {
      name: clearTermName('guaranteeRateCut'),
      exact: true
    });
    expect(clearTermName('guaranteeRateCut')).toBe('Clear guarantee rate cut');
    await expect.element(clear).toHaveAttribute('aria-disabled', 'true');
    await expect.element(clear).toHaveAccessibleDescription(TERM_IN_USE_DESC);
    (clear.element() as HTMLElement).click();
    await tick();
    expect(store.policy.funding.terms).toEqual({ guaranteeRateCut: 0.005 });
  });

  it('income mix edit rescales the others and labels Changed income mix', async () => {
    const { store } = setup(BOND_POLICY);
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    await progRow(/^Grant to affordable homes/).click();
    const mix = page.getByRole('group', { name: 'Who the homes are for' });
    await expect.element(mix).toHaveAccessibleDescription(new RegExp(`^${esc(INCOME_MIX_DESC)}`));
    const mixLine = () =>
      mix.element().parentElement!.querySelector('[data-source-line]')?.textContent?.trim();
    // Equal to the baseline's mix: the baseline's source line.
    expect(mixLine()).toBe('From Tiers and minimum homes (tier 1)');
    const veryLow = page.getByRole('spinbutton', { name: /^Very low income, %/ });
    await expect.element(veryLow).toHaveValue(52);
    await veryLow.fill('60');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.programmes[0].tiers).toEqual({
      veryLow: 0.6,
      low: 0.26,
      moderate: 0.14,
      aboveModerate: 0
    });
    expect(store.undoLabel).toBe(
      'Changed income mix: Grant to affordable homes of 20 homes or more: 35% of the uncovered cost'
    );
    await expect.element(page.getByRole('spinbutton', { name: /^Low income, %/ })).toHaveValue(26);
    await expect.poll(mixLine).toBe(YOUR_MIX_LINE);
  });

  it('a six-decimal share and income mix fit their fields without clipping', async () => {
    // The data's tiers are rounded to millionths (roundShares), so a field shows "42.8572".
    const g = {
      ...BOND_POLICY.funding.programmes[0],
      instrument: { kind: 'grant' as const, share: 0.348251 },
      tiers: { veryLow: 0.428572, low: 0.428571, moderate: 0.142857, aboveModerate: 0 }
    };
    setup(policyWith({ pools: BOND_POLICY.funding.pools, programmes: [g] }));
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    await progRow(/^Grant to affordable homes/).click();
    const veryLow = page.getByRole('spinbutton', { name: /^Very low income, %/ });
    await expect.element(veryLow).toHaveValue(42.8572);
    const editor = document.querySelector('[data-programme-editor]')!;
    const fields = [...editor.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    expect(fields.length).toBeGreaterThanOrEqual(5);
    const clipped = fields
      .filter((f) => f.scrollWidth > f.clientWidth)
      .map((f) => `${f.dataset.field}: ${f.value}`);
    expect(clipped).toEqual([]);
  });

  it('+ What it pays for is aria-disabled at 24 programmes in the policy', async () => {
    const g = BOND_POLICY.funding.programmes[0];
    const programmes = Array.from({ length: 24 }, (_, i) => ({ ...g, id: `u-prog-${i + 1}` }));
    const { store } = setup(policyWith({ pools: BOND_POLICY.funding.pools, programmes }));
    await row(/^City ·/).click();
    const add = page.getByRole('button', { name: addProgrammeName('City'), exact: true });
    await expect.element(add).toHaveAttribute('aria-disabled', 'true');
    await expect.element(add).toHaveAccessibleDescription(PROGRAMME_LIMIT_DESC);
    (add.element() as HTMLElement).click();
    await tick();
    expect(store.policy.funding.programmes).toHaveLength(24);
  });

  it('Sources and tiers lists a preset loan whose share is custom from the start (I1)', async () => {
    const { store } = setup();
    applyPreset(store, presetById('revolving-fund'));
    const f = store.policy.funding;
    const g = f.programmes[0];
    expect(g.instrument.kind).toBe('loan');
    const sentence = programmeSentence(
      g,
      f.pools.find((x) => x.id === g.pool)!
    );
    await page.getByText('Sources and tiers').click();
    const text = document.querySelector('details')!.textContent!;
    expect(text).toContain(
      `${sentence}: loan, % of the building cost is your value (custom, not sourced)`
    );
  });

  it('a programme selection change ends the coalesce run (M1)', async () => {
    const a = { ...BOND_POLICY.funding.programmes[0], id: 'u-prog-1' };
    const b = { ...a, id: 'u-prog-2', instrument: { kind: 'grant' as const, share: 0.2 } };
    const { store } = setup(policyWith({ pools: BOND_POLICY.funding.pools, programmes: [a, b] }));
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    const pick = async (id: string) => {
      (document.querySelector(`[data-prog-row="${id}"] button`) as HTMLElement).click();
      await tick();
    };
    const share = () => page.getByRole('spinbutton', { name: /^Grant, % of the uncovered cost/ });
    await pick('u-prog-1');
    await share().fill('40');
    await userEvent.keyboard('{Enter}');
    await pick('u-prog-2');
    await pick('u-prog-1');
    await share().fill('45');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.programmes[0].instrument).toEqual({ kind: 'grant', share: 0.45 });
    store.undo();
    expect(store.policy.funding.programmes[0].instrument).toEqual({ kind: 'grant', share: 0.4 });
    expect(store.canUndo).toBe(true);
    store.undo();
    expect(store.canUndo).toBe(false);
  });

  it('a loaded guarantee with no rate cut shows its alert on the row (M2)', async () => {
    const g = {
      ...BOND_POLICY.funding.programmes[0],
      instrument: { kind: 'guarantee' as const, costShare: 0.6, reserve: 0.1 }
    };
    setup(policyWith({ pools: BOND_POLICY.funding.pools, programmes: [g] }));
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    await progRow(/^Loan guarantee to/).click();
    const row = document.querySelector('[data-prog-row="u-prog-1"]')!;
    const alerts = [...row.querySelectorAll('[role="alert"]')].map((x) => x.textContent?.trim());
    expect(alerts).toContain(GUARANTEE_NEEDS_TERM);
  });

  it('undo of the selected programme clears its selection; redo keeps it cleared (M6)', async () => {
    const { store } = setup(BOND_POLICY);
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    await page
      .getByRole('button', { name: addProgrammeName('City bond, 2028'), exact: true })
      .click();
    const sel = () =>
      document.querySelector('[data-prog-row="u-prog-2"] button')?.getAttribute('aria-pressed');
    await expect.poll(sel).toBe('true');
    store.undo();
    await expect.poll(sel).toBeUndefined();
    store.redo();
    await expect.poll(sel).toBe('false');
    expect(document.querySelector('[data-prog-row="u-prog-2"] [data-programme-editor]')).toBeNull();
  });

  it('undo of the programme a loan draft replaces discards the draft (final I1)', async () => {
    const { store, drafts } = setup(policyWith({ pools: [ownPoolOf('u-pool-1')] }));
    await page.getByRole('button', { name: /^Pool u-pool-1 ·/ }).click();
    await page
      .getByRole('button', { name: addProgrammeName('Pool u-pool-1'), exact: true })
      .click();
    await radio('Loan').click();
    expect(drafts.isOpen).toBe(true);
    await expect.element(addMoney()).toHaveAttribute('aria-disabled', 'true');
    store.undo();
    expect(store.policy.funding.programmes).toHaveLength(0);
    await expect.poll(() => drafts.isOpen).toBe(false);
    await expect.element(addMoney()).not.toHaveAttribute('aria-disabled');
    const add = page.getByRole('button', { name: addProgrammeName('Pool u-pool-1'), exact: true });
    await expect.element(add).not.toHaveAttribute('aria-disabled');
  });

  it('undo of the pool a new-programme draft pays from discards the draft (final I1)', async () => {
    const { store, drafts, calibration } = setup();
    const pool = ownPoolOf('u-pool-1');
    store.apply((p) => ({ ...p, funding: { ...p.funding, pools: [pool] } }), 'Added: pool');
    const { label: _label, ...prog } = newProgramme(pool, calibration.baselineFunding!);
    void _label;
    drafts.open({
      kind: 'programme',
      prog: {
        replaces: null,
        pool: pool.id,
        prog: {
          ...prog,
          instrument: { kind: 'loan', costShare: 0.6, rate: null, requiredReturn: null }
        }
      }
    });
    await page.getByRole('button', { name: /^Pool u-pool-1 ·/ }).click();
    await expect.element(page.getByText(DRAFT_LINE)).toBeVisible();
    await expect.element(addMoney()).toHaveAttribute('aria-disabled', 'true');
    store.undo();
    await expect.poll(() => drafts.isOpen).toBe(false);
    await expect.element(addMoney()).not.toHaveAttribute('aria-disabled');
    // A redo brings the pool back, not the discarded draft.
    store.redo();
    await tick();
    expect(drafts.isOpen).toBe(false);
  });

  it('a draft whose place still exists survives an unrelated undo (final I1)', async () => {
    const { store, drafts } = setup(policyWith({ pools: [ownPoolOf('u-pool-1')] }));
    await page.getByRole('button', { name: /^Pool u-pool-1 ·/ }).click();
    await page
      .getByRole('button', { name: addProgrammeName('Pool u-pool-1'), exact: true })
      .click();
    const add = page.getByRole('button', { name: addProgrammeName('Pool u-pool-1'), exact: true });
    await add.click();
    expect(store.policy.funding.programmes.map((g) => g.id)).toEqual(['u-prog-1', 'u-prog-2']);
    (document.querySelector('[data-prog-row="u-prog-1"] button') as HTMLElement).click();
    await tick();
    await radio('Loan').click();
    expect(drafts.draft).toMatchObject({ kind: 'programme', prog: { replaces: 'u-prog-1' } });
    store.undo();
    expect(store.policy.funding.programmes.map((g) => g.id)).toEqual(['u-prog-1']);
    await tick();
    expect(drafts.isOpen).toBe(true);
  });

  it('Sources and tiers lists unavailable presets with reasons and a custom bond rate', async () => {
    const bond = structuredClone(BOND_POLICY);
    bond.funding.pools[0].debt = { rate: 0.05, termYears: 20 };
    bond.funding.terms = { guaranteeRateCut: 0.005 };
    const { calibration } = setup(bond);
    const details = document.querySelector('details')!;
    await page.getByText('Sources and tiers').click();
    expect(details.open).toBe(true);
    const text = details.textContent!;
    expect(text).toContain('City bond, 2028: interest rate is your value (custom, not sourced)');
    expect(text).not.toContain('City bond, 2028: years to repay is your value');
    expect(text).toContain('Guarantee rate cut: your value (custom, not sourced)');
    const held = fundingPresets(calibration).filter((p) => !p.available);
    expect(held.length).toBeGreaterThan(0);
    for (const p of held) expect(text).toContain(`Not offered yet: ${p.label}: ${p.reason}`);
  });

  it('prices the coverage figure on priceDay', async () => {
    const policy = policyWith({
      baselineScale: [
        { pool: 'city-gf', from: JULY, scale: 0 },
        { pool: 'city-tax', from: JULY, scale: 0 }
      ]
    });
    const cal = fundingCalibration();
    const line = (day: number) =>
      coverageShortLine(
        coverageSteps(policy.funding, cal.baselineFunding!, day, windowEnd(cal.asOf))[0]
      );
    expect(line(JULY)).not.toBe(line(FUND_ASOF));
    setup(policy, { priceDay: JULY });
    await expect.element(page.getByText(line(JULY), { exact: true })).toBeVisible();
    expect(document.body.textContent).not.toContain(line(FUND_ASOF));
  });

  it('only a fund policy shows that pool alone, with no Add money', async () => {
    setup(BOND_POLICY, { only: { tag: 'fund', pool: BOND_POLICY.funding.pools[0].id } });
    await expect
      .element(page.getByRole('button', { name: 'Add money', exact: true }))
      .not.toBeInTheDocument();
    // The pool's editor is open: the policy is already selected.
    await expect.element(page.getByRole('textbox', { name: 'Name' })).toBeVisible();
    expect(document.querySelectorAll('[data-funding-row^="group:"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-funding-row^="pool:"]')).toHaveLength(1);
  });

  it("only a fund policy: the pool's header is not a toggle that cannot change", async () => {
    const pool = BOND_POLICY.funding.pools[0];
    setup(BOND_POLICY, { only: { tag: 'fund', pool: pool.id } });
    // The editor is open (as above), so the row has rendered.
    await expect.element(page.getByRole('textbox', { name: 'Name' })).toBeVisible();
    const rowEl = document.querySelector(`[data-funding-row="pool:${pool.id}"]`)!;
    const head = rowEl.firstElementChild!;
    expect(head.textContent).toContain(pool.label);
    expect(head.tagName).not.toBe('BUTTON');
    expect(head.hasAttribute('aria-pressed')).toBe(false);
    expect(page.getByRole('button', { name: new RegExp(`^${pool.label} ·`) }).query()).toBeNull();
  });

  it("only baseline shows today's funding alone", async () => {
    setup(policyWith({}), { only: { tag: 'baseline' } });
    await expect.element(row(/^City ·/)).toBeVisible();
    await expect.element(page.getByRole('button', { name: 'Add money' })).not.toBeInTheDocument();
  });

  it('prices the cost per home of a programme on priceDay', async () => {
    const later = dayOf(2030, 7, 1);
    const policy = structuredClone(BOND_POLICY);
    policy.funding.baselineScale = [
      { pool: 'city-gf', from: later, scale: 0 },
      { pool: 'city-tax', from: later, scale: 0 }
    ];
    const cal = fundingCalibration();
    const lines = (day: number) =>
      programmePreview(
        policy.funding.programmes[0],
        policy.funding.pools[0],
        policy.funding,
        cal.baselineFunding!,
        day,
        cal.market!.slope.perCostShare
      ).lines.join(' ');
    expect(lines(later)).not.toBe(lines(FUND_ASOF));
    setup(policy, { priceDay: later });
    await page.getByRole('button', { name: /City bond, 2028/ }).click();
    await tick();
    (document.querySelector('[data-prog-row="u-prog-1"] button') as HTMLElement).click();
    await tick();
    const shown = document.querySelector('[data-prog-row="u-prog-1"]')!.textContent!;
    expect(shown).toContain(lines(later));
    expect(shown).not.toContain(lines(FUND_ASOF));
  });

  it('shows the coverage line for every only tag', async () => {
    const cal = fundingCalibration();
    const line = coverageShortLine(
      coverageSteps(BOND_POLICY.funding, cal.baselineFunding!, FUND_ASOF, windowEnd(FUND_ASOF))[0]
    );
    setup(BOND_POLICY, { only: { tag: 'fund', pool: 'u-pool-1' } });
    await expect.element(page.getByText(line, { exact: true })).toBeVisible();
    await expect.element(page.getByRole('button', { name: /Coverage over time/ })).toBeVisible();
  });

  it('termsReadOnly shows the rate and years of a stored pool as text with sources', async () => {
    setup(BOND_POLICY, {
      only: { tag: 'fund', pool: 'u-pool-1' },
      termsReadOnly: true
    });
    await expect.element(page.getByRole('textbox', { name: 'Name' })).toBeVisible();
    expect(document.querySelector('input[data-field="rate"]')).toBeNull();
    expect(document.querySelector('input[data-field="years"]')).toBeNull();
    expect(document.querySelector('p[data-field="rate"]')!.textContent).toContain('6');
    expect(document.querySelector('p[data-field="years"]')!.textContent).toContain('20');
    // The source line stays beside the value.
    expect(document.body.textContent).toContain(
      'Interest rate: 6% From Bond interest rate and term'
    );
  });
});

describe('FundingTab: every date ends within the window', () => {
  afterEach(async () => {
    await scheme('light');
  });

  const LAST = windowLastMonth(FUND_ASOF);
  const lastYear = new Date(LAST * 86_400_000).getUTCFullYear();
  const lastMonth = new Date(LAST * 86_400_000).getUTCMonth() + 1;
  const dayYearly = (to: number | null): SimPolicy =>
    policyWith({
      pools: [
        {
          ...ownPoolOf('u-pool-1'),
          inflows: [{ kind: 'yearly', from: JULY, to, dollarsPerYear: 60_000_000 }]
        }
      ]
    });
  const untilMonth = () => page.getByRole('combobox', { name: /^Month\s?, Until, row 1/ });
  const untilYear = () => page.getByRole('spinbutton', { name: /^Year\s?, Until, row 1/ });
  const openPool = async (p: SimPolicy) => {
    const r = setup(p, { only: { tag: 'fund', pool: 'u-pool-1' } });
    await expect.element(page.getByRole('textbox', { name: 'Name' })).toBeVisible();
    return r;
  };

  it('a yearly row has no Ends checkbox; a stored row with no end shows the last month', async () => {
    expect(lastMonth).toBeLessThan(12);
    await openPool(dayYearly(null));
    expect(page.getByRole('checkbox', { name: /^Ends/ }).elements()).toHaveLength(0);
    await expect.element(untilMonth()).toHaveValue(String(lastMonth));
    await expect.element(untilYear()).toHaveValue(lastYear);
  });

  it('an Until year after the last year commits nothing and shows the range error', async () => {
    const { store } = await openPool(dayYearly(null));
    const before = store.policy;
    await untilYear().fill(String(lastYear + 1));
    await userEvent.keyboard('{Enter}');
    expect(store.policy).toBe(before);
    await expect.element(untilYear()).toHaveAttribute('aria-invalid', 'true');
    expect(errorOf(untilYear().element())!.textContent?.trim()).toBe(dateRangeError(FUND_ASOF));
  });

  it('the month after the last month commits nothing; the last month itself commits', async () => {
    const { store } = await openPool(dayYearly(null));
    const before = store.policy;
    await untilMonth().selectOptions(String(lastMonth + 1));
    expect(store.policy).toBe(before);
    expect(errorOf(untilMonth().element())!.textContent?.trim()).toBe(dateRangeError(FUND_ASOF));
    await untilMonth().selectOptions(String(lastMonth));
    expect(store.policy.funding.pools[0].inflows[0]).toMatchObject({ to: LAST });
    expect(store.undoLabel).toMatch(/^Changed date: .*, Until /);
  });

  it('a row switched to Every year ends in the last month', async () => {
    const { store } = setup(BOND_POLICY, { only: { tag: 'fund', pool: 'u-pool-1' } });
    await page.getByRole('radio', { name: /^Every year\s?, row 1/ }).click();
    expect(store.policy.funding.pools[0].inflows[0]).toMatchObject({
      kind: 'yearly',
      to: LAST
    });
    await expect.element(untilYear()).toHaveValue(lastYear);
  });

  it("an own pool's completed yearly row is stored with the last month as its end", async () => {
    const { store } = setup();
    await addMoney().click();
    await ownPool().click();
    await amountInput().fill('60');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.pools[0].inflows[0]).toMatchObject({ to: LAST });
  });

  it("a programme's Until has no Ends checkbox and shows the last month for no end", async () => {
    setup(BOND_POLICY);
    await page.getByRole('button', { name: /^City bond, 2028 ·/ }).click();
    (document.querySelector('[data-prog-row="u-prog-1"] button') as HTMLElement).click();
    await expect
      .element(page.getByRole('combobox', { name: /^Month\s?, Until/ }))
      .toHaveValue(String(lastMonth));
    await expect
      .element(page.getByRole('spinbutton', { name: /^Year\s?, Until/ }))
      .toHaveValue(lastYear);
    expect(page.getByRole('checkbox', { name: /^Ends/ }).elements()).toHaveLength(0);
  });

  it("the group editor's dated change year allows up to the last month's year", async () => {
    setup();
    await row(/^City ·/).click();
    await page.getByRole('button', { name: 'Change from a date', exact: true }).click();
    await expect
      .element(page.getByRole('spinbutton', { name: /^Year/ }))
      .toHaveAttribute('max', String(lastYear));
  });

  it('the Until fields pass axe in light and dark', async () => {
    await openPool(dayYearly(null));
    await expect.element(untilYear()).toBeVisible();
    const editor = document.querySelector('[data-funding-editor]')!;
    expect(editor).not.toBeNull();
    for (const s of ['light', 'dark'] as const) {
      await scheme(s);
      const res = await axe.run(editor, { runOnly: TAGS });
      expect(res.violations.map((v) => v.id)).toEqual([]);
    }
  });
});

describe('FundingTab: renewals and State money (money-page)', () => {
  const sourceUnder = (el: Element) =>
    el.closest('label')!.parentElement!.querySelector('[data-source-line]')?.textContent;

  it("a renewal resolves by its preset id: a stored value's source", async () => {
    const renewal = renewalOf(fundingCalibration(), 'state');
    renewals.list = [renewal];
    const { store } = setup();
    applyPreset(store, renewal);
    const pool = store.policy.funding.pools[0];
    expect(pool.id).toBe('u-renew-state-1');
    await page.getByRole('button', { name: new RegExp(`^${esc(pool.label)} ·`) }).click();
    const amount = amountInput();
    const p = renewal.provenance[0];
    await expect.poll(() => sourceUnder(amount.element())).toBe(sourcedLine(p.label, p.tier));
    await amount.fill('2');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => sourceUnder(amount.element())).toBe(CUSTOM_LINE);
  });

  const stateTitle =
    "an added State source's dollars stay editable, described by " +
    '"Sets how much the odds rise."';
  it(stateTitle, async () => {
    expect(STATE_AMOUNT_HINT).toBe('Sets how much the odds rise.');
    const { store } = setup();
    const state: FinanceLevers['pools'][number] = { ...ownPoolOf('u-pool-9'), kind: 'state' };
    store.apply((p) => ({ ...p, funding: { ...p.funding, pools: [state] } }), 'state');
    await page.getByRole('button', { name: new RegExp(`^${esc(state.label)} ·`) }).click();
    const amount = amountInput();
    await expect.element(amount).toHaveAccessibleDescription(STATE_AMOUNT_HINT);
    await expect.element(amount).toBeEnabled();
    await amount.fill('3');
    await userEvent.keyboard('{Enter}');
    expect(store.policy.funding.pools[0].inflows[0]).toMatchObject({ dollars: 3_000_000 });
    await expect.element(amount).toHaveAccessibleDescription(STATE_AMOUNT_HINT);
  });

  it('a City source carries no State hint', async () => {
    const { store } = setup();
    applyPreset(store, presetById('general-revenue'));
    const pool = store.policy.funding.pools[0];
    await page.getByRole('button', { name: new RegExp(`^${esc(pool.label)} ·`) }).click();
    await expect.element(amountInput()).toBeVisible();
    expect(document.body.textContent).not.toContain(STATE_AMOUNT_HINT);
  });
});
