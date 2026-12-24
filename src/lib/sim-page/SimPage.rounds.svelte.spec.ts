/// <reference types="@vitest/browser-playwright" />
// SimPage and the round setting (money-page Task 1): the page holds the document's setting in the
// store and writes it back with the document. The real session and client run over a fake
// timeline worker; SimMap is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'svelte';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import '../../routes/layout.css';
import { parseManifest } from '$lib/data/manifest';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import { stub } from '$lib/fzp/test/sim-map-stub';
import { MemoryStorage } from '$lib/sharing/fixtures/memory-storage';
import type { TimelineHostResponse } from '$lib/sim/timeline-protocol';
import type { ScoreStatics } from '$lib/sim/world/score/types';
import type { Day } from '$lib/timelapse/time';
import { SIM_KEY4, serializeSimDoc4, type SimDoc4 } from '$lib/timeline/sim-doc4';
import {
  FakeTimelineWorker,
  compiledMsg,
  filledMsg
} from '$lib/timeline/test/fake-timeline-worker';
import { gameWith } from '$lib/timeline/test/game';
import { outlookCalibration } from '$lib/timeline/test/outlooks';
import { PLUS_NAME } from '$lib/timeline/test/plus';
import { statics as baseStatics } from '$lib/timeline/test/fixtures';
import { roundsCalibration } from '$lib/timeline/test/rounds';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import './debug';
import type SimPage from './SimPage.svelte';
import SimPageHost from './test/SimPageHost.svelte';

vi.mock('$lib/map/SimMap.svelte', () => import('$lib/fzp/test/FzpSimMapStub.svelte'));
const workers = vi.hoisted(() => [] as FakeTimelineWorker[]);
vi.mock('$lib/sim/client', async (orig) => {
  const { FakeTimelineWorker } = await import('$lib/timeline/test/fake-timeline-worker');
  return {
    ...(await orig<typeof import('$lib/sim/client')>()),
    spawnSimWorker: () => {
      const w = new FakeTimelineWorker();
      workers.push(w);
      return w;
    }
  };
});

const manifest = parseManifest(manifestJson);
const cal = outlookCalibration(roundsCalibration());
const asOf = cal.asOf;
const LAST = 23;
const { y, m } = utcParts(asOf);
const MONTHS: Day[] = Array.from({ length: LAST + 1 }, (_, i) => dayFromUtc(y, m + i, 1));
const STATICS: ScoreStatics = { ...baseStatics({ lastIndex: LAST }), asOf, months: MONTHS };

const bar = () => page.getByTestId('tl-outlook').getByRole('button');
const select = () => page.getByRole('combobox', { name: 'State and federal rounds' });
const w = () => workers[workers.length - 1];
const emit = (r: TimelineHostResponse) => w().emit(r);

const EMPTY: SimPolicy4 = { schema: 4, kinds: { zoning: [], permitting: [], money: [] } };
const doc4 = (rounds?: string): SimDoc4 => ({
  schema: 4,
  kind: 'sim',
  datasetVersion: 'fixture-0',
  policy: EMPTY,
  ...(rounds ? { rounds } : {})
});
function seeded(d: SimDoc4, mem = new MemoryStorage()): MemoryStorage {
  mem.setItem(SIM_KEY4, JSON.stringify({ v: 1, savedAt: 'x', plan: serializeSimDoc4(d) }));
  return mem;
}
const storedDoc = (mem: MemoryStorage) =>
  JSON.parse(JSON.parse(mem.getItem(SIM_KEY4)!).plan) as Record<string, unknown>;

type Over = Partial<ComponentProps<typeof SimPage>>;
async function opened(over: Over = {}) {
  render(SimPageHost, {
    props: {
      manifest,
      manifestError: false,
      calibration: cal,
      calibrationError: false,
      noScenario: false,
      datasetVersion: 'fixture-0',
      reload: async () => ({ manifest, calibration: cal }),
      ...over
    }
  });
  await expect.poll(() => w()?.lastOf('openTimeline')).toBeTruthy();
  const rev = w().lastOf('openTimeline')!.rev;
  emit(compiledMsg(rev, STATICS));
  emit(filledMsg(rev, 0, LAST + 1));
}

/** One policy edit (adds a zoning policy), so the autosave writes the document. */
async function editPolicy() {
  await page.getByRole('button', { name: PLUS_NAME.Zoning }).click();
  await page.getByRole('button', { name: 'Protect historic buildings' }).click();
  await expect.element(page.getByTestId('inspector')).toBeVisible();
}

beforeEach(async () => {
  workers.length = 0;
  stub.reset();
  vi.stubEnv('VITE_E2E', '1');
  await page.viewport(1280, 900);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('SimPage and the round setting', () => {
  it("a stored document's rounds survives the load and the autosave writes it back", async () => {
    const mem = seeded(doc4('crunch-2021'));
    await opened({ storage: () => mem });
    await editPolicy();
    await expect.poll(() => storedDoc(mem).rounds).toBe('crunch-2021');
  });

  it('a stored document with no rounds writes no key', async () => {
    const mem = seeded(doc4());
    await opened({ storage: () => mem });
    await editPolicy();
    await expect.poll(() => 'rounds' in storedDoc(mem)).toBe(false);
  });
});

describe('SimPage and the round setting control', () => {
  it('no game: choosing a setting sends one setPolicy with it, Undo one without', async () => {
    const mem = new MemoryStorage();
    await opened({ storage: () => mem });
    const before = w().all('setPolicy').length;
    await bar().click();
    await select().selectOptions('Crunch of 2021');
    await expect.poll(() => w().all('setPolicy').length).toBe(before + 1);
    expect(w().lastOf('setPolicy')!.rounds).toBe('crunch-2021');
    await expect.poll(() => storedDoc(mem).rounds).toBe('crunch-2021');
    await expect.element(bar()).toMatchTextContent('Controller, low growth · Crunch of 2021');
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.poll(() => w().all('setPolicy').length).toBe(before + 2);
    expect('rounds' in w().lastOf('setPolicy')!).toBe(false);
    await expect.poll(() => 'rounds' in storedDoc(mem)).toBe(false);
    await expect.element(bar()).toMatchTextContent(/^Controller, low growth$/);
  });

  it("a game's rounds: no select, no rounds in a message, the document keeps its own", async () => {
    const mem = seeded(doc4('crunch-2021'));
    await opened({
      storage: () => mem,
      game: gameWith({ phase: 'runs', round: 1 }, { storage: mem })
    });
    expect('rounds' in w().lastOf('openTimeline')!).toBe(false);
    await expect.element(bar()).toMatchTextContent(/^Controller, low growth$/);
    await bar().click();
    await expect.element(page.getByText('The world · whole window')).toBeVisible();
    expect(select().elements()).toHaveLength(0);
    expect(storedDoc(mem).rounds).toBe('crunch-2021');
  });

  it('/s/<id>: its own setting, read-only, and it runs on it', async () => {
    await opened({ mode: 'view', opened: { doc: doc4('crunch-2021'), notices: [] } });
    expect(w().lastOf('openTimeline')!.rounds).toBe('crunch-2021');
    await expect.element(bar()).toMatchTextContent('Controller, low growth · Crunch of 2021');
    await bar().click();
    await expect
      .element(page.getByText('Bond awards fall to a tenth of today’s odds.'))
      .toBeVisible();
    expect(select().elements()).toHaveLength(0);
  });
});
