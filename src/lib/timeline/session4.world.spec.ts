import { describe, expect, it } from 'vitest';
import { parseCalibration } from '$lib/timelapse/model';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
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
import type { WorldSetting } from './world-setting';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const ds: OpenDataset = {
  asOf: FIXTURE_AS_OF,
  calibration: outlookCalibration({
    ...miniCal,
    market: miniMarket(),
    baselineFunding: baselineFixture().baselineFunding
  })
};
const base: SimDoc4 = {
  schema: 4,
  kind: 'sim',
  datasetVersion: 'fixture-0',
  policy: DEFAULT_POLICY4
};
const named = (outlook: string): WorldSetting => ({ kind: 'named', outlook });
const record = (plan: string) => JSON.stringify({ v: 1, savedAt: 'x', plan });

describe('opening a document reconciles its world', () => {
  it('drops a named outlook the dataset lacks, with one notice', () => {
    const r = openShared(serializeSimDoc4({ ...base, world: named('gone') }), ds);
    expect(r.ok && 'world' in r.doc).toBe(false);
    expect(r.ok && r.notices).toContainEqual({
      id: 'outlook-reset',
      text: 'Outlook reset: gone',
      tone: 'info'
    });
  });

  it('keeps a setting the dataset has, with no notice', () => {
    const kept = openShared(serializeSimDoc4({ ...base, world: named('tariffs-end') }), ds);
    expect(kept.ok && kept.doc.world).toEqual(named('tariffs-end'));
    expect(kept.ok && kept.notices.map((n) => n.id)).not.toContain('outlook-reset');
  });

  it('restores an autosave the same way, between moved dates and upgraded', () => {
    const mem = new MemoryStorage();
    mem.setItem(SIM_KEY4, record(serializeSimDoc4({ ...base, world: named('gone') })));
    const autosave = new Autosave<SimDoc4>({
      currentVersion: 'fixture-0',
      codec: createSimCodec4(ds),
      storage: () => mem
    });
    const { doc, notices } = restoreSim4(mem, autosave, ds);
    expect('world' in doc).toBe(false);
    expect(notices).toEqual([{ id: 'outlook-reset', text: 'Outlook reset: gone', tone: 'info' }]);
  });

  it('puts the notice before upgraded', () => {
    const r = openShared(serializeSimDoc4({ ...base, world: named('gone') }), ds, 3);
    expect(r.ok && r.notices.map((n) => n.id)).toEqual(['outlook-reset', 'upgraded']);
  });
});
