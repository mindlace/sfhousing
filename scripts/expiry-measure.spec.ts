// The expiry measurement (money-limited spec, sec-design-expiry-measure): its lines, its reading
// of a funded world, and one run of current law with expiry on and off.
import { describe, expect, it } from 'vitest';
import { miniFinance } from '../src/lib/sim/world/fixtures/mini-finance';
import { fundOf } from '../src/lib/sim/world/funding/columns';
import { fundedMini, moneyTimeline, runFunded } from '../src/lib/sim/world/funding/test/fixtures';
import { staticsOf } from '../src/lib/sim/world/statics';
import { DEFAULT_POLICY4 } from '../src/lib/timeline/policy4';
import { expiryLines, readingOf, runExpiry, type ExpiryReading } from './expiry-measure';

const FIXTURE = 'e2e/fixtures/data/fixture-0';
/** Enough for one fill of the fixture's window, twice; a test argument, not a wait. */
const RUN_MS = 600_000;

const reading = (n: number): ExpiryReading => ({
  completionsPerYear: n + 0.5,
  peakWaiting: n * 100,
  longestWaitMonths: n + 0.25,
  expiries: n
});

describe('expiryLines', () => {
  it('names the dataset, then one line per run with the four figures', () => {
    const lines = expiryLines({ datasetVersion: 'fixture-0', on: reading(3), off: reading(0) });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('Dataset fixture-0');
    expect(lines[1]).toMatch(/^Expiry on \(24 months\):/);
    expect(lines[2]).toMatch(/^Expiry off:/);
    expect(lines[1]).toContain('3.5');
    expect(lines[1]).toContain('300');
    expect(lines[1]).toContain('3.3');
    expect(lines[2]).toContain('0.5');
  });
});

describe('readingOf', () => {
  it('counts the expiries of a funded world whose affordable homes all wait', () => {
    const { asOf } = fundedMini();
    const fin = miniFinance(asOf);
    const input = fundedMini({
      ...fin,
      off: [...fin.off, { pool: 'federal', from: asOf, to: null }]
    });
    const statics = staticsOf(input);
    const months = 40;
    const { world } = runFunded(statics, moneyTimeline(input, DEFAULT_POLICY4), 3, months);
    const r = readingOf(world, months);
    expect(r.expiries).toBe(fundOf(world).line.expiries);
    expect(r.expiries).toBeGreaterThan(0);
    expect(Number.isFinite(r.completionsPerYear)).toBe(true);
    expect(r.peakWaiting).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(r.longestWaitMonths)).toBe(true);
  });
});

describe('runExpiry', () => {
  it(
    'runs current law on the fixture with expiry on and off',
    async () => {
      const r = await runExpiry(FIXTURE);
      expect(r.datasetVersion).toBe('fixture-0');
      expect(r.off.expiries).toBe(0);
      for (const x of [r.on, r.off]) {
        for (const v of Object.values(x)) expect(Number.isFinite(v)).toBe(true);
      }
    },
    RUN_MS
  );
});
