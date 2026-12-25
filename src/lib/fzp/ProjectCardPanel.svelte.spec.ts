/// <reference types="@vitest/browser-playwright" />
import type { ComponentProps } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import '../../routes/layout.css';
import { chanceTable } from '$lib/timelapse/model';
import type { ProjectCard } from '$lib/sim/protocol';
import { CHANCE_EXPLANATION, SIMULATED_DISCLAIMER, cardFunding, cardStatus } from './card';
import type { Pool, Programme } from '$lib/timelapse/types';
import { miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import { expectNoMoneyJargon } from '$lib/timeline/test/jargon';
import { fundingName } from '$lib/sim-page/funding-view';
import { FUND_ASOF, fundingCalibration, policyWith } from '$lib/sim-page/test/funding';
import {
  APPROXIMATE,
  EXITED,
  FIX_ASOF,
  FUNDED_AFFORDABLE,
  FUNDED_PARTLY,
  NO_QUALITY,
  PHASE_ESTIMATED,
  REAL_ACTUAL,
  SIMULATED,
  SIMULATED_LOCAL,
  TIER0,
  TIER3,
  TIER4_MASSING,
  UNENRICHED,
  WITH_QUALITY
} from './fixtures/cards';
import { fixtureCalibration, tier3Calibration } from './fixtures/calibration';
import { dayFromUtc } from './time';
import { formatChance } from './format';
import ProjectCardPanel from './ProjectCardPanel.svelte';
import { SUMMARY_COPY, type SummaryState } from './summary-request';

const cal = fixtureCalibration();
const chance = chanceTable(cal);

const stageDay = (card: ProjectCard, stage: string) =>
  card.stages.find((s) => s.stage === stage)!.day;

type Props = ComponentProps<typeof ProjectCardPanel>;

const project = (card: ProjectCard): SummaryState => ({ kind: 'project', card });

async function setup(state: SummaryState, over: Partial<Props> = {}) {
  const onclose = vi.fn();
  const onsource = vi.fn();
  const props: Props = {
    state,
    day: FIX_ASOF,
    asOf: FIX_ASOF,
    calibration: { inFlight: cal, fresh: cal },
    chance: { inFlight: chance, fresh: chance },
    onclose,
    onsource,
    ...over
  };
  const view = await render(ProjectCardPanel, { props });
  return { onclose, onsource, view };
}

const text = (s: string | RegExp) => page.getByText(s);
const panel = () => page.getByRole('region').element() as HTMLElement;

afterEach(() => {
  document.documentElement.style.removeProperty('--map-controls-br-block-size');
});

describe('summary states', () => {
  it.each([
    ['loading', SUMMARY_COPY.loading],
    ['not-loaded', 'Project details are still loading for this area.'],
    ['none', 'No project on this parcel at this date.'],
    ['unavailable', 'Details unavailable']
  ] as const)('%s shows its copy', async (kind, copy) => {
    await page.viewport(1280, 800);
    await setup({ kind });
    await expect.element(text(copy)).toBeVisible();
    await expect.element(page.getByRole('button', { name: 'Close' })).toBeVisible();
  });

  it('renders nothing while idle', async () => {
    await setup({ kind: 'idle' });
    expect(document.querySelector('[role="region"]')).toBeNull();
  });

  it('says no project when the day is before the first stage', async () => {
    await setup(project(REAL_ACTUAL), { day: stageDay(REAL_ACTUAL, 'filed') - 400 });
    await expect.element(text('No project on this parcel at this date.')).toBeVisible();
  });
});

describe('card content', () => {
  it('is a region named by its heading', async () => {
    await setup(project(REAL_ACTUAL));
    const region = page.getByRole('region', { name: '1234 Mission St' });
    await expect.element(region).toBeVisible();
    await expect
      .element(page.getByRole('heading', { level: 2, name: '1234 Mission St' }))
      .toBeVisible();
  });

  it('badges a real and a simulated project', async () => {
    const real = await setup(project(REAL_ACTUAL));
    await expect.element(page.getByTestId('card-badge')).toMatchTextContent('Real project');
    await real.view.unmount();
    await setup(project(SIMULATED), { day: stageDay(SIMULATED, 'filed') + 10 });
    await expect.element(page.getByTestId('card-badge')).toMatchTextContent('Simulated project');
  });

  it('shows the in-stage status with months so far', async () => {
    await setup(project(REAL_ACTUAL), { day: stageDay(REAL_ACTUAL, 'construction') + 122 });
    await expect.element(text('Under construction, 4 months so far')).toBeVisible();
  });

  it('shows the completed status', async () => {
    const end = REAL_ACTUAL.end;
    if (end?.kind !== 'complete') throw new Error('REAL_ACTUAL must complete');
    await setup(project(REAL_ACTUAL), { day: end.day });
    await expect.element(text('Completed Nov 2027')).toBeVisible();
  });

  it('shows the stopped status', async () => {
    await setup(project(EXITED), { day: FIX_ASOF + 2000 });
    await expect
      .element(text('Stopped during In Planning review (withdrawn), Mar 2031'))
      .toBeVisible();
  });

  it('shows the simulated disclaimer on a simulated card only', async () => {
    const sim = await setup(project(SIMULATED), { day: stageDay(SIMULATED, 'filed') + 10 });
    await expect.element(text(SIMULATED_DISCLAIMER)).toBeVisible();
    await sim.view.unmount();
    await setup(project(REAL_ACTUAL));
    expect(document.body.textContent).not.toContain('Not a real proposal');
  });

  it('shows the massing notes', async () => {
    const approx = await setup(project(APPROXIMATE));
    await expect.element(text('Building shape approximate')).toBeVisible();
    await approx.view.unmount();
    const unenriched = await setup(project(UNENRICHED), { day: FIX_ASOF });
    await expect
      .element(text(/^Multi-phase project without published or estimated phases/))
      .toBeVisible();
    await unenriched.view.unmount();
    await setup(project({ ...REAL_ACTUAL, massing: 'none' }));
    await expect.element(text('Building not drawn; footprint only')).toBeVisible();
  });

  it('shows the pathway', async () => {
    await setup(project(REAL_ACTUAL));
    await expect
      .element(text('Discretionary review (Planning Commission or similar)'))
      .toBeVisible();
  });

  it('takes existing homes from the card and marks the assessor on a checked record', async () => {
    const marked = await setup(project(WITH_QUALITY));
    await expect.element(text(/replaces 0 existing homes \(assessor\*\)/)).toBeVisible();
    await marked.view.unmount();
    await setup(project(REAL_ACTUAL));
    await expect.element(text(/replaces 2 existing homes \(assessor\) /)).toBeVisible();
  });

  it('words the stories by tier', async () => {
    const t0 = await setup(project(TIER0));
    await expect.element(text(/ · 6 stories · /)).toBeVisible();
    await t0.view.unmount();
    const t3 = await setup(project(TIER3));
    await expect.element(text(/about 6 stories, from the project description/)).toBeVisible();
    await t3.view.unmount();
    await setup(project(TIER4_MASSING));
    await expect.element(text(/about 6 stories \(simulated\)/)).toBeVisible();
  });

  it('lists a later resize', async () => {
    const revised: ProjectCard = {
      ...SIMULATED,
      revisions: [
        { day: stageDay(SIMULATED, 'filed'), units: 24, stories: 6 },
        { day: stageDay(SIMULATED, 'entitled'), units: 30, stories: 8 }
      ]
    };
    await setup(project(revised), { day: stageDay(SIMULATED, 'entitled') + 1 });
    await expect.element(text(/^Resized: 24 → 30 homes, /)).toBeVisible();
  });

  it('shows no stage, end or resize after the scrubbed day (a step back within the month)', async () => {
    // The answer was for a later day; the scrubber has since stepped back before `entitled`.
    const revised: ProjectCard = {
      ...SIMULATED,
      revisions: [
        { day: stageDay(SIMULATED, 'filed'), units: 24, stories: 6 },
        { day: stageDay(SIMULATED, 'entitled'), units: 30, stories: 8 }
      ]
    };
    await setup(project(revised), { day: stageDay(SIMULATED, 'entitled') - 1 });
    await expect.element(text(/^In Planning review, /)).toBeVisible();
    const items = [...panel().querySelectorAll('ol li')].map((li) => li.textContent?.trim());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatch(/^Planning application filed · /);
    expect(panel().textContent).not.toContain('Completed');
    expect(panel().textContent).not.toContain('Resized');
  });

  it('renders two identical resize lines (keyed by index)', async () => {
    const day = stageDay(SIMULATED, 'filed');
    const twice: ProjectCard = {
      ...SIMULATED,
      revisions: [
        { day, units: 24, stories: 6 },
        { day: day + 40, units: 30, stories: 8 },
        { day: day + 40, units: 24, stories: 6 },
        { day: day + 40, units: 30, stories: 8 }
      ]
    };
    await setup(project(twice), { day: day + 70 });
    await expect.element(text(/^Resized: 30 → 24 homes, /)).toBeVisible();
    expect(page.getByText(/^Resized: 24 → 30 homes, /).elements()).toHaveLength(2);
  });
});

describe('source links', () => {
  it('builds hrefs from the record key, else the dataset table', async () => {
    const card: ProjectCard = {
      ...REAL_ACTUAL,
      sources: [
        ...REAL_ACTUAL.sources,
        { dataset: 'qvu5-m3a2', id: '2019-000123PRJ' },
        { dataset: 'zzzz-zzzz', id: 'X1' }
      ]
    };
    await setup(project(card));
    const href = (name: RegExp) => page.getByRole('link', { name }).element().getAttribute('href');
    expect(href(/^Development pipeline 2007\.0001PRX/)).toBe(
      'https://data.sf.gov/resource/6jgi-cpb4.json?case_no=2007.0001PRX'
    );
    expect(href(/^Building permit 201801010001/)).toBe(
      'https://data.sf.gov/resource/i98e-djp9.json?permit_number=201801010001'
    );
    expect(href(/^Planning project 2019-000123PRJ/)).toBe(
      'https://data.sf.gov/resource/qvu5-m3a2.json?record_id=2019-000123PRJ'
    );
    expect(href(/^zzzz-zzzz X1/)).toBe('https://data.sf.gov/d/zzzz-zzzz');
  });
});

describe('chance of finishing', () => {
  const day = stageDay(REAL_ACTUAL, 'construction') + 122;

  it('shows the chance from the table', async () => {
    await setup(project(REAL_ACTUAL), { day });
    const p = chance.discretionary.construction![4];
    expect(p).toBeGreaterThan(0);
    await expect.element(text(`Chance of finishing from here: ${formatChance(p)}`)).toBeVisible();
    await expect.element(text(CHANCE_EXPLANATION)).toBeVisible();
    expect(cardStatus(REAL_ACTUAL, day, { inFlight: chance, fresh: chance })?.chance).toBe(p);
  });

  it('shows no chance once complete or stopped', async () => {
    await setup(project(EXITED), { day: FIX_ASOF + 2000 });
    expect(document.body.textContent).not.toContain('Chance of finishing');
  });

  it('lists the main and tail entries and links each to its section', async () => {
    const { onsource } = await setup(project(REAL_ACTUAL), { day });
    const tr = cal.transitions.discretionary.construction!;
    await page.getByText('How is this estimated?').click();
    const main = page.getByRole('button', { name: new RegExp(tr.provenance.label.slice(0, 30)) });
    await expect.element(main).toBeVisible();
    const tail = page.getByRole('button', {
      name: new RegExp(tr.tailProvenance.label.replace(/[()]/g, '\\$&'))
    });
    await expect.element(tail).toBeVisible();
    await tail.click();
    expect(onsource).toHaveBeenCalledWith('src-transition-discretionary-construction');
  });

  it('starts a Local Program project with the Local Program entry', async () => {
    const { onsource } = await setup(project(SIMULATED_LOCAL), {
      day: stageDay(SIMULATED_LOCAL, 'permitFiled') + 1
    });
    await page.getByText('How is this estimated?').click();
    const items = [...document.querySelectorAll('details li button')] as HTMLButtonElement[];
    expect(items[0].textContent).toContain(cal.streamlinedForLocalProgram.label);
    items[0].click();
    expect(onsource).toHaveBeenCalledWith('src-local-program');
  });

  it('says the number is partly research-based when a listed transition is tier 3', async () => {
    const entitledDay = stageDay(REAL_ACTUAL, 'entitled') + 10;
    const plain = await setup(project(REAL_ACTUAL), { day: entitledDay });
    expect(document.body.textContent).not.toContain('research estimates');
    await plain.view.unmount();
    await setup(project(REAL_ACTUAL), {
      day: entitledDay,
      calibration: { inFlight: tier3Calibration(), fresh: cal }
    });
    await expect
      .element(text('This is partly based on research estimates, not San Francisco records.'))
      .toBeVisible();
  });

  it('a fresh card lists the new-project calibration provenance, an in-flight one the base', async () => {
    const day = stageDay(SIMULATED, 'entitled') + 10;
    const fresh = await setup(project(SIMULATED), {
      day,
      calibration: { inFlight: cal, fresh: tier3Calibration() }
    });
    await expect.element(text(/partly based on research estimates/)).toBeVisible();
    await fresh.view.unmount();
    await setup(project(SIMULATED), {
      day,
      calibration: { inFlight: tier3Calibration(), fresh: cal }
    });
    expect(document.body.textContent).not.toContain('research estimates');
  });

  it('is research-based for a pre-application card under the fixture calibration', async () => {
    const card: ProjectCard = {
      ...REAL_ACTUAL,
      stages: [{ stage: 'preApplication', day: FIX_ASOF - 10, actual: true }],
      end: null
    };
    await setup(project(card));
    await expect.element(text(/partly based on research estimates/)).toBeVisible();
  });
});

describe('data notes', () => {
  it('marks a checked record and lists the notes', async () => {
    await setup(project(WITH_QUALITY));
    await expect
      .element(page.getByRole('heading', { name: "* About this record's data" }))
      .toBeVisible();
    await expect
      .element(
        text('Dates taken from the Planning record on this lot (San Francisco project records)')
      )
      .toBeVisible();
    await expect
      .element(
        text(
          'A date outside 1970 to the snapshot day was treated as missing (Assumption, not data)'
        )
      )
      .toBeVisible();
    await expect.element(text(/ · Recorded\*$/).first()).toBeVisible();
  });

  it('shows none on an unchecked record', async () => {
    await setup(project(NO_QUALITY));
    expect(document.body.textContent).not.toContain("About this record's data");
    expect(document.body.textContent).not.toContain('Recorded*');
    await expect.element(text(/ · Recorded$/).first()).toBeVisible();
  });
});

describe('phase cards', () => {
  it('shows the phase line, master context and the This phase sub-heading', async () => {
    await setup(project(PHASE_ESTIMATED), { day: stageDay(PHASE_ESTIMATED, 'permitFiled') });
    await expect.element(text('Phase 3 of 12, Candlestick Point')).toBeVisible();
    const items = [...document.querySelectorAll('li')].map((li) => li.textContent?.trim());
    expect(items.some((t) => /^Master plan approved · .* · Recorded$/.test(t ?? ''))).toBe(true);
    const sub = page.getByRole('heading', { name: 'This phase' }).element();
    const permit = [...document.querySelectorAll('li')].find((li) =>
      li.textContent?.startsWith('Building permit filed')
    )!;
    expect(permit.textContent).toContain('Simulated (start estimated)');
    expect(sub.compareDocumentPosition(permit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const master = [...document.querySelectorAll('li')].find((li) =>
      li.textContent?.startsWith('Master plan approved')
    )!;
    expect(sub.compareDocumentPosition(master) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });
});

describe('closing', () => {
  it('closes from the button', async () => {
    const { onclose } = await setup(project(REAL_ACTUAL));
    await page.getByRole('button', { name: 'Close' }).click();
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape', async () => {
    const { onclose } = await setup(project(REAL_ACTUAL));
    await userEvent.keyboard('{Escape}');
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('ignores Escape while idle', async () => {
    const { onclose } = await setup({ kind: 'idle' });
    await userEvent.keyboard('{Escape}');
    expect(onclose).not.toHaveBeenCalled();
  });

  it('leaves Escape to an open modal dialog', async () => {
    const { onclose } = await setup(project(REAL_ACTUAL));
    const dialog = document.createElement('dialog');
    document.body.appendChild(dialog);
    dialog.showModal();
    await userEvent.keyboard('{Escape}');
    dialog.remove();
    expect(onclose).not.toHaveBeenCalled();
  });
});

describe('target sizes (spec §4.3)', () => {
  it('every control is at least 24x24 on every pointer, with no coarse-pointer variant', async () => {
    await page.viewport(1280, 800);
    await setup(project(REAL_ACTUAL), { day: stageDay(REAL_ACTUAL, 'construction') + 122 });
    await page.getByText('How is this estimated?').click();
    const controls = [
      ...document.querySelectorAll<HTMLElement>('section button, section summary, section a')
    ];
    // Close, the summary, the entry buttons and both source links.
    expect(controls.length).toBeGreaterThanOrEqual(6);
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      expect(r.height, el.outerHTML).toBeGreaterThanOrEqual(24);
      expect(r.width, el.outerHTML).toBeGreaterThanOrEqual(24);
      // One size on every pointer: the 24 px minimum, nothing larger on a coarse one.
      expect(el.className.split(/\s+/), el.outerHTML).toContain('min-h-6');
      expect(el.className, el.outerHTML).not.toMatch(/pointer-coarse:/);
    }
  });
});

describe('allowed by', () => {
  it('names the layer after the size line', async () => {
    await page.viewport(1280, 800);
    await setup(project(REAL_ACTUAL), { allowedBy: 'Near Muni Metro' });
    await expect
      .element(page.getByTestId('card-allowed-by'))
      .toMatchTextContent('Allowed by: Near Muni Metro');
  });

  it.each([[undefined], [null]])('shows no line when it is %s', async (allowedBy) => {
    await page.viewport(1280, 800);
    await setup(project(REAL_ACTUAL), { allowedBy });
    await expect.element(page.getByTestId('card-badge')).toBeVisible();
    expect(document.querySelector('[data-testid="card-allowed-by"]')).toBeNull();
  });
});

describe('placement beside the building', () => {
  it('from md takes the anchor as its top-left', async () => {
    await page.viewport(1024, 800);
    await setup(project(REAL_ACTUAL), { anchor: { left: 420, top: 96 } });
    const cs = getComputedStyle(panel());
    expect(cs.left).toBe('420px');
    expect(cs.top).toBe('96px');
    expect(cs.width).toBe('320px');
  });

  it('from md takes the anchor.maxHeight as its max height, else the room above the time bar', async () => {
    await page.viewport(1024, 800);
    const view = await setup(project(REAL_ACTUAL), {
      anchor: { left: 420, top: 96, maxHeight: 300 }
    });
    expect(panel().style.getPropertyValue('--card-max-h')).toBe('300px');
    expect(getComputedStyle(panel()).maxHeight).toBe('300px');
    expect(panel().getBoundingClientRect().height).toBeLessThanOrEqual(300);
    await view.view.unmount();
    await setup(project(REAL_ACTUAL), { anchor: { left: 420, top: 96 } });
    expect(panel().style.getPropertyValue('--card-max-h')).toBe('');
    // 100% of the map less 2rem (no scrubber here): the fixed spot's rule.
    expect(getComputedStyle(panel()).maxHeight).not.toBe('300px');
  });

  it('with no anchor sits top-left right of the dock, as before', async () => {
    await page.viewport(1024, 800);
    await setup(project(REAL_ACTUAL), { anchor: null });
    const cs = getComputedStyle(panel());
    expect(cs.top).toBe('16px');
    expect(cs.left).toBe('16px');
  });

  it('is the bottom sheet at 375 px whatever the anchor', async () => {
    await page.viewport(375, 700);
    document.documentElement.style.setProperty('--map-controls-br-block-size', '100px');
    await setup(project(REAL_ACTUAL), { anchor: { left: 420, top: 96 } });
    const cs = getComputedStyle(panel());
    expect(cs.left).toBe('16px');
    expect(cs.right).toBe('16px');
    expect(cs.bottom).toBe('108px');
  });

  it('reports its size for placement', async () => {
    await page.viewport(1024, 800);
    const sizes: { w: number; h: number }[] = [];
    await setup(project(REAL_ACTUAL), { onsize: (s) => sizes.push(s) });
    const r = panel().getBoundingClientRect();
    await vi.waitFor(() => expect(sizes.at(-1)).toEqual({ w: r.width, h: r.height }));
  });
});

describe('layout (spec §4.3)', () => {
  it('sits top-left at w-80 on a wide viewport', async () => {
    await page.viewport(1280, 800);
    await setup(project(REAL_ACTUAL));
    const cs = getComputedStyle(panel());
    expect(cs.position).toBe('absolute');
    expect(cs.top).toBe('16px');
    expect(cs.left).toBe('16px');
    expect(cs.width).toBe('320px');
  });

  it('is a bottom sheet clear of the map controls below 768 px', async () => {
    await page.viewport(375, 700);
    document.documentElement.style.setProperty('--map-controls-br-block-size', '100px');
    await setup(project(REAL_ACTUAL));
    const cs = getComputedStyle(panel());
    expect(cs.position).toBe('absolute');
    expect(cs.left).toBe('16px');
    expect(cs.right).toBe('16px');
    expect(cs.bottom).toBe('108px');
    // Half the map at most, and never more than the room above it (100px + 1rem here).
    expect(panel().getBoundingClientRect().height).toBeLessThanOrEqual(350);
    expect(cs.overflowY).toBe('auto');
  });

  it('below 768 px, with the map inset lifted (the dock sheet), never rises above the map', async () => {
    await page.viewport(375, 700);
    // The run's Results peek lifts the controls: 450 px leaves 234 px above the card's room.
    document.documentElement.style.setProperty('--map-controls-br-block-size', '450px');
    await setup(project(REAL_ACTUAL));
    const r = panel().getBoundingClientRect();
    expect(r.height).toBeLessThanOrEqual(700 - 450 - 16 + 1);
    expect(r.top).toBeGreaterThanOrEqual(0);
  });
});

describe("the card's funding line", () => {
  const fcal = fundingCalibration();
  const baseline = fcal.baselineFunding!;
  const during = { day: FIX_ASOF + 1200 };
  const bond = (id: string, label: string): Pool => ({
    id,
    kind: 'goBond',
    label,
    inflows: [{ kind: 'once', day: FUND_ASOF, dollars: 100_000_000 }],
    debt: { rate: 0.06, termYears: 20 },
    leverage: 1
  });
  const grant = (id: string, pool: string): Programme => ({
    id,
    label: `${id} stored label`,
    pool,
    reach: 'affordable',
    instrument: { kind: 'grant', share: 0.1 },
    from: FUND_ASOF,
    to: null,
    minHomes: 20,
    tiers: { veryLow: 0.52, low: 0.31, moderate: 0.17, aboveModerate: 0 }
  });
  const rounds = (() => {
    const m = miniRoundsModel();
    m.programmes = [
      { ...m.programmes[0], pool: 'federal', label: 'Bonds with 4% federal tax credits' }
    ];
    return m;
  })();
  /** What TimelineMode passes: the page's `fundingName` over the card's funding. */
  const fundedBy = (card: ProjectCard, f = policyWith({}).funding) =>
    fundingName(f, baseline, rounds)(cardFunding(card)!);
  const line = () => page.getByTestId('card-funded-by');
  const recorded: ProjectCard = {
    ...REAL_ACTUAL,
    kind: 'affordable',
    funding: { ...FUNDED_AFFORDABLE.funding!, standing: 'building' }
  };

  it('line text', async () => {
    await page.viewport(1280, 800);
    await setup(project(FUNDED_AFFORDABLE), {
      ...during,
      allowedBy: 'Near Muni Metro',
      fundedBy: fundedBy(FUNDED_AFFORDABLE),
      affordable: true
    });
    await expect
      .element(line())
      .toMatchTextContent('City-backed · state, Bonds with 4% federal tax credits · Awarded');
    // After the "Allowed by" line.
    const allowed = page.getByTestId('card-allowed-by').element();
    expect(allowed.compareDocumentPosition(line().element())).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it('a user programme on a baseline City pool names nothing', async () => {
    await page.viewport(1280, 800);
    const f = policyWith({ programmes: [grant('u-prog-1', 'city-gf')] }).funding;
    await setup(project(FUNDED_PARTLY), { ...during, fundedBy: fundedBy(FUNDED_PARTLY, f) });
    await expect.element(line()).toMatchTextContent(/^Sponsor's own · Awarded$/);
  });

  it("names are all shown, distinct, in the card's order", async () => {
    await page.viewport(1280, 800);
    const f = policyWith({
      pools: [bond('u-pool-1', 'Bond A'), bond('u-pool-2', 'Bond B'), bond('u-pool-3', 'Bond C')],
      programmes: [
        grant('u-prog-1', 'u-pool-1'),
        grant('u-prog-2', 'u-pool-2'),
        grant('u-prog-3', 'u-pool-3')
      ]
    }).funding;
    const card: ProjectCard = {
      ...FUNDED_AFFORDABLE,
      funding: {
        ...FUNDED_AFFORDABLE.funding!,
        programmes: ['u-prog-1', 'u-prog-2', 'city-tax-grant', 'u-prog-3', 'state-grant']
      }
    };
    await setup(project(card), { ...during, fundedBy: fundedBy(card, f) });
    await expect
      .element(line())
      .toMatchTextContent('City-backed · Bond A, Bond B, Bond C, state · Awarded');
  });

  it('the line ends at the standing', async () => {
    await page.viewport(1280, 800);
    const partly: ProjectCard = {
      ...FUNDED_AFFORDABLE,
      funding: { ...FUNDED_AFFORDABLE.funding!, programmes: ['state-grant'], standing: 'ready' }
    };
    const first = await setup(project(partly), { ...during, fundedBy: fundedBy(partly) });
    await expect.element(line()).toMatchTextContent(/^City-backed · state · Ready to apply$/);
    first.view.unmount();
    await setup(project(FUNDED_AFFORDABLE), {
      ...during,
      fundedBy: fundedBy(FUNDED_AFFORDABLE)
    });
    await expect.element(line()).toMatchTextContent(/ · Awarded$/);
  });

  it('a recorded affordable card shows the funding line', async () => {
    await page.viewport(1280, 800);
    await setup(project(recorded), { fundedBy: fundedBy(recorded) });
    await expect
      .element(line())
      .toMatchTextContent(
        'City-backed · state, Bonds with 4% federal tax credits · Funded earlier'
      );
  });

  it('the line has no old wording or money jargon and passes axe', async () => {
    await page.viewport(1280, 800);
    await setup(project(recorded), { fundedBy: fundedBy(recorded), affordable: true });
    await expect.element(line()).toBeVisible();
    const el = panel();
    expect(el.textContent).not.toMatch(/fully funded|partly funded|Funded by/i);
    expectNoMoneyJargon(line().element());
    const r = await axe.run(el, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
      }
    });
    expect(r.violations).toEqual([]);
  });

  it('100% affordable homes.', async () => {
    await page.viewport(1280, 800);
    const first = await setup(project(FUNDED_AFFORDABLE), {
      ...during,
      fundedBy: fundedBy(FUNDED_AFFORDABLE),
      affordable: true
    });
    const affordable = page.getByText('100% affordable homes.', { exact: true });
    await expect.element(affordable).toBeVisible();
    expect(line().element().compareDocumentPosition(affordable.element())).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    first.view.unmount();
    // A funded market start has no such line.
    await setup(project(FUNDED_PARTLY), { ...during, fundedBy: "Sponsor's own · Awarded" });
    await expect.element(line()).toBeVisible();
    expect(page.getByText('100% affordable homes.').elements()).toHaveLength(0);
  });

  it('no line without funding', async () => {
    await page.viewport(1280, 800);
    // A recorded card with no funding line to give, or a simulated one with none: no line.
    const first = await setup(project(REAL_ACTUAL), { fundedBy: null });
    await expect.element(page.getByTestId('card-badge')).toBeVisible();
    expect(document.querySelector('[data-testid="card-funded-by"]')).toBeNull();
    first.view.unmount();
    await setup(project(SIMULATED), { ...during, fundedBy: null });
    await expect.element(page.getByTestId('card-badge')).toBeVisible();
    expect(document.querySelector('[data-testid="card-funded-by"]')).toBeNull();
    expect(cardFunding(SIMULATED)).toBeNull();
    expect(cardFunding(REAL_ACTUAL)).toBeNull();
  });
});

describe('size changes', () => {
  const rec = (change: 'refiled' | 'resized', units: number, until: number) => ({
    units,
    stories: 5,
    until,
    change,
    source: { dataset: 'qvu5-m3a2', id: '2023-001234PRJ' }
  });
  const filed = stageDay(SIMULATED, 'filed');
  const resize = stageDay(SIMULATED, 'entitled');
  const bonusCard: ProjectCard = {
    ...SIMULATED,
    revisions: [
      { day: filed, units: 24, stories: 6 },
      { day: resize, units: 30, stories: 8 }
    ],
    bonus: { within: { units: 20, stories: 5 } }
  };
  const refiled: ProjectCard = {
    ...SIMULATED,
    revisions: [{ day: filed, units: 89, stories: 9 }],
    sizes: [rec('refiled', 40, dayFromUtc(2024, 1, 15)), rec('refiled', 62, dayFromUtc(2026, 8, 3))]
  };
  const lines = () =>
    [...panel().querySelectorAll('[data-testid="card-size-change"]')].map((e) =>
      e.textContent?.trim()
    );

  it('shows the bonus line above a resize line', async () => {
    await setup(project(bonusCard), { day: resize + 1 });
    await expect.element(text(/^Resized: 24 → 30 homes, /)).toBeVisible();
    const bonus = text(
      /^Upsized with the density bonus: 20 homes, 5 stories to 24 homes, 6 stories/
    );
    await expect.element(bonus).toBeVisible();
    expect(
      bonus.element().compareDocumentPosition(text(/^Resized: 24 → 30 homes, /).element())
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('shows two re-file links with the new-tab suffix', async () => {
    await setup(project(refiled), { day: resize + 1 });
    const a = page.getByRole('link', {
      name: 'Re-filed: 40 → 62 homes, Jan 2024 (opens in a new tab)'
    });
    const b = page.getByRole('link', {
      name: 'Re-filed: 62 → 89 homes, Aug 2026 (opens in a new tab)'
    });
    await expect.element(a).toBeVisible();
    await expect.element(b).toBeVisible();
    expect(a.element().getAttribute('target')).toBe('_blank');
    expect(a.element().getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.element().getAttribute('href')).toBe(
      'https://data.sf.gov/resource/qvu5-m3a2.json?record_id=2023-001234PRJ'
    );
  });

  it('shows the lines on a day before and a day after the resize', async () => {
    const first = await setup(project(bonusCard), { day: resize - 1 });
    await expect.element(page.getByTestId('card-size-change')).toBeVisible();
    expect(lines()).toHaveLength(1);
    first.view.unmount();
    await setup(project(bonusCard), { day: resize + 1 });
    await expect.element(page.getByTestId('card-size-change')).toBeVisible();
    expect(lines()).toHaveLength(1);
  });

  it('passes axe with every line', async () => {
    const all: ProjectCard = { ...refiled, bonus: { within: { units: 30, stories: 5 } } };
    await setup(project(all), { day: resize + 1 });
    await expect.element(page.getByTestId('card-size-change').first()).toBeVisible();
    expect(lines()).toHaveLength(3);
    const r = await axe.run(panel(), {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
      }
    });
    expect(r.violations).toEqual([]);
  });
});
