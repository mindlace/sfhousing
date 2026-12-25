/// <reference types="@vitest/browser-playwright" />
// SimPage and the world setting (outlook-ui Task 8): the page holds the document's outlook in the
// store, saves it with the document, runs it where the game allows, and restores the previous one
// when the worker rejects a change. The real TimelineMode, session and client run over a fake
// timeline worker; SimMap is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'svelte';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import '../../routes/layout.css';
import { parseManifest } from '$lib/data/manifest';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { formatShortMonthYear } from '$lib/fzp/format';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import { stub } from '$lib/fzp/test/sim-map-stub';
import { MemoryStorage } from '$lib/sharing/fixtures/memory-storage';
import type { TimelineHostResponse } from '$lib/sim/timeline-protocol';
import { monthFirstDay } from '$lib/sim/world/months';
import type { ScoreStatics } from '$lib/sim/world/score/types';
import type { Day } from '$lib/timelapse/time';
import { SIM_KEY4, serializeSimDoc4, type SimDoc4 } from '$lib/timeline/sim-doc4';
import {
  FakeTimelineWorker,
  compiledMsg,
  errorMsg,
  filledMsg,
  refillMsg
} from '$lib/timeline/test/fake-timeline-worker';
import { statics as baseStatics } from '$lib/timeline/test/fixtures';
import { gameWith } from '$lib/timeline/test/game';
import { outlookCalibration } from '$lib/timeline/test/outlooks';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { WorldSetting } from '$lib/timeline/world-setting';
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
const cal = outlookCalibration(fixtureCalibration());
const asOf = cal.asOf;
const LAST = 23;
const { y, m } = utcParts(asOf);
const MONTHS: Day[] = Array.from({ length: LAST + 1 }, (_, i) => dayFromUtc(y, m + i, 1));
const STATICS: ScoreStatics = { ...baseStatics({ lastIndex: LAST }), asOf, months: MONTHS };

const named = (outlook: string): WorldSetting => ({ kind: 'named', outlook });
const w = () => workers[workers.length - 1];
const emit = (r: TimelineHostResponse) => w().emit(r);

const EMPTY: SimPolicy4 = { schema: 4, kinds: { zoning: [], permitting: [], money: [] } };
const doc4 = (world?: WorldSetting): SimDoc4 => ({
  schema: 4,
  kind: 'sim',
  datasetVersion: 'fixture-0',
  policy: EMPTY,
  ...(world ? { world } : {})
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

const bar = () => page.getByTestId('tl-outlook').getByRole('button');
const select = () => page.getByRole('combobox', { name: 'Outlook' });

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

describe('SimPage and the outlook', () => {
  it('no game: choosing an outlook sends one setPolicy with it; Undo sends one without', async () => {
    const mem = new MemoryStorage();
    await opened({ storage: () => mem });
    const before = w().all('setPolicy').length;
    await bar().click();
    await select().selectOptions('Tariffs end');
    await expect.poll(() => w().all('setPolicy').length).toBe(before + 1);
    expect(w().lastOf('setPolicy')!.world).toEqual(named('tariffs-end'));
    await expect.poll(() => storedDoc(mem).world).toEqual(named('tariffs-end'));
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.poll(() => w().all('setPolicy').length).toBe(before + 2);
    expect('world' in w().lastOf('setPolicy')!).toBe(false);
    await expect.poll(() => 'world' in storedDoc(mem)).toBe(false);
  });

  it('the open game, every round unlocked, is editable', async () => {
    const mem = new MemoryStorage();
    await opened({
      storage: () => mem,
      game: gameWith({ phase: 'runs', finished: true }, { storage: mem })
    });
    await bar().click();
    await expect.element(select()).toBeVisible();
  });

  it("a game's rounds: no select, no world in any message, the document keeps its own", async () => {
    const mem = seeded(doc4(named('tariffs-end')));
    await opened({
      storage: () => mem,
      game: gameWith({ phase: 'runs', round: 1 }, { storage: mem })
    });
    expect('world' in w().lastOf('openTimeline')!).toBe(false);
    await expect.element(bar()).toMatchTextContent('Controller, low growth');
    await bar().click();
    expect(select().elements()).toHaveLength(0);
    expect(storedDoc(mem).world).toEqual(named('tariffs-end'));
  });

  it("a game's rounds: a change the worker rejects is undone and the document keeps its outlook", async () => {
    const mem = seeded(doc4(named('tariffs-end')));
    await opened({
      storage: () => mem,
      game: gameWith({ phase: 'runs', round: 1, editable: ['housing-bond'] }, { storage: mem })
    });
    // The game's offered policies are added after the open: answer that edit, then switch one on.
    let asked = 0;
    const answer = () => {
      for (const q of w().all('resolveBrush').slice(asked)) {
        emit({
          type: 'brushLots',
          reqId: q.reqId,
          result: { ok: true, lots: [], points: new Float64Array() }
        });
        asked++;
      }
      return w().lastOf('setPolicy')?.rev;
    };
    await expect.poll(answer).toBe(2);
    emit(compiledMsg(2, STATICS));
    emit(refillMsg(2, 0));
    emit(filledMsg(2, 0, LAST + 1));
    const kind = page.getByTestId('tl-kind-money');
    const toggle = kind.getByRole('button', { name: /^Public money/ });
    if ((await toggle.element().getAttribute('aria-expanded')) === 'false') await toggle.click();
    await kind.getByTestId('tl-policy').getByRole('switch').click();
    await expect.poll(answer).toBe(3);
    emit(errorMsg(3, 'bad-request'));
    await expect.element(page.getByTestId('tl-alerts')).toBeVisible();
    // The undone edit is saved, still with the document's outlook.
    await expect.poll(() => storedDoc(mem).policy).not.toEqual(EMPTY);
    expect(storedDoc(mem).world).toEqual(named('tariffs-end'));
  });

  it('/s/<id>: its own outlook, read-only, and it runs on it', async () => {
    await opened({
      mode: 'view',
      opened: { doc: doc4(named('tariffs-end')), notices: [] }
    });
    expect(w().lastOf('openTimeline')!.world).toEqual(named('tariffs-end'));
    await bar().click();
    const month = formatShortMonthYear(monthFirstDay(asOf, 15));
    await expect.element(page.getByText(`Materials 6% lower from ${month}`)).toBeVisible();
    expect(select().elements()).toHaveLength(0);
  });

  it('a bad-request on world restores the previous setting', async () => {
    await opened();
    await bar().click();
    await select().selectOptions('Tariffs end');
    await expect.poll(() => w().lastOf('setPolicy')?.world).toEqual(named('tariffs-end'));
    emit(errorMsg(w().lastOf('setPolicy')!.rev, 'bad-request'));
    await expect.element(bar()).toMatchTextContent('Controller, low growth');
    await expect.element(select()).toHaveValue('controller-low');
  });
});
