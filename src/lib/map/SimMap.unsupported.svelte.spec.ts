// C1 lives in its own file: vi.mock is file-wide, and the other SimMap tests need real MapLibre.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import type { Manifest } from '$lib/data/manifest';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';

const flags = vi.hoisted(() => ({ imported: false }));
vi.mock('maplibre-gl', () => {
  flags.imported = true;
  return {};
});

const BODY =
  'Your browser or device has WebGL turned off or unavailable. You can still read the scoreboard ' +
  'and share links. Try a current version of Firefox, Chrome, Safari or Edge with hardware ' +
  'acceleration enabled.';

describe('SimMap without WebGL 2 (C1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the fallback panel, fires mapunsupported and never imports maplibre', async () => {
    const original = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
      ...rest: unknown[]
    ) {
      if (type === 'webgl2') return null;
      return (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof original);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const events: Event[] = [];
    host.addEventListener('mapunsupported', (e) => events.push(e));

    const onfailed = vi.fn();
    render(SimMap, {
      target: host,
      props: { manifest: manifestJson as unknown as Manifest, onfailed }
    });

    const alert = page.getByRole('alert');
    await expect.element(alert).toBeVisible();
    await expect
      .element(alert.getByRole('heading', { level: 2 }))
      .toMatchTextContent('This map needs WebGL 2');
    await expect.element(alert).toMatchTextContent(BODY);
    const root = host.querySelector('[data-testid="map-root"]')!;
    expect(root.getAttribute('data-state')).toBe('unsupported');
    expect(events).toHaveLength(1);
    expect(events[0].bubbles).toBe(true);
    expect(onfailed).toHaveBeenCalledTimes(1);
    expect(flags.imported).toBe(false);
    host.remove();
  });

  it('with no map the published block is the bottom inset, never 0', async () => {
    const original = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
      ...rest: unknown[]
    ) {
      if (type === 'webgl2') return null;
      return (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof original);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const block = () =>
      document.documentElement.style.getPropertyValue('--map-controls-br-block-size');
    const screen = await render(SimMap, {
      target: host,
      props: { manifest: manifestJson as unknown as Manifest }
    });
    // A page hands over its sheet's height: published at once, with no map to measure.
    screen.component.setBottomInset(45);
    expect(block()).toBe('45px');
    await expect.element(page.getByRole('alert')).toBeVisible();
    expect(host.querySelector('[data-testid="map-root"]')!.getAttribute('data-state')).toBe(
      'unsupported'
    );
    // Unsupported keeps the inset as the block: whatever sits above it stays above the sheet.
    expect(block()).toBe('45px');
    await screen.unmount();
    host.remove();
  });
});
