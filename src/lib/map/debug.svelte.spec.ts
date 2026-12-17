// The e2e debug hook's synthetic limits take the theme SimMap resolved (its `theme` prop, else the
// system theme), which SimMap hands the hook as `theme`; /sim sets no prop, so a dark system gives
// the dark tokens.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Layer } from '@deck.gl/core';
import { installDebug } from './debug';
import type { Theme } from './types';

describe('installDebug loadSyntheticLimits', () => {
  afterEach(() => vi.unstubAllEnvs());

  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`draws sim-height-limits in the resolved theme (${theme})`, async () => {
      vi.stubEnv('VITE_E2E', '1');
      const setOverlayLayers = vi.fn<(l: Layer[]) => void>();
      const uninstall = installDebug(
        () => ({ map: null, controller: null, timeline: null, pendingGenerated: 0, theme }),
        {
          applyTimeline: vi.fn(),
          setTime: vi.fn(),
          setTimelineLookups: vi.fn(),
          setHalos: vi.fn(),
          setBarMode: vi.fn(),
          pulseBuilt: vi.fn(),
          setLotLooks: vi.fn(),
          setOverlayLayers,
          setHistoryLots: vi.fn()
        },
        () => null
      );
      try {
        const counts = await window.__sfhMap!.loadSyntheticLimits(1);
        expect(counts.rimPaths).toBeGreaterThan(10_000);
        const layer = setOverlayLayers.mock.calls[0][0][0] as Layer<{ theme: Theme }>;
        expect(layer.id).toBe('sim-height-limits');
        expect(layer.props.theme).toBe(theme);
      } finally {
        uninstall();
      }
    }, 60_000);
  }
});

describe('installDebug timeline handle functions', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('passes each timeline call through to SimMap', () => {
    vi.stubEnv('VITE_E2E', '1');
    const fns = {
      applyTimeline: vi.fn(),
      setTime: vi.fn(),
      setTimelineLookups: vi.fn(),
      setHalos: vi.fn(),
      setBarMode: vi.fn(),
      pulseBuilt: vi.fn(),
      setLotLooks: vi.fn(),
      setOverlayLayers: vi.fn(),
      setHistoryLots: vi.fn()
    };
    const uninstall = installDebug(
      () => ({ map: null, controller: null, timeline: null, pendingGenerated: 0, theme: 'light' }),
      fns,
      () => null
    );
    try {
      const hook = window.__sfhMap!;
      hook.setTime(21000);
      hook.setHalos({ from: 20742 });
      hook.setHalos(null);
      expect(fns.setTime).toHaveBeenCalledWith(21000);
      expect(fns.setHalos.mock.calls).toEqual([[{ from: 20742 }], [null]]);
      hook.setBarMode('far');
      hook.setBarMode('street');
      expect(fns.setBarMode.mock.calls).toEqual([['far'], ['street']]);
      hook.pulseBuilt({ centre: [-122.42, 37.77], durationMs: 1000 });
      expect(fns.pulseBuilt.mock.calls).toEqual([[{ centre: [-122.42, 37.77], durationMs: 1000 }]]);
      hook.setLotLooks(null);
      expect(fns.setLotLooks.mock.calls).toEqual([[null]]);
      expect(hook.timelineSnapshot()).toBeNull();
    } finally {
      uninstall();
    }
  });
});

describe('installDebug timelinePartAt', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers with SimMap's pick at the canvas point", () => {
    vi.stubEnv('VITE_E2E', '1');
    const part = {
      projectId: 'PRJ:1',
      parcelId: '3512011',
      typology: 'midrise',
      stories: 6,
      units: 24,
      existingUnits: 3
    } as const;
    const partAt = vi.fn((x: number) => (x === 10 ? part : null));
    const uninstall = installDebug(
      () => ({ map: null, controller: null, timeline: null, pendingGenerated: 0, theme: 'light' }),
      {
        applyTimeline: vi.fn(),
        setTime: vi.fn(),
        setTimelineLookups: vi.fn(),
        setHalos: vi.fn(),
        setBarMode: vi.fn(),
        pulseBuilt: vi.fn(),
        setLotLooks: vi.fn(),
        setOverlayLayers: vi.fn(),
        setHistoryLots: vi.fn()
      },
      partAt
    );
    try {
      expect(window.__sfhMap!.timelinePartAt(10, 20)).toEqual(part);
      expect(window.__sfhMap!.timelinePartAt(11, 20)).toBeNull();
      expect(partAt.mock.calls).toEqual([
        [10, 20],
        [11, 20]
      ]);
    } finally {
      uninstall();
    }
  });
});

describe('installDebug lotAt', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers with the lot look SimMap's pick finds at the canvas point; null without one", () => {
    vi.stubEnv('VITE_E2E', '1');
    const fns = {
      applyTimeline: vi.fn(),
      setTime: vi.fn(),
      setTimelineLookups: vi.fn(),
      setHalos: vi.fn(),
      setBarMode: vi.fn(),
      pulseBuilt: vi.fn(),
      setLotLooks: vi.fn(),
      setOverlayLayers: vi.fn(),
      setHistoryLots: vi.fn()
    };
    const get = () =>
      ({
        map: null,
        controller: null,
        timeline: null,
        pendingGenerated: 0,
        theme: 'light'
      }) as const;
    const lot = { projectId: 'stalled-floors', parcelId: '3512008' };
    const lotAt = vi.fn((x: number) => (x === 10 ? lot : null));
    let uninstall = installDebug(get, fns, () => null, lotAt);
    try {
      expect(window.__sfhMap!.lotAt(10, 20)).toEqual(lot);
      expect(window.__sfhMap!.lotAt(11, 20)).toBeNull();
      expect(lotAt.mock.calls).toEqual([
        [10, 20],
        [11, 20]
      ]);
    } finally {
      uninstall();
    }
    uninstall = installDebug(get, fns, () => null);
    try {
      expect(window.__sfhMap!.lotAt(10, 20)).toBeNull();
    } finally {
      uninstall();
    }
  });
});
