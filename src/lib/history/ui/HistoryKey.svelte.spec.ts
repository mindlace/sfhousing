/// <reference types="@vitest/browser-playwright" />
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../../routes/layout.css';
import { KEY_COUNTING, KEY_ROWS, KEY_SWATCH } from '../copy';
import { COUNTING_URL } from './HistoryKey.svelte';
import KeyHost from './test/KeyHost.svelte';

describe('HistoryKey', () => {
  it('the key names every look with its swatch', async () => {
    await page.viewport(1280, 800);
    await render(KeyHost);
    await expect.element(page.getByTestId('map-key-panel')).toBeVisible();
    const rows = [...document.querySelectorAll<HTMLElement>('[data-key-row]')];
    // The words of each row (the tag's swatch draws "+4" in its pill, hidden from readers).
    expect(
      rows.map((r) => r.querySelector('span:not([aria-hidden] *):not([aria-hidden])')?.textContent)
    ).toEqual(KEY_ROWS.map((r) => r.label));
    expect(KEY_ROWS.map((r) => r.label)).toEqual([
      'Planning review',
      'Approved',
      'Permit issued',
      'Building',
      'Stalled',
      'Completed',
      'Stopped',
      'Before',
      'Demolition permitted',
      'Cleared',
      'Alteration',
      'Building on a shared lot'
    ]);
    for (const row of rows) {
      const swatch = row.querySelector<HTMLElement>('[data-swatch]')!;
      const want = KEY_SWATCH[row.dataset.keyRow!];
      expect(swatch.dataset.swatch, row.dataset.keyRow).toBe(want.kind);
      expect(swatch.getAttribute('aria-hidden')).toBe('true');
      // The swatch is drawn: it has a size and a colour from its tokens.
      const box = swatch.getBoundingClientRect();
      expect(box.width, row.dataset.keyRow).toBeGreaterThan(0);
      expect(box.height, row.dataset.keyRow).toBeGreaterThan(0);
    }
    // Every look of the map's own tokens is set on the key, light at rest.
    const style = getComputedStyle(document.querySelector('.sfh-map-key')!);
    for (const token of ['look-before', 'look-tape', 'look-sand', 'look-stalled', 'look-shared'])
      expect(style.getPropertyValue(`--map-${token}`).trim(), token).not.toBe('');
    const link = page.getByRole('link', { name: KEY_COUNTING });
    await expect.element(link).toHaveAttribute('href', COUNTING_URL);
    await expect.element(link).toHaveAttribute('target', '_blank');
    await expect.element(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
