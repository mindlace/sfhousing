// TimelineMode and the round setting: the open and every setPolicy carry the setting that runs; a
// change of it is an edit (paused, stale).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import { parseManifest, type Manifest } from '$lib/data/manifest';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import { stub } from '$lib/fzp/test/sim-map-stub';
import type { ScoreStatics } from '$lib/sim/world/score/types';
import type { Day } from '$lib/timelapse/time';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import { DEFAULT_POLICY4 } from './policy4';
import type { Lots } from './session.svelte';
import { FakeTimelineWorker, compiledMsg, filledMsg, refillMsg } from './test/fake-timeline-worker';
import { statics as baseStatics } from './test/fixtures';
import { roundsCalibration } from './test/rounds';
import TimelineModeHost from './test/TimelineModeHost.svelte';

vi.mock('$lib/map/SimMap.svelte', () => import('$lib/fzp/test/FzpSimMapStub.svelte'));

const manifest: Manifest = parseManifest(manifestJson);
const cal = roundsCalibration();
const asOf = cal.asOf;
const LAST = 23;
const { y, m } = utcParts(asOf);
const MONTHS: Day[] = Array.from({ length: LAST + 1 }, (_, i) => dayFromUtc(y, m + i, 1));
const STATICS: ScoreStatics = { ...baseStatics({ lastIndex: LAST }), asOf, months: MONTHS };

let workers: FakeTimelineWorker[];
const worker = () => workers[workers.length - 1];
const debug = () => window.__sfhFzp!;

function setup(over: { initialRounds?: string } = {}) {
  const ctl: { setRounds?: (r: string | undefined) => void } = {};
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
      ...(over.initialRounds ? { initialRounds: over.initialRounds } : {}),
      ctl,
      statusMs: 0,
      fetchPlaces: async () => null
    }
  });
  return { setRounds: (r: string | undefined) => ctl.setRounds!(r) };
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

describe('TimelineMode and the round setting', () => {
  it('opens with the setting on openTimeline', async () => {
    setup({ initialRounds: 'crunch-2021' });
    await expect.poll(() => worker()?.lastOf('openTimeline')).toBeTruthy();
    expect(worker().lastOf('openTimeline')!.rounds).toBe('crunch-2021');
  });

  it('opens with no rounds key when the document has none', async () => {
    setup();
    await expect.poll(() => worker()?.lastOf('openTimeline')).toBeTruthy();
    expect('rounds' in worker().lastOf('openTimeline')!).toBe(false);
  });

  it('a new setting is one setPolicy carrying it and pauses; the default sends no key', async () => {
    const s = setup();
    await expect.poll(() => worker()?.lastOf('openTimeline')).toBeTruthy();
    const open = worker().lastOf('openTimeline')!;
    worker().emit(compiledMsg(open.rev, STATICS));
    worker().emit(filledMsg(open.rev, 0, LAST + 1));
    await expect.element(page.getByTestId('tl-play')).toBeEnabled();
    await page.getByTestId('tl-play').click();
    await expect.poll(() => debug().playing).toBe(true);
    s.setRounds('crunch-2021');
    await expect.poll(() => worker().all('setPolicy').length).toBe(1);
    expect(worker().lastOf('setPolicy')!.rounds).toBe('crunch-2021');
    expect(debug().playing).toBe(false);
    const sent = worker().lastOf('setPolicy')!;
    worker().emit(refillMsg(sent.rev, 0));
    worker().emit(filledMsg(sent.rev, 0, LAST + 1));
    s.setRounds(undefined);
    await expect.poll(() => worker().all('setPolicy').length).toBe(2);
    expect('rounds' in worker().lastOf('setPolicy')!).toBe(false);
  });
});
