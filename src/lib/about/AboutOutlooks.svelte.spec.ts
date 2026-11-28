/// <reference types="@vitest/browser-playwright" />
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { cdp, page } from 'vitest/browser';
import '../../routes/layout.css';
import { CITED_REPORTS } from '$lib/attribution';
import type { ManifestSources } from '$lib/data/manifest';
import { parseManifest } from '$lib/data/manifest';
import { TIER_LABEL } from '$lib/fzp/labels';
import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { provenanceSections } from '$lib/fzp/provenance';
import { TIMELINE_SCORE } from '$lib/fzp/fixtures/timeline-score';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import { ASOF_2026, outlookCalibration } from '$lib/timeline/test/outlooks';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import AboutData from './AboutData.svelte';
import AboutOutlooks from './AboutOutlooks.svelte';
import { ABOUT_ID, OUTLOOK_ABOUT, OUTLOOK_HEADING, OUTLOOK_ID } from './copy';
import AboutDialogHarness from './test/AboutDialogHarness.svelte';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

afterEach(() => {
  document.body.style.background = '';
  document.body.style.color = '';
});

describe('AboutOutlooks', () => {
  it('shows the heading, the lines, the parts and the outlooks table', async () => {
    await render(AboutOutlooks, { props: { calibration: cal, level: 3 } });
    await expect
      .element(page.getByRole('heading', { name: OUTLOOK_HEADING, level: 3 }))
      .toBeVisible();
    for (const line of OUTLOOK_ABOUT) await expect.element(page.getByText(line)).toBeVisible();
    await expect
      .element(page.getByText('Home values are an input and do not respond to what gets built.'))
      .toBeVisible();
    await expect.element(page.getByText('Materials 30%')).toBeVisible();
    await expect.element(page.getByRole('table', { name: 'Outlooks' })).toBeVisible();
    await expect
      .element(page.getByRole('rowheader', { name: 'Controller, low growth (default)' }))
      .toBeVisible();
    const link = page.getByRole('link', { name: 'Industry tariff study' }).element();
    expect(link.getAttribute('href')).toBeTruthy();
  });

  it('shows an assumption as text with its tier, a source as a link with its tier', async () => {
    await render(AboutOutlooks, { props: { calibration: cal, level: 3 } });
    const row = page.getByRole('row', { name: /^Controller, high growth/ }).element();
    expect(row.textContent).toContain("Owner's assumption");
    expect(row.textContent).toContain(TIER_LABEL[4]);
    expect(row.querySelector('a')?.textContent).toBe('Controller forecast');
    expect([...row.querySelectorAll('a')].some((a) => a.textContent?.includes('Owner'))).toBe(
      false
    );
  });

  it('renders nothing without outlooks', async () => {
    const { container } = await render(AboutOutlooks, {
      props: { calibration: outlookCalibration(mini, { outlooks: null }), level: 3 }
    });
    expect(container.querySelector('section')).toBeNull();
    expect(page.getByText(OUTLOOK_HEADING).elements()).toHaveLength(0);
  });

  it('sits in the Assumptions part of the dialog', async () => {
    const fx = fixtureCalibration();
    await render(AboutDialogHarness, {
      props: {
        manifest: parseManifest(manifestJson),
        datasetVersion: 'fixture-0',
        sections: provenanceSections(fx, TIMELINE_SCORE),
        projectsUrl: null,
        fetchFn: vi.fn(() => Promise.reject(new Error('no'))) as unknown as typeof fetch,
        calibration: cal
      }
    });
    await page.getByRole('button', { name: 'Open About', exact: true }).click();
    const part = document.querySelector(`dialog [id="${ABOUT_ID.assumptions}"]`)!;
    expect(part.querySelector(`[id="${OUTLOOK_ID}"]`)).not.toBeNull();
  });

  it('passes axe in light and dark', async () => {
    await render(AboutOutlooks, { props: { calibration: cal, level: 3 } });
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
      document.body.style.setProperty(
        '--about-muted',
        root.getPropertyValue(s === 'dark' ? '--color-ink-dark-muted' : '--color-ink-muted')
      );
      document.body.style.setProperty(
        '--about-line',
        root.getPropertyValue(s === 'dark' ? '--color-line-dark' : '--color-line')
      );
      const res = await axe.run(document.body, { runOnly: TAGS });
      expect(res.violations.map((v) => v.id)).toEqual([]);
    }
  });
});

describe('AboutData reports', () => {
  const manifest = parseManifest(manifestJson);

  it('lists the cited reports as links', async () => {
    await render(AboutData, { props: { level: 2, datasetVersion: 'fixture-0', manifest } });
    await expect.element(page.getByText('Reports', { exact: true })).toBeVisible();
    for (const r of CITED_REPORTS) {
      const a = page.getByRole('link', { name: r.label, exact: true }).element();
      expect(a.getAttribute('href')).toBe(r.url);
    }
  });

  it('lists a report once when the sources table already shows its URL', async () => {
    const m: ManifestSources = {
      ...manifest,
      sources: [
        ...manifest.sources,
        {
          id: 'controller-fzp',
          label: 'Controller report, slide 18',
          url: CITED_REPORTS[0].url,
          retrievedAt: '2026-10-10T00:00:00.000Z',
          license: 'public-domain'
        }
      ]
    };
    await render(AboutData, { props: { level: 2, datasetVersion: 'fixture-0', manifest: m } });
    const hrefs = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs.filter((h) => h === CITED_REPORTS[0].url)).toHaveLength(1);
    expect(hrefs).toContain(CITED_REPORTS[1].url);
  });
});
