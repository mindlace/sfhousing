// TimelineMode and the world setting (K3; spec §The session): the open and every setPolicy carry
// the world that runs; a change of it is an edit (paused, stale) and a rejected one is undone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import { parseManifest, type Manifest } from '$lib/data/manifest';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import { stub } from '$lib/fzp/test/sim-map-stub';
import type { ScoreStatics } from '$lib/sim/world/score/types';
import type { Day } from '$lib/timelapse/time';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import { DEFAULT_POLICY4, type SimPolicy4 } from './policy4';
import type { Lots } from './session.svelte';
import { FakeTimelineWorker, compiledMsg, errorMsg, filledMsg } from './test/fake-timeline-worker';
import { statics as baseStatics } from './test/fixtures';
import { outlookCalibration } from './test/outlooks';
import TimelineModeHost from './test/TimelineModeHost.svelte';
import type { WorldSetting } from './world-setting';

vi.mock('$lib/map/SimMap.svelte', () => import('$lib/fzp/test/FzpSimMapStub.svelte'));

const manifest: Manifest = parseManifest(manifestJson);
const cal = outlookCalibration(fixtureCalibration());
const asOf = cal.asOf;
const LAST = 23;
const { y, m } = utcParts(asOf);
const MONTHS: Day[] = Array.from({ length: LAST + 1 }, (_, i) => dayFromUtc(y, m + i, 1));
const STATICS: ScoreStatics = { ...baseStatics({ lastIndex: LAST }), asOf, months: MONTHS };

const w1: WorldSetting = { kind: 'named', outlook: 'tariffs-end' };
const w2: WorldSetting = { kind: 'named', outlook: 'controller-high' };

let workers: FakeTimelineWorker[];
const worker = () => workers[workers.length - 1];
const debug = () => window.__sfhFzp!;
const outlookBar = () => page.getByTestId('tl-outlook').getByRole('button');

function setup(
  over: {
    initialWorld?: WorldSetting;
    onundoto?: (p: SimPolicy4, w: WorldSetting | undefined) => void;
  } = {}
) {
  const ctl: { setWorld?: (w: WorldSetting | undefined) => void } = {};
  render(TimelineModeHost, {
    props: {
      manifest,
      manifestError: false,
      calibration: cal,
      calibrationError: false,
      noScenario: false,
      datasetVersion: 'fixture-0',
      reload: async () => ({ manifest, calibration: cal }),
      createWorker: () => {
        const f = new FakeTimelineWorker();
        workers.push(f);
        return f;
      },
      initialPolicy: DEFAULT_POLICY4,
      initialLots: {} as Lots,
      ...(over.initialWorld ? { initialWorld: over.initialWorld } : {}),
      ...(over.onundoto ? { onundoto: over.onundoto } : {}),
      ctl,
      statusMs: 0,
      fetchPlaces: async () => null
    }
  });
  return { setWorld: (w: WorldSetting | undefined) => ctl.setWorld!(w) };
}

beforeEach(async () => {
  workers = [];
  stub.reset();
  vi.stubEnv('VITE_E2E', '1');
  await page.viewport(1280, 900);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('TimelineMode and the world setting', () => {
  it('opens with the world and the Outlook bar reads it', async () => {
    setup({ initialWorld: w1 });
    await expect.poll(() => workers.length).toBe(1);
    await expect.poll(() => worker().lastOf('openTimeline')).toBeTruthy();
    expect(worker().lastOf('openTimeline')!.world).toEqual(w1);
    await expect.element(outlookBar()).toHaveTextContent('Tariffs end');
  });

  it('opens with no world key when the document has none', async () => {
    setup();
    await expect.poll(() => workers.length).toBe(1);
    await expect.poll(() => worker().lastOf('openTimeline')).toBeTruthy();
    expect('world' in worker().lastOf('openTimeline')!).toBe(false);
  });

  it('a new world is one setPolicy and pauses; a rejected one is undone', async () => {
    const onundoto = vi.fn<(p: SimPolicy4, w: WorldSetting | undefined) => void>();
    const s = setup({ initialWorld: w1, onundoto });
    await expect.poll(() => worker()?.lastOf('openTimeline')).toBeTruthy();
    const open = worker().lastOf('openTimeline')!;
    worker().emit(compiledMsg(open.rev, STATICS));
    worker().emit(filledMsg(open.rev, 0, LAST + 1));
    await expect.element(page.getByTestId('tl-play')).toBeEnabled();
    await page.getByTestId('tl-play').click();
    await expect.poll(() => debug().playing).toBe(true);
    const before = worker().all('setPolicy').length;
    s.setWorld(w2);
    await expect.poll(() => worker().all('setPolicy').length).toBe(before + 1);
    const sent = worker().lastOf('setPolicy')!;
    expect(sent.world).toEqual(w2);
    expect(sent.policy).toEqual(open.policy);
    expect(debug().playing).toBe(false);
    await expect.element(outlookBar()).toHaveTextContent('Controller, high growth');
    worker().emit(errorMsg(sent.rev, 'bad-request'));
    await expect.poll(() => onundoto.mock.calls.length).toBe(1);
    expect(onundoto).toHaveBeenCalledWith(open.policy, w1);
    // Exactly one setPolicy for the change.
    expect(worker().all('setPolicy')).toHaveLength(before + 1);
  });
});
