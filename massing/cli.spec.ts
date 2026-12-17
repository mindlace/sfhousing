import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './cli';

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
});
