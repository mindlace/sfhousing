import { describe, expect, it } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { parseCalibration } from '$lib/timelapse/model';
import { DEFAULT_POLICY4 } from './policy4';
import { SIM_SERVER_CODEC4 } from './server-codec';
import {
  loadSimDoc4,
  openSimDoc4,
  parseSimDoc4,
  serializeSimDoc4,
  type OpenDataset,
  type SimDoc4
} from './sim-doc4';
import { outlookCalibration } from './test/outlooks';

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
  title: 'T',
  policy: DEFAULT_POLICY4
};
const GOLDEN_NO_WORLD =
  '{"datasetVersion":"fixture-0","kind":"sim","policy":{"kinds":{"money":[],"permitting":[],"zoning":[]},"schema":4},"schema":4,"title":"T"}';
const withRounds: SimDoc4 = { ...base, rounds: 'crunch-2021' };

describe('the rounds key on a schema 4 document', () => {
  it("a document without rounds is byte-identical to today's", () => {
    expect(serializeSimDoc4(base)).toBe(GOLDEN_NO_WORLD);
  });

  it('rounds round-trips through parse, load, open and serialize', () => {
    const text = serializeSimDoc4(withRounds);
    const parsed = parseSimDoc4(text, ds.asOf);
    expect(parsed.ok && parsed.value.rounds).toBe('crunch-2021');
    const loaded = loadSimDoc4(text);
    expect(loaded.ok && loaded.value.rounds).toBe('crunch-2021');
    const opened = openSimDoc4(text, ds);
    expect(opened.ok && opened.value.doc.rounds).toBe('crunch-2021');
    expect(parsed.ok && serializeSimDoc4(parsed.value)).toBe(text);
  });

  it('a bad rounds fails at /rounds', () => {
    const bad = JSON.stringify({ ...base, rounds: 'Bad' });
    const want = {
      ok: false,
      errors: [{ path: '/rounds', code: 'bad-field', message: expect.any(String) }]
    };
    expect([parseSimDoc4(bad, ds.asOf), loadSimDoc4(bad), openSimDoc4(bad, ds)]).toEqual([
      want,
      want,
      want
    ]);
  });

  it('the server codec keeps rounds on publish, rebase and retitle, and refuses a bad one', () => {
    const text = serializeSimDoc4(withRounds);
    const p = SIM_SERVER_CODEC4.parse(text);
    expect(p.ok && p.value.rounds).toBe('crunch-2021');
    if (!p.ok) return;
    const re = SIM_SERVER_CODEC4.rebase(p.value, 'fixture-1');
    expect(re.rounds).toBe('crunch-2021');
    expect(re.text).toContain('"rounds":"crunch-2021"');
    const ti = SIM_SERVER_CODEC4.withTitle(p.value, 'New');
    expect(ti.rounds).toBe('crunch-2021');
    expect(ti.text).toContain('"rounds":"crunch-2021"');
    const l = SIM_SERVER_CODEC4.load(text);
    expect(l.ok && l.value.rounds).toBe('crunch-2021');
    expect(SIM_SERVER_CODEC4.parse(JSON.stringify({ ...base, rounds: 'Bad' })).ok).toBe(false);
  });
});
