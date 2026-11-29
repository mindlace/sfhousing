import { describe, expect, it } from 'vitest';
import { parseCalibration } from '$lib/timelapse/model';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import { Autosave } from '$lib/sharing/autosave.svelte';
import { MemoryStorage } from '$lib/sharing/fixtures/memory-storage';
import { DEFAULT_POLICY4 } from './policy4';
import { openShared, restoreSim4 } from './session4';
import {
  SIM_KEY4,
  createSimCodec4,
  serializeSimDoc4,
  type OpenDataset,
  type SimDoc4
} from './sim-doc4';
import { outlookCalibration } from './test/outlooks';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const withData = (rounds: boolean): OpenDataset => ({
  asOf: FIXTURE_AS_OF,
  calibration: outlookCalibration({
    ...miniCal,
    market: miniMarket(),
    baselineFunding: baselineFixture().baselineFunding,
    ...(rounds ? { rounds: miniRoundsModel() } : {})
  })
});
const ds = withData(true);
const dsNoRounds = withData(false);
const base: SimDoc4 = {
  schema: 4,
  kind: 'sim',
  datasetVersion: 'fixture-0',
  policy: DEFAULT_POLICY4
};
const record = (plan: string) => JSON.stringify({ v: 1, savedAt: 'x', plan });

describe('opening a document reconciles its round setting', () => {
  it('drops a setting the data lacks, with one notice', () => {
    const r = openShared(serializeSimDoc4({ ...base, rounds: 'gone' }), ds);
    expect(r.ok).toBe(true);
    expect(r.ok && 'rounds' in r.doc).toBe(false);
    expect(r.ok && r.notices).toContainEqual({
      id: 'rounds-reset',
      text: 'Rounds reset: this data has no such setting.',
      tone: 'info'
    });
  });

  it('keeps a setting the data has, with no notice', () => {
    const r = openShared(serializeSimDoc4({ ...base, rounds: 'crunch-2021' }), ds);
    expect(r.ok && r.doc.rounds).toBe('crunch-2021');
    expect(r.ok && r.notices.map((n) => n.id)).not.toContain('rounds-reset');
  });

  it('on data with no rounds the key goes quietly', () => {
    const r = openShared(serializeSimDoc4({ ...base, rounds: 'crunch-2021' }), dsNoRounds);
    expect(r.ok && 'rounds' in r.doc).toBe(false);
    expect(r.ok && r.notices).toEqual([]);
  });

  it('a dropped setting is reported once', () => {
    const first = openShared(serializeSimDoc4({ ...base, rounds: 'gone' }), ds);
    const again = first.ok && openShared(serializeSimDoc4(first.doc), ds);
    expect(again && again.ok && again.notices).toEqual([]);
  });

  it('restores an autosave the same way, after outlook-reset and before upgraded', () => {
    const mem = new MemoryStorage();
    const doc: SimDoc4 = { ...base, world: { kind: 'named', outlook: 'gone' }, rounds: 'gone' };
    mem.setItem(SIM_KEY4, record(serializeSimDoc4(doc)));
    const autosave = new Autosave<SimDoc4>({
      currentVersion: 'fixture-0',
      codec: createSimCodec4(ds),
      storage: () => mem
    });
    const { doc: out, notices } = restoreSim4(mem, autosave, ds);
    expect('rounds' in out).toBe(false);
    expect(notices.map((n) => n.id)).toEqual(['outlook-reset', 'rounds-reset']);
    const up = openShared(serializeSimDoc4({ ...base, rounds: 'gone' }), ds, 3);
    expect(up.ok && up.notices.map((n) => n.id)).toEqual(['rounds-reset', 'upgraded']);
  });
});
