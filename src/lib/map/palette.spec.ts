import { describe, expect, it } from 'vitest';
import { differenceCiede2000, hsl, lab, parse } from 'culori';
import {
  TOKENS,
  TIMELINE_LEGEND,
  colorFor,
  GEN_RGBA,
  tokenCss,
  timelineTokenCss,
  type TokenName,
  compositeHex,
  accessSwatch,
  carsSwatch,
  LOOK_TOKENS
} from './palette';
import { TYPOLOGY_ORDER } from './types';

const de = differenceCiede2000();
function luminance(hex: string) {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const HALO_TOKENS = ['tl-halo-policy'] as const;

describe('palette (U4)', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: every typology has a colour`, () => {
      for (const t of TYPOLOGY_ORDER) expect(colorFor('user', t, theme)).toHaveLength(4);
      expect(GEN_RGBA[theme]).toHaveLength(6);
    });
    it(`${theme}: a bridge deck lies between the road's casing and the buildings`, () => {
      const t = TOKENS[theme];
      expect(t.deck).toBe(theme === 'light' ? '#DCD7CB' : '#2E3034');
      const [low, high] = [t.roadMinor, t.existing].map(luminance).sort((x, y) => x - y);
      expect(luminance(t.deck)).toBeGreaterThan(low);
      expect(luminance(t.deck)).toBeLessThan(high);
    });
    it(`${theme}: ΔE2000(gen, existing) ≥ 20`, () => {
      for (const t of TYPOLOGY_ORDER) {
        const d = de(parse(TOKENS[theme][`gen-${t}`])!, parse(TOKENS[theme].existing)!);
        expect(d, t).toBeGreaterThanOrEqual(20);
      }
    });
    it(`${theme}: ground contrast strictly increases with typology order`, () => {
      const cs = TYPOLOGY_ORDER.map((t) => contrast(TOKENS[theme][`gen-${t}`], TOKENS[theme].land));
      for (let i = 1; i < cs.length; i++) expect(cs[i]).toBeGreaterThan(cs[i - 1]);
    });
    it(`${theme}: the access ramp's contrast with land strictly increases`, () => {
      const cs = ([1, 2, 3, 4, 5] as const).map((k) =>
        contrast(TOKENS[theme][`transit-access-${k}`], TOKENS[theme].land)
      );
      for (let i = 1; i < cs.length; i++) expect(cs[i]).toBeGreaterThan(cs[i - 1]);
    });
    it(`${theme}: the cars ramp's contrast with land strictly increases, as drawn`, () => {
      const c = ([1, 2, 3, 4, 5] as const).map((k) =>
        contrast(carsSwatch(theme, k), TOKENS[theme].land)
      );
      for (let k = 1; k < c.length; k++) expect(c[k]).toBeGreaterThan(c[k - 1]);
    });

    it(`${theme}: the lowest cars step reads apart from no data (land), ≥ 1.3:1; each step ≥ 1.2× the last`, () => {
      const c = ([1, 2, 3, 4, 5] as const).map((k) =>
        contrast(carsSwatch(theme, k), TOKENS[theme].land)
      );
      expect(c[0]).toBeGreaterThanOrEqual(1.3);
      for (let k = 1; k < c.length; k++) expect(c[k] / c[k - 1]).toBeGreaterThanOrEqual(1.2);
    });

    it(`${theme}: stop classes step up in contrast with land (bus < rail < regional), ΔE2000 ≥ 8`, () => {
      const ids = ['transit-bus', 'transit-rail', 'transit-regional'] as const;
      const cs = ids.map((id) => contrast(TOKENS[theme][id], TOKENS[theme].land));
      expect(cs[1]).toBeGreaterThan(cs[0]);
      expect(cs[2]).toBeGreaterThan(cs[1]);
      for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++) {
          const d = de(parse(TOKENS[theme][ids[i]])!, parse(TOKENS[theme][ids[j]])!);
          expect(d, `${ids[i]} vs ${ids[j]}`).toBeGreaterThanOrEqual(8);
        }
    });
    it(`${theme}: brush-paint, brush-erase and painted-outline are ≥ 3:1 against land, existing and replaced`, () => {
      for (const id of ['brush-paint', 'brush-erase', 'painted-outline'] as const)
        for (const base of ['land', 'existing', 'replaced'] as const)
          expect(
            contrast(TOKENS[theme][id], TOKENS[theme][base]),
            `${id}/${base}`
          ).toBeGreaterThanOrEqual(3);
    });
    it(`${theme}: limit-ink is ≥ 4.5:1 against land and against limit-halo`, () => {
      const ink = TOKENS[theme]['limit-ink'];
      expect(contrast(ink, TOKENS[theme].land)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, TOKENS[theme]['limit-halo'])).toBeGreaterThanOrEqual(4.5);
    });
    it(`${theme}: limit-ink is ≥ 3:1 over every transit-access step composited at TRANSIT_ACCESS_OPACITY`, () => {
      for (const k of [1, 2, 3, 4, 5] as const)
        expect(
          contrast(TOKENS[theme]['limit-ink'], accessSwatch(theme, k)),
          `access-${k}`
        ).toBeGreaterThanOrEqual(3);
    });
    it(`${theme}: glaze and wall are neutral (channel spread ≤ 12) and translucent (alpha ≤ 0.4)`, () => {
      for (const id of ['limit-glaze', 'limit-wall'] as const) {
        const m = TOKENS[theme][id].match(/^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/);
        expect(m, id).not.toBeNull();
        const ch = [m![1], m![2], m![3]].map(Number);
        expect(Math.max(...ch) - Math.min(...ch), id).toBeLessThanOrEqual(12);
        expect(Number(m![4]), id).toBeLessThanOrEqual(0.4);
      }
    });
    it(`${theme}: the halo token has 3:1 against land`, () => {
      for (const id of HALO_TOKENS) {
        expect(TOKENS[theme][id], id).toMatch(/^#[0-9A-F]{6}$/);
        expect(contrast(TOKENS[theme][id], TOKENS[theme].land), id).toBeGreaterThanOrEqual(3);
      }
    });
    it(`${theme}: stop markers keep 3:1 contrast with land`, () => {
      for (const id of ['transit-bus', 'transit-rail', 'transit-regional'] as const)
        expect(contrast(TOKENS[theme][id], TOKENS[theme].land), id).toBeGreaterThanOrEqual(3);
    });
  }
  it('all three sources share the typology colour; unknown throws', () => {
    expect(colorFor('pipeline', 'plex', 'light')).toEqual(colorFor('user', 'plex', 'light'));
    expect(colorFor('scenario', 'plex', 'light')).toEqual(colorFor('user', 'plex', 'light'));
    expect(() => colorFor('bogus' as never, 'plex', 'light')).toThrow(/unsupported source/);
  });
  it('spec hex values are verbatim', () => {
    expect(TOKENS.light.existing).toBe('#D6D0C4');
    expect(TOKENS.dark['gen-tower']).toBe('#F0A752');
    expect(TOKENS.light['transit-access-5']).toBe('#167A6E');
    expect(TOKENS.dark['tl-ghost-ready']).toBe('#C08AAE');
    expect(TOKENS.light['tl-ghost-dying']).toBe('#C62828');
    expect(TOKENS.dark.replaced).toBe('#232427');
  });
});

describe('timeline tokens', () => {
  const GHOSTS = [
    'tl-ghost-planning',
    'tl-ghost-permit',
    'tl-ghost-ready',
    'tl-ghost-dying'
  ] as const;
  const FILLS = ['tl-bar-likely', 'tl-bar-uncertain', 'tl-bar-unlikely', 'tl-bar-dead'] as const;
  const L = (hex: string) => lab(parse(hex)!)!.l;

  it('spec §4.6 hex values are verbatim', () => {
    expect(TOKENS.light['tl-ghost-planning']).toBe('#DDBBD2');
    expect(TOKENS.dark['tl-bar-dead']).toBe('#8F8A80');
    expect(TOKENS.light['tl-bar-track']).toBe('#FFFFFF');
    expect(TOKENS.dark['tl-bar-edge']).toBe('#A9A59C');
    expect(TOKENS.light['tl-ghost-dying']).toBe('#C62828');
    expect(TOKENS.dark['tl-bar-likely']).toBe('#81C784');
  });
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: every tl-* token exists as a hex colour`, () => {
      for (const id of [...GHOSTS, ...FILLS, 'tl-bar-track', 'tl-bar-edge'] as const)
        expect(TOKENS[theme][id], id).toMatch(/^#[0-9A-F]{6}$/);
    });
    it(`${theme}: bar fills keep 3:1 contrast with the track`, () => {
      for (const id of FILLS)
        expect(
          contrast(TOKENS[theme][id], TOKENS[theme]['tl-bar-track']),
          id
        ).toBeGreaterThanOrEqual(3);
    });
    it(`${theme}: bar edge keeps 3:1 contrast with the track`, () => {
      expect(
        contrast(TOKENS[theme]['tl-bar-edge'], TOKENS[theme]['tl-bar-track'])
      ).toBeGreaterThanOrEqual(3);
    });
    it(`${theme}: ghost hues are plum`, () => {
      for (const id of GHOSTS.slice(0, 3)) {
        const h = hsl(parse(TOKENS[theme][id])!)!.h!;
        expect(h, id).toBeGreaterThanOrEqual(300);
        expect(h, id).toBeLessThanOrEqual(335);
      }
    });
    it(`${theme}: ghost tints are ΔE2000 ≥ 20 from existing`, () => {
      for (const id of GHOSTS) {
        const d = de(parse(TOKENS[theme][id])!, parse(TOKENS[theme].existing)!);
        expect(d, id).toBeGreaterThanOrEqual(20);
      }
    });
  }
  it('light: ghost lightness strictly decreases planning -> permit -> ready', () => {
    const ls = (['tl-ghost-planning', 'tl-ghost-permit', 'tl-ghost-ready'] as const).map((id) =>
      L(TOKENS.light[id])
    );
    expect(ls[1]).toBeLessThan(ls[0]);
    expect(ls[2]).toBeLessThan(ls[1]);
  });
  it('dark: ghost lightness strictly increases planning -> permit -> ready', () => {
    const ls = (['tl-ghost-planning', 'tl-ghost-permit', 'tl-ghost-ready'] as const).map((id) =>
      L(TOKENS.dark[id])
    );
    expect(ls[1]).toBeGreaterThan(ls[0]);
    expect(ls[2]).toBeGreaterThan(ls[1]);
  });
});

describe('TIMELINE_LEGEND', () => {
  const byId = (id: string) => TIMELINE_LEGEND.find((e) => e.id === id)!;

  it('has the §4.6 ids in order, unique', () => {
    const ids = TIMELINE_LEGEND.map((e) => e.id);
    expect(ids).toEqual([
      'planning',
      'permit',
      'ready',
      'building',
      'complete',
      'stopped',
      'chance',
      'bar-stopped'
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('every token exists in both themes', () => {
    for (const e of TIMELINE_LEGEND)
      for (const t of e.tokens) {
        expect(TOKENS.light[t as TokenName], `${e.id}/${t} light`).toBeTypeOf('string');
        expect(TOKENS.dark[t as TokenName], `${e.id}/${t} dark`).toBeTypeOf('string');
      }
  });
  it('kinds and labels are verbatim', () => {
    expect(TIMELINE_LEGEND.map((e) => e.kind)).toEqual([
      'ghost',
      'ghost',
      'ghost',
      'solid',
      'solid',
      'ghost',
      'bar',
      'bar'
    ]);
    expect(TIMELINE_LEGEND.map((e) => e.label)).toEqual([
      'Proposed: in Planning review',
      'Approved: in permit review',
      'Permit issued',
      'Under construction (solid floors are built)',
      'Completed (colour shows building type)',
      'Stopped: withdrawn, disapproved, cancelled or expired',
      'Bar colour: chance of finishing, low to high',
      'Bar: project stopped'
    ]);
    expect(byId('stopped').label).toBe('Stopped: withdrawn, disapproved, cancelled or expired');
  });
  it('token lists match the spec', () => {
    expect(byId('planning').tokens).toEqual(['tl-ghost-planning']);
    expect(byId('permit').tokens).toEqual(['tl-ghost-permit']);
    expect(byId('ready').tokens).toEqual(['tl-ghost-ready']);
    expect(byId('building').tokens).toEqual(['tl-ghost-ready', 'gen-walkup']);
    expect(byId('complete').tokens).toEqual(TYPOLOGY_ORDER.map((t) => `gen-${t}`));
    expect(byId('stopped').tokens).toEqual(['tl-ghost-dying']);
    expect(byId('chance').tokens).toEqual(['tl-bar-unlikely', 'tl-bar-uncertain', 'tl-bar-likely']);
    expect(byId('bar-stopped').tokens).toEqual(['tl-bar-dead']);
  });
});

// The body of SimMap's DEFAULT_TOKENS_CSS (between <style> and </style>) as rendered by the code
// before the helper existed, with the values of spec 2026-10-31 section 8
// (docs/superpowers/specs/2026-10-31-sim-runs-design.md), the source of the pinned palette.
// Pinned byte for byte (spec §4.6.1, AC15).
const DEFAULT_TOKENS_BODY =
  '.sim-map { --map-land: #F3EFE6; --map-water: #C7D3D6; --map-park: #E2E4D3; ' +
  '--map-road: #FFFFFF; --map-road-minor: #EAE5DA; --map-label: #5E5A52; ' +
  '--map-existing: #D6D0C4; --map-replaced: #E3DACA; ' +
  '--map-highlight: rgba(255,255,255,0.45); ' +
  '--map-chunk-loading: #8A8478; ' +
  '--map-chunk-error: #B3261E; --map-gen-adu: #E9A487; --map-gen-plex: #E08A68; ' +
  '--map-gen-walkup: #D2704E; --map-gen-podium: #BF5A3A; --map-gen-midrise: #A3472C; ' +
  '--map-gen-tower: #84371F; --map-transit-access-1: #E0F2EF; ' +
  '--map-transit-access-2: #B3E0D8; --map-transit-access-3: #7CC7BA; ' +
  '--map-transit-access-4: #3FA596; --map-transit-access-5: #167A6E; ' +
  '--map-transit-bus: #5E7A76; --map-transit-rail: #0F5A52; ' +
  '--map-transit-regional: #0B3B36; --map-transit-stroke: #FFFFFF; ' +
  '--map-limit-ink: #2B2A28; --map-limit-edge: rgba(43,42,40,0.45); ' +
  '--map-limit-glaze: rgba(72,74,78,0.4); ' +
  '--map-limit-wall: rgba(72,74,78,0.25); --map-limit-halo: #F3EFE6; ' +
  '--map-brush-paint: #B4532F; --map-brush-erase: #2B2A28; --map-painted-outline: #B4532F; ' +
  '--map-tl-ghost-planning: #DDBBD2; --map-tl-ghost-permit: #C58FB1; ' +
  '--map-tl-ghost-ready: #93527F; --map-tl-ghost-dying: #C62828; ' +
  '--map-tl-bar-track: #FFFFFF; --map-tl-bar-edge: #5E5A52; ' +
  '--map-tl-bar-likely: #2E7D32; --map-tl-bar-uncertain: #B26A00; ' +
  '--map-tl-bar-unlikely: #C62828; ' +
  '--map-tl-bar-dead: #8A8478 } ' +
  '@media (prefers-color-scheme: dark) { .sim-map { --map-land: #1C1D1F; ' +
  '--map-water: #10181C; --map-park: #1F2420; --map-road: #34373B; ' +
  '--map-road-minor: #252729; --map-label: #A9A59C; --map-existing: #3B3D41; ' +
  '--map-replaced: #232427; --map-highlight: rgba(255,255,255,0.30); ' +
  '' +
  '--map-chunk-loading: #8F8A80; --map-chunk-error: #F2B8B5; --map-gen-adu: #6E3B22; ' +
  '--map-gen-plex: #8A4A28; --map-gen-walkup: #A65C2E; --map-gen-podium: #C27236; ' +
  '--map-gen-midrise: #DB8B42; --map-gen-tower: #F0A752; ' +
  '--map-transit-access-1: #16282A; --map-transit-access-2: #1B3E3E; ' +
  '--map-transit-access-3: #22595A; --map-transit-access-4: #2E7B78; ' +
  '--map-transit-access-5: #4BA59E; --map-transit-bus: #9BB5B0; ' +
  '--map-transit-rail: #7FD6C9; --map-transit-regional: #C2F0E8; ' +
  '--map-transit-stroke: #111214; ' +
  '--map-limit-ink: #E8E4DC; --map-limit-edge: rgba(232,228,220,0.4); ' +
  '--map-limit-glaze: rgba(214,216,220,0.3); ' +
  '--map-limit-wall: rgba(214,216,220,0.18); --map-limit-halo: #1C1D1F; ' +
  '--map-brush-paint: #DB8B42; --map-brush-erase: #E8E4DC; ' +
  '--map-painted-outline: #DB8B42; --map-tl-ghost-planning: #623257; ' +
  '--map-tl-ghost-permit: #8A5679; --map-tl-ghost-ready: #C08AAE; ' +
  '--map-tl-ghost-dying: #FF8A80; --map-tl-bar-track: #2C2E31; ' +
  '--map-tl-bar-edge: #A9A59C; --map-tl-bar-likely: #81C784; ' +
  '--map-tl-bar-uncertain: #FFB74D; --map-tl-bar-unlikely: #FF8A80; ' +
  '--map-tl-bar-dead: #8F8A80 } }';

describe('tokenCss / timelineTokenCss (spec §4.6.1)', () => {
  const kebab = (n: string) => n.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  const ALL = Object.keys(TOKENS.light) as TokenName[];
  const expected = new Set<TokenName>([
    ...ALL.filter((n) => n.startsWith('tl-')),
    ...TIMELINE_LEGEND.flatMap((e) => e.tokens)
  ]);
  const declared = (block: string) =>
    [...block.matchAll(/--map-([a-z0-9-]+): ([^;}]+)/g)].map((m) => [m[1], m[2].trim()]);
  const split = (css: string) => {
    const at = css.indexOf(' @media (prefers-color-scheme: dark) { ');
    return { light: css.slice(0, at), dark: css.slice(at) };
  };

  it('tokenCss over every token and .sim-map reproduces the pinned DEFAULT_TOKENS_CSS body', () => {
    // The pin predates the `tl-halo-*` tokens, which SimMap's stylesheet also declares (in TOKENS
    // order); the pinned body covers every other token byte for byte.
    // Nor the `cars-*` ramp (car-ownership Task 12), added after it, nor the `look-*` tokens.
    // Nor `fog` and `sky` (mesh-lots Task 7), added after it, nor the `hillshade-*` tokens and
    // `deck`.
    const pinned = ALL.filter(
      (n) =>
        !n.startsWith('tl-halo-') &&
        !n.startsWith('cars-') &&
        !n.startsWith('look-') &&
        !n.startsWith('hillshade-') &&
        n !== 'fog' &&
        n !== 'sky' &&
        n !== 'deck'
    );
    expect(tokenCss('.sim-map', pinned)).toBe(DEFAULT_TOKENS_BODY);
  });

  it('no token name starts with lc-', () => {
    expect(ALL.filter((n) => n.startsWith('lc-'))).toEqual([]);
  });

  it('declares every tl-* and legend-named token exactly once, and nothing else', () => {
    const css = timelineTokenCss('.x');
    const { light, dark } = split(css);
    const want = ALL.filter((n) => expected.has(n)).map(kebab);
    expect(declared(light).map(([n]) => n)).toEqual(want);
    expect(declared(dark).map(([n]) => n)).toEqual(want);
    expect(new Set(want).size).toBe(want.length);
    // the superset is exactly: every tl-* token plus the six gen-* typology tokens
    expect(want.filter((n) => !n.startsWith('tl-'))).toEqual(TYPOLOGY_ORDER.map((t) => `gen-${t}`));
    expect(want.filter((n) => n.startsWith('tl-'))).toEqual(ALL.filter((n) => n.startsWith('tl-')));
    expect(css).not.toContain('--map-land');
    expect(css).not.toContain('--map-transit-');
  });

  it('puts light values in the first block and dark values under prefers-color-scheme: dark', () => {
    const { light, dark } = split(timelineTokenCss('.x'));
    expect(light.startsWith('.x { ')).toBe(true);
    expect(light.endsWith(' }')).toBe(true);
    expect(dark.startsWith(' @media (prefers-color-scheme: dark) { .x { ')).toBe(true);
    expect(dark.endsWith(' } }')).toBe(true);
    expect(light).not.toContain('@media');
    for (const [n, v] of declared(light)) {
      expect(v, n).toBe(TOKENS.light[n as TokenName]);
    }
    for (const [n, v] of declared(dark)) {
      expect(v, n).toBe(TOKENS.dark[n as TokenName]);
    }
  });

  it('is identical across calls and scoped to the selector as given', () => {
    expect(timelineTokenCss('.x')).toBe(timelineTokenCss('.x'));
    const css = timelineTokenCss('#legend > ul');
    expect(css.startsWith('#legend > ul { ')).toBe(true);
    expect(css.match(/#legend > ul \{/g)).toHaveLength(2);
    expect(css).not.toContain('<style');
  });

  it('throws a TypeError for an empty selector or one containing { } < ;', () => {
    for (const bad of ['', '  ', '\t\n', '.a{', '.a}', 'a { b', '</style>', '.a;b', '.a<b']) {
      expect(() => timelineTokenCss(bad), JSON.stringify(bad)).toThrow(TypeError);
      expect(() => timelineTokenCss(bad), JSON.stringify(bad)).toThrow(/selector/);
    }
  });
});

describe('legend swatches', () => {
  it('compositeHex blends channels', () => {
    expect(compositeHex('#FFFFFF', '#000000', 0.5)).toBe('#808080');
    expect(accessSwatch('light', 5)).toBe(compositeHex('#167A6E', '#F3EFE6', 0.45));
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: legend swatch contrast with land strictly increases`, () => {
      const cs = ([1, 2, 3, 4, 5] as const).map((k) =>
        contrast(accessSwatch(theme, k), TOKENS[theme].land)
      );
      for (let i = 1; i < cs.length; i++) expect(cs[i]).toBeGreaterThan(cs[i - 1]);
    });
  }
});

describe('lot look tokens', () => {
  it("palette carries the spec's look colours in both themes", () => {
    // #tbl-look-colours of the history page spec, light then dark.
    const want: Record<string, [string, string]> = {
      'look-stalled': ['#A7ACB1', '#80868D'],
      'look-stalled-edge': ['#5D6369', '#C9CED3'],
      'look-unbuilt': ['#2B2A28', '#E8E4DC'],
      'look-tape': ['#F2C200', '#F2C200'],
      'look-tape-dark': ['#2B2A28', '#111214'],
      'look-sand': ['#E0CDA4', '#5B4F38'],
      'look-sand-dot': ['#9C8251', '#A8936A'],
      'look-before': ['#5E5A52', '#B4AFA5'],
      'look-tag': ['#2B2A28', '#F3EFE6'],
      'look-tag-text': ['#FFFFFF', '#1C1D1F'],
      // Added with the mark for a building on a shared lot (ruling R31), not in the spec's table.
      'look-shared': ['#2E6F8E', '#7FB8D4']
    };
    const got: Record<string, [string, string]> = {};
    for (const n of Object.keys(TOKENS.light) as TokenName[])
      if (n.startsWith('look-')) got[n] = [TOKENS.light[n], TOKENS.dark[n]];
    expect(got).toEqual(want);
    expect(LOOK_TOKENS).toEqual(Object.keys(want));
  });

  it.each(['light', 'dark'] as const)(
    "%s: the shared lot's building mark has 3:1 against land and differs from the other looks",
    (theme) => {
      const t = TOKENS[theme];
      expect(contrast(t['look-shared'], t.land)).toBeGreaterThanOrEqual(3);
      for (const n of LOOK_TOKENS)
        if (n !== 'look-shared') expect(t['look-shared'], n).not.toBe(t[n]);
    }
  );
});
