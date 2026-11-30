/// <reference types="@vitest/browser-playwright" />
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page } from 'vitest/browser';
import '../../routes/layout.css';
import { dayFromUtc } from '$lib/fzp/time';
import type { PolicyStore } from '$lib/sim-page/policy-store.svelte';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import type { SimPolicy4 } from './policy4';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import OutlookEditHost from './test/OutlookEditHost.svelte';
import { worldWhats, type WorldSetting } from './world-setting';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const asOf = cal.asOf;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
const tariffs: WorldSetting = { kind: 'named', outlook: 'tariffs-end' };

let store!: PolicyStore<SimPolicy4>;

async function open(world?: WorldSetting) {
  await page.viewport(1280, 900);
  await render(OutlookEditHost, {
    props: { calibration: cal, asOf, world, onready: (s: PolicyStore<SimPolicy4>) => (store = s) }
  });
}

const select = () => page.getByRole('combobox', { name: 'Outlook' });
/** Commits a typed field the way blur or Enter does. */
const commit = (loc: { element(): Element }) =>
  loc.element().dispatchEvent(new Event('change', { bubbles: true }));
const heights = (els: Element[]) => els.map((e) => e.getBoundingClientRect().height);

afterEach(async () => {
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: '' }]
  });
  await new Promise((resolve) => requestAnimationFrame(resolve));
  document.body.style.background = '';
  document.body.style.color = '';
});

describe('OutlookDetails editing', () => {
  it('lists the outlooks and stores a pick', async () => {
    await open();
    const options = Array.from(select().element().querySelectorAll('option')).map(
      (o) => o.textContent
    );
    expect(options).toContain('Controller, low growth (default)');
    expect(options.at(-1)).toBe('Custom');
    await select().selectOptions('tariffs-end');
    expect(store.world).toEqual(tariffs);
    expect(store.undoLabel).toContain('Outlook: Tariffs end');
    await select().selectOptions('controller-low');
    expect(store.world).toBeUndefined();
  });

  it('copies the shown outlook into a custom one', async () => {
    await open(tariffs);
    await select().selectOptions('custom');
    expect(store.world).toEqual({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    await expect.element(page.getByLabelText('What')).toHaveValue('materials');
    await expect.element(page.getByLabelText('Month')).toHaveValue('2028-01');
    await expect.element(page.getByLabelText('Percent')).toHaveValue(-6);
  });

  it('adds a row and rejects a value out of range', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    await page.getByRole('button', { name: 'Add a change' }).click();
    expect(page.getByLabelText('Percent').elements()).toHaveLength(2);
    const before = store.world;
    const field = page.getByLabelText('Percent').first();
    await field.fill('301');
    await expect.element(page.getByText('Enter -75 to 300')).toBeVisible();
    expect(field.element().getAttribute('aria-invalid')).toBe('true');
    expect(field.element().getAttribute('aria-describedby')).toBeTruthy();
    commit(field);
    expect(store.world).toBe(before);
  });

  it('stores on change, not on each keystroke', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    const before = store.world;
    const field = page.getByLabelText('Percent');
    await field.fill('1');
    await field.fill('12');
    await field.fill('125');
    expect(store.world).toBe(before);
    await field.fill('6.5');
    await expect.element(page.getByText('Enter -75 to 300')).toBeVisible();
    commit(field);
    expect(store.world).toBe(before);
    await field.fill('125');
    commit(field);
    expect(store.world).toEqual({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 2.25 }]
    });
    expect(store.undoLabel).toContain('Outlook edited');
    store.undo();
    expect(store.world).toBe(before);
  });

  it('shows the month error as typed and stores nothing for a month out of range', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    const before = store.world;
    const month = page.getByLabelText('Month');
    await month.fill('2020-01');
    expect(month.element().getAttribute('aria-invalid')).toBe('true');
    expect(store.world).toBe(before);
  });

  it('says custom is not sourced', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    await expect.element(page.getByText('custom, not sourced')).toBeVisible();
  });

  it('clears a stale percent error when What changes', async () => {
    const from = dayFromUtc(2028, 1, 28);
    await open({ kind: 'custom', changes: [{ what: 'materials', from, to: 1.1 }] });
    const pct = page.getByLabelText('Percent');
    await pct.fill('301');
    await expect.element(page.getByText('Enter -75 to 300')).toBeVisible();
    await page.getByLabelText('What').selectOptions('labour');
    expect(page.getByText('Enter -75 to 300').elements()).toHaveLength(0);
    expect((pct.element() as HTMLInputElement).value).toBe('10');
  });

  it('explains Add disabled at 12 months', async () => {
    const changes = [
      ...Array.from({ length: 11 }, (_, i) => ({
        what: 'materials',
        from: dayFromUtc(2028, 1 + i, 28),
        to: 1
      })),
      ...worldWhats(cal).map((what) => ({ what, from: dayFromUtc(2028, 12, 28), to: 1 }))
    ];
    await open({ kind: 'custom', changes });
    await expect.element(page.getByText('At most 12 months')).toBeVisible();
  });

  it('makes one undo step of a field edited twice', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    const field = page.getByLabelText('Percent');
    await field.fill('10');
    commit(field);
    await field.fill('12');
    commit(field);
    expect(store.world).toEqual({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 1.12 }]
    });
    store.undo();
    expect(store.world).toEqual({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
  });

  it('stores absent when the last row is removed', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    await page.getByRole('button', { name: 'Remove' }).click();
    expect(store.world).toBeUndefined();
  });

  it('disables Add a change at 24 changes', async () => {
    const whats = ['materials', 'labour', 'city-fees', 'soft-costs'];
    const changes = Array.from({ length: 24 }, (_, i) => ({
      what: whats[i % 4],
      from: dayFromUtc(2028 + Math.floor(i / 12) * 0, 1 + (i >> 2), 28),
      to: 1
    }));
    await open({ kind: 'custom', changes });
    const add = page.getByRole('button', { name: 'Add a change' });
    expect(add.element().hasAttribute('disabled')).toBe(true);
  });

  it('keeps the shown percent when What changes, or resets it', async () => {
    const from = dayFromUtc(2028, 1, 28);
    await open({ kind: 'custom', changes: [{ what: 'materials', from, to: 3 }] });
    const what = page.getByLabelText('What');
    await what.selectOptions('residual');
    expect(store.world).toEqual({ kind: 'custom', changes: [{ what: 'residual', from, to: 2 }] });
    await expect.element(page.getByLabelText('Percent')).toHaveValue(200);
    await what.selectOptions('materials');
    expect(store.world).toEqual({ kind: 'custom', changes: [{ what: 'materials', from, to: 3 }] });
    await page.getByLabelText('Percent').fill('-75');
    commit(page.getByLabelText('Percent'));
    await what.selectOptions('residual');
    expect(store.world).toEqual({ kind: 'custom', changes: [{ what: 'residual', from, to: 1 }] });
    await page.getByLabelText('Percent').fill('50');
    commit(page.getByLabelText('Percent'));
    await what.selectOptions('materials');
    expect(store.world).toEqual({
      kind: 'custom',
      changes: [{ what: 'materials', from, to: 1.5 }]
    });
    expect(page.getByText(/world\./).elements()).toHaveLength(0);
  });

  it('keeps focus and one undo step with the change when a month edit re-sorts', async () => {
    const a: WorldSetting = {
      kind: 'custom',
      changes: [
        { what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 },
        { what: 'labour', from: dayFromUtc(2029, 2, 28), to: 1.1 }
      ]
    };
    await open(a);
    const month = page.getByLabelText('Month').first();
    const el = month.element() as HTMLInputElement;
    await month.fill('2030-03');
    await page.elementLocator(el).fill('2030-04');
    expect(el.isConnected).toBe(true);
    expect(document.activeElement).toBe(el);
    expect(el.value).toBe('2030-04');
    expect(store.world?.kind === 'custom' && store.world.changes.map((c) => c.what)).toEqual([
      'labour',
      'materials'
    ]);
    expect(page.getByLabelText('Month').nth(0).element()).not.toBe(el);
    store.undo();
    expect(store.world).toEqual(a);
  });

  it('never shows parser text', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    await page.getByLabelText('Percent').fill('301');
    await expect.element(page.getByText('Enter -75 to 300')).toBeVisible();
    expect(document.body.textContent).not.toMatch(/world\.|changes\[/);
  });

  it('has controls of at least 24 px and passes axe in light and dark', async () => {
    await open({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    const controls = [
      ...page.getByRole('combobox').elements(),
      ...page.getByRole('spinbutton').elements(),
      ...page.getByRole('button').elements(),
      page.getByLabelText('Month').element()
    ];
    expect(controls.length).toBeGreaterThanOrEqual(6);
    expect(Math.min(...heights(controls))).toBeGreaterThanOrEqual(24);
    await page.getByLabelText('Percent').fill('301');
    for (const s of ['light', 'dark'] as const) {
      await cdp().send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: s }]
      });
      const root = getComputedStyle(document.documentElement);
      document.body.style.background = root.getPropertyValue(
        s === 'dark' ? '--color-surface-dark' : '--color-surface'
      );
      document.body.style.color = root.getPropertyValue(
        s === 'dark' ? '--color-ink-dark' : '--color-ink'
      );
      const res = await axe.run(document.body, { runOnly: TAGS });
      expect(res.violations.map((v) => v.id)).toEqual([]);
    }
  });

  it('leaves the colour scheme and the body as it found them', async () => {
    expect(matchMedia('(prefers-color-scheme: dark)').matches).toBe(false);
    expect(document.body.style.background).toBe('');
    expect(document.body.style.color).toBe('');
  });
});
