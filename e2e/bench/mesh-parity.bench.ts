// bench:map mesh lighting parity and fog screenshots (docs/dev/map-perf.md "Mesh lots cases").
// At three cameras, light and dark, fog off: the mesh layer against the fill-extrusion layer the
// map drew before it (the test reference copy, `referenceFillExtrusion`), each over the bare
// ground; `parityStats` must stay at or under 6%. Then fog on, the mesh alone, one screenshot per
// camera and theme, two more at pitch 70 and one at 45, into the design's asset folder. The parity shots go
// to the test's output folder: the committed parity-*.jpg are the record taken before
// fill-extrusion was removed.
// Needs a live dataset: SFH_BENCH_DATASET=<v> npm run bench:map -- 'mesh-parity\.bench'.
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { defaultFrame } from '../../src/lib/map/camera';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import { parityStats } from '../../src/lib/map/mesh/test/parity';
import {
  REFERENCE_LAYER,
  REFERENCE_SOURCE,
  referenceFillExtrusion
} from '../../src/lib/map/mesh/test/reference-fill-extrusion';
import { newVisitor } from '../helpers/game';
import { meshSettled } from '../helpers/mesh';

type Win = Window & { __sfhMap?: SfhMapDebug; parityStats?: typeof parityStats };
type CameraFrame = ReturnType<typeof defaultFrame>;

const DATASET = process.env.SFH_BENCH_DATASET;
const ASSETS = 'docs/superpowers/specs/assets/2026-12-16-mesh-lots-design';
const PARITY_MAX_PCT = 6;

/** The app caps pitch at 70, so the spike's Salesforce pitch 80 lands at 70. */
const CAMERAS: Record<'bench' | 'default' | 'salesforce', CameraFrame> = {
  bench: { center: [-122.401, 37.789], zoom: 15, pitch: 55, bearing: 0 },
  default: defaultFrame(1280),
  salesforce: { center: [-122.3972, 37.7897], zoom: 15.2, pitch: 80, bearing: 0 }
};

/**
 * Fog on, at the app's pitch cap: the default camera tipped to 70, and downtown looking
 * south-west across the city, where the buildings run to the horizon. `across45` is that view at
 * pitch 45, which shows no fog (the band starts past anything a pitch up to 60 shows).
 */
const FOG_ONLY: Record<'pitch70' | 'across' | 'across45', CameraFrame> = {
  pitch70: { ...defaultFrame(1280), pitch: 70 },
  across: { center: [-122.401, 37.789], zoom: 15, pitch: 70, bearing: 225 },
  across45: { center: [-122.401, 37.789], zoom: 15, pitch: 45, bearing: 225 }
};

test.skip(!DATASET, 'needs a live dataset (fixture-0 has 18 parcels)');

/** Shows the mesh and the reference layer as asked, then waits for both to finish loading. */
async function show(page: Page, mesh: boolean, fill: boolean): Promise<void> {
  await page.evaluate(
    ({ mesh, fill, layer }) => {
      const map = (window as Win).__sfhMap!.map!;
      map.setLayoutProperty('mesh-lots', 'visibility', mesh ? 'visible' : 'none');
      map.setLayoutProperty(layer, 'visibility', fill ? 'visible' : 'none');
    },
    { mesh, fill, layer: REFERENCE_LAYER }
  );
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const hook = (window as Win).__sfhMap!;
              const map = hook.map!;
              map.once('render', () =>
                resolve(map.areTilesLoaded() && hook.meshStats()!.pending === 0)
              );
              map.triggerRepaint();
            })
        ),
      { message: 'the map and the mesh finish loading', timeout: 60_000 }
    )
    .toBe(true);
  if (mesh) await meshSettled(page);
  // A few more frames so the last uploads and fades have drawn.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let n = 30;
        const tick = () => (--n > 0 ? requestAnimationFrame(tick) : resolve());
        requestAnimationFrame(tick);
      })
  );
}

for (const scheme of ['light', 'dark'] as const) {
  test(`bench:map: mesh parity and fog, ${scheme}`, async ({ page }, info) => {
    test.setTimeout(300_000);
    await page.emulateMedia({ colorScheme: scheme });
    await newVisitor(page);
    await page.goto('/');
    await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
      timeout: 60_000
    });
    await page.waitForFunction(() => !!(window as Win).__sfhMap?.map?.getLayer('mesh-lots'));
    const dark = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
    expect(dark).toBe(scheme === 'dark');

    const archive = await page.evaluate(
      async (v) =>
        (
          (await (await fetch(`/data/${v}/manifest.json`)).json()) as {
            buildingsTiles: string;
          }
        ).buildingsTiles,
      DATASET
    );
    await page.evaluate(
      ({ url, source, layer }) => {
        const map = (window as Win).__sfhMap!.map!;
        map.addSource(source, { type: 'vector', url: 'pmtiles://' + url });
        map.addLayer(layer as never, 'chunk-fill');
      },
      {
        url: archive,
        source: REFERENCE_SOURCE,
        layer: JSON.parse(JSON.stringify(referenceFillExtrusion(scheme))) as unknown
      }
    );
    // parityStats is self-contained: its source runs in the page, on the decoded screenshots. An
    // evaluated string, not a script tag, which the page's CSP blocks.
    await page.evaluate(`window.parityStats = ${parityStats.toString()};`);

    mkdirSync(ASSETS, { recursive: true });
    const canvas = page.locator('.maplibregl-canvas');
    const shots: { name: string; frame: CameraFrame }[] = Object.entries(CAMERAS).map(
      ([name, frame]) => ({ name, frame })
    );

    for (const { name, frame } of shots) {
      const applied = await page.evaluate((f) => {
        const hook = (window as Win).__sfhMap!;
        hook.setMeshFog(false);
        hook.map!.jumpTo(f);
        return { zoom: hook.map!.getZoom(), pitch: hook.map!.getPitch() };
      }, frame);
      await show(page, true, false);
      const mesh = await canvas.screenshot();
      await canvas.screenshot({
        type: 'jpeg',
        quality: 80,
        scale: 'css',
        path: info.outputPath(`parity-${name}-${scheme}-mesh.jpg`)
      });
      await show(page, false, true);
      const fill = await canvas.screenshot();
      await canvas.screenshot({
        type: 'jpeg',
        quality: 80,
        scale: 'css',
        path: info.outputPath(`parity-${name}-${scheme}-fill.jpg`)
      });
      await show(page, false, false);
      const ground = await canvas.screenshot();
      const stats = await page.evaluate(
        async (pngs) => {
          const pixels = async (b64: string) => {
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
            const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
            ctx.drawImage(bitmap, 0, 0);
            return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
          };
          const [a, b, g] = await Promise.all(pngs.map(pixels));
          return (window as Win).parityStats!(a, b, g);
        },
        [mesh, fill, ground].map((png) => png.toString('base64'))
      );
      const line =
        `bench:map parity camera=${name} theme=${scheme} zoom=${applied.zoom.toFixed(2)} ` +
        `pitch=${applied.pitch.toFixed(1)} meanPct=${stats.meanPct.toFixed(2)} ` +
        `buildingPx=${stats.buildingPx} bar=${PARITY_MAX_PCT}%`;
      console.log(line);
      info.annotations.push({ type: 'bench:map', description: line });
      expect(stats.buildingPx, line).toBeGreaterThan(0);
      expect.soft(stats.meanPct, line).toBeLessThanOrEqual(PARITY_MAX_PCT);
    }

    const fogShots = [
      ...shots,
      ...Object.entries(FOG_ONLY).map(([name, frame]) => ({ name, frame }))
    ];
    for (const { name, frame } of fogShots) {
      await page.evaluate((f) => {
        const hook = (window as Win).__sfhMap!;
        hook.setMeshFog(true);
        hook.map!.jumpTo(f);
      }, frame);
      await show(page, true, false);
      await canvas.screenshot({
        type: 'jpeg',
        quality: 80,
        scale: 'css',
        path: `${ASSETS}/fog-${name}-${scheme}.jpg`
      });
      // Device pixels, for reading the band's noise dither (the JPEG at CSS scale blurs it).
      await canvas.screenshot({ path: info.outputPath(`fog-${name}-${scheme}.png`) });
    }
  });
}
