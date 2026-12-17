import { afterEach, describe, expect, it, vi } from 'vitest';
import { CannotRun } from './lib/cannot-run';

vi.mock('./population/build', () => ({
  buildPopulation: vi.fn(async () => {
    throw new CannotRun(
      'datasf-parcels: missing raw file\nrun npm run pipeline -- fetch --restore'
    );
  }),
  writeSample: vi.fn()
}));

const { main } = await import('./cli');

describe('the massing judge command line', () => {
  afterEach(() => vi.restoreAllMocks());

  it('exits 2 with the usage for an unknown command', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['nope'])).toBe(2);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    for (const command of ['build', 'score', 'pairs', 'proof', 'imagery']) {
      expect(text).toContain(command);
    }
  });

  it('exits 2 with the message when a command cannot run', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['build'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('fetch --restore');
  });

  it('exits 2 on a flag build does not know', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['build', '--fast'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('--fast');
  });

  it('exits 2 on a strategy or a check it does not know', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['score', 'nope'])).toBe(2);
    expect(await main(['score', '--seed', '-1'])).toBe(2);
    expect(await main(['proof', '--checks', '1,5'])).toBe(2);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).toContain('unknown strategy: nope');
    expect(text).toContain('no check 5');
  });

  it('exits 2 when --checks has no value', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['proof', '--checks'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('--checks needs a value');
  });
});
