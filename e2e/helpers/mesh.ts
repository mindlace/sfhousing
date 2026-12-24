// Readers of the mesh layer's existing buildings through the map debug hook (src/lib/map/debug.ts):
// lot state, the boxes drawn last frame and the layer's own load count. MapLibre's idle does not
// see the mesh worker's tiles, so a read after a camera move awaits `meshSettled` too.
import { expect, type Page } from '@playwright/test';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import type { MeshStats } from '../../src/lib/map/mesh/layer';
import type { LotView } from '../../src/lib/map/mesh/lot-control';

type Win = Window & { __sfhMap?: SfhMapDebug };

/**
 * Polls until a fresh frame draws with nothing pending (every requested tile uploaded) and at
 * least one tile drawn. Each poll repaints and reads the stats after that frame's render.
 */
export async function meshSettled(page: Page, timeout?: number): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const hook = (window as Win).__sfhMap!;
              const map = hook.map!;
              map.once('render', () => {
                const s = hook.meshStats();
                resolve(!!s && s.pending === 0 && s.tilesDrawn > 0);
              });
              map.triggerRepaint();
            })
        ),
      { message: 'the mesh layer settles (nothing pending, tiles drawn)', timeout }
    )
    .toBe(true);
}

/** The lot's composed view, or null before the lot state exists. */
export function lotView(page: Page, id: string): Promise<LotView | null> {
  return page.evaluate((id) => (window as Win).__sfhMap!.lotState(id as never)?.view ?? null, id);
}

/**
 * Every box of `ids` the mesh drew last frame, by parcel id: `heightM/baseM` and whether the lot
 * is cleared. A lot is listed once even when it spans tiles.
 */
export function renderedBoxesOf(
  page: Page,
  ids: string[]
): Promise<Record<string, { box: string; replaced: boolean }[]>> {
  return page.evaluate((ids) => {
    const out: Record<string, { box: string; replaced: boolean }[]> = {};
    for (const b of (window as Win).__sfhMap!.renderedLots()) {
      if (!ids.includes(b.parcelId)) continue;
      (out[b.parcelId] ??= []).push({
        box: `${b.heightM}/${b.baseM}`,
        replaced: b.view === 'cleared'
      });
    }
    return out;
  }, ids);
}

/** The number of boxes the mesh drew last frame. */
export function buildingsDrawn(page: Page): Promise<number> {
  return page.evaluate(() => (window as Win).__sfhMap?.renderedLots().length ?? 0);
}

/** The mesh layer's tile loads so far (0 before it exists). */
export function meshLoads(page: Page): Promise<number> {
  return page.evaluate(() => (window as Win).__sfhMap?.meshStats()?.loads ?? 0);
}

/** The mesh layer's stats after a fresh frame; fails before the layer exists. */
export function meshStats(page: Page): Promise<MeshStats> {
  return page.evaluate(
    () =>
      new Promise<MeshStats>((resolve, reject) => {
        const hook = (window as Win).__sfhMap!;
        hook.map!.once('render', () => {
          const s = hook.meshStats();
          if (s) resolve(s);
          else reject(new Error('no mesh layer'));
        });
        hook.map!.triggerRepaint();
      })
  );
}
