// Shared by the bench:map files (docs/dev/map-perf.md).
import type { Page } from '@playwright/test';
import type { ParcelId } from '../../src/lib/data/parcel';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import type { MissingReport } from '../../src/lib/map/mesh/test/missing-tally';
import { VIEW_KEY, DEFAULT_VIEW } from '../../src/lib/view/prefs';

/**
 * Stores the View prefs with both transit layers on (they start off), before any page script, so
 * the bench measures them. Other fields keep their defaults.
 */
export async function transitLayersOn(page: Page): Promise<void> {
  await page.addInitScript(
    ([key, view]) => localStorage.setItem(key, view),
    [VIEW_KEY, JSON.stringify({ ...DEFAULT_VIEW, transitStops: true, transitAccess: true })]
  );
}

/** The pass bar for the timeline cases and the simulation pan: p95 frame time in ms (60 fps). */
export const BAR_MS = 16.7;

/** The pass bar for the pan cases at DPR 2 (30 fps), the owner's decision for now. */
export const PAN_BAR_MS = 33.3;

/** Nearest-rank percentile of an ascending-sorted array. */
export function pct(sorted: number[], p: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export const verdict = (p95: number, bar = BAR_MS): string => (p95 <= bar ? 'PASS' : 'FAIL');

/**
 * Pans the map for `ms` at `speed` px/s, east then west, flipping every 2.5 s so the camera stays
 * where it started; each step scales with the frame's delta, so 60 Hz and 120 Hz displays pan
 * alike. `flipMs` changes when it turns, and a negative speed starts west. With `churn`, every frame also sets those lots' sim view, cleared and standing in turn.
 * Resolves to every rAF delta in ms.
 */
export function panFor(
  page: Page,
  o: { ms: number; speed: number; churn?: string[]; flipMs?: number }
): Promise<number[]> {
  return page.evaluate(
    ({ ms, speed, churn, flipMs = 2500 }) =>
      new Promise<number[]>((resolve) => {
        const hook = (window as Window & { __sfhMap?: SfhMapDebug }).__sfhMap!;
        const map = hook.map!;
        const sim = churn ? hook.lots!.sim : null;
        const ids = churn as ParcelId[] | undefined;
        const out: number[] = [];
        let start = -1;
        let last = -1;
        let frame = 0;
        const step = (t: number) => {
          if (start < 0) start = last = t;
          const dt = t - last;
          if (dt > 0) out.push(dt);
          last = t;
          const el = t - start;
          if (el >= ms) return resolve(out);
          const dir = Math.floor(el / flipMs) % 2 === 0 ? 1 : -1;
          if (sim && ids) sim.setMany(ids, { view: frame % 2 ? 'cleared' : 'standing' });
          frame++;
          map.panBy([(dir * speed * dt) / 1000, 0], { animate: false });
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    o
  );
}

/** Tallies the wanted tiles each frame is without while `run` goes on (docs/dev/map-perf.md). */
export async function missingWhile<T>(
  page: Page,
  run: () => Promise<T>
): Promise<[T, MissingReport]> {
  type Win = Window & { __sfhMap?: SfhMapDebug };
  await page.evaluate(() => (window as Win).__sfhMap!.watchMeshMissing());
  const out = await run();
  const report = await page.evaluate(() => (window as Win).__sfhMap!.meshMissing());
  if (!report) throw new Error('no mesh layer to tally');
  return [out, report];
}

/** The tally as the bench lines print it: shares of the wanted tiles, a frame. */
export function missingLine(r: MissingReport): string {
  const pc = (share: number) => `${(share * 100).toFixed(1)}%`;
  return (
    `missingMean=${pc(r.meanShare)} missingWorst=${pc(r.worstShare)} ` +
    `bareMean=${pc(r.meanBareShare)} bareWorst=${pc(r.worstBareShare)} ` +
    `missed=${r.missed} missedEmpty=${r.missedEmpty} missingLongest=${r.longestMs.toFixed(0)}ms`
  );
}
