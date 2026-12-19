// The parity benches' screenshot comparison (e2e/bench/mesh-parity.bench.ts, sim-parity.bench.ts):
// `parityStats` (src/lib/map/mesh/test/parity.ts) runs in the page on the decoded screenshots.
import type { Page } from '@playwright/test';
import { parityStats } from '../../src/lib/map/mesh/test/parity';

type Win = Window & { parityStats?: typeof parityStats };

/**
 * Puts `parityStats` on the page's window. It is self-contained, so its source runs in the page:
 * an evaluated string, not a script tag, which the page's CSP blocks.
 */
export async function injectParityStats(page: Page): Promise<void> {
  await page.evaluate(`window.parityStats = ${parityStats.toString()};`);
}

/**
 * `parityStats(a, b, ground)` over three PNG screenshots of the same canvas, decoded in the page
 * (`injectParityStats` first).
 */
export function parityOf(
  page: Page,
  a: Buffer,
  b: Buffer,
  ground: Buffer
): Promise<{ meanPct: number; buildingPx: number }> {
  return page.evaluate(
    async (pngs) => {
      const pixels = async (b64: string) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [pa, pb, pg] = await Promise.all(pngs.map(pixels));
      return (window as Win).parityStats!(pa, pb, pg);
    },
    [a, b, ground].map((png) => png.toString('base64'))
  );
}
