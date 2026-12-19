import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type HtmlRenderer = (
  html: string,
  size: { widthPx: number; heightPx: number }
) => Promise<Uint8Array>;

/** The size of a picture unless a caller gives another. */
export const PICTURE_SIZE = { widthPx: 1600, heightPx: 800 };

/** Chromium through playwright, one page reused; close() when done. */
export async function chromiumRenderer(): Promise<{
  render: HtmlRenderer;
  close(): Promise<void>;
}> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  return {
    render: async (html, size) => {
      await page.setViewportSize({ width: size.widthPx, height: size.heightPx });
      await page.setContent(html, { waitUntil: 'load' });
      return new Uint8Array(await page.screenshot({ type: 'png' }));
    },
    close: () => browser.close()
  };
}

/** '<name>.png' per item in `dir`, made if missing; the paths in order. */
export async function writePictures(
  items: readonly { name: string; html: string }[],
  dir: string,
  render: HtmlRenderer,
  size: { widthPx: number; heightPx: number } = PICTURE_SIZE
): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const paths: string[] = [];
  for (const item of items) {
    const path = join(dir, `${item.name}.png`);
    writeFileSync(path, await render(item.html, size));
    paths.push(path);
  }
  return paths;
}
