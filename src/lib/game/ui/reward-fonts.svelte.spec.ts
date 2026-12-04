/// <reference types="@vitest/browser-playwright" />
// The card's two Barlow faces load before the box opens; a failed load never blocks it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import { loadRewardFonts, REWARD_FACES } from './reward-fonts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('loadRewardFonts', () => {
  it('loads both faces', async () => {
    await loadRewardFonts();
    for (const face of REWARD_FACES) expect(document.fonts.check(face), face).toBe(true);
  });

  it('resolves when a load rejects', async () => {
    const load = vi.spyOn(document.fonts, 'load').mockRejectedValue(new Error('network'));
    await expect(loadRewardFonts()).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(REWARD_FACES.length);
  });
});
