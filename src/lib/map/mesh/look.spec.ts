import { describe, expect, it } from 'vitest';
import { TOKENS } from '../palette';
import { skySpec } from '../style';
import { appearanceColor } from '../appearance';
import { GHOST_ALPHA } from '../timelapse/constants';
import { TYPOLOGY_ORDER } from '../types';
import { fadeForZoom, fogRange, lightUniform, meshLook, simLook, tokenRgb } from './look';

describe('mesh look', () => {
  it('highlight is the rgba token composited over existing', () => {
    const [er] = tokenRgb('light', 'existing');
    expect(er).toBeCloseTo(0xd6 / 255, 5);
    expect(meshLook('light').palette[3]).toBeCloseTo(er + 0.45 * (1 - er), 5);
  });
  it('dark highlight uses the dark alpha over the dark existing', () => {
    const [er] = tokenRgb('dark', 'existing');
    expect(meshLook('dark').palette[3]).toBeCloseTo(er + 0.3 * (1 - er), 5);
  });
  it('palette has 8 rgb entries, the rest unassigned (existing)', () => {
    const { palette, existing } = meshLook('light');
    expect(palette.length).toBe(24);
    for (let i = 2; i < 8; i++)
      expect(Array.from(palette.slice(i * 3, i * 3 + 3))).toEqual(
        existing.map((v) => Math.fround(v))
      );
  });
  it('fog colour is the sky fog colour, per theme', () => {
    for (const t of ['light', 'dark'] as const) {
      expect(meshLook(t).fog).toEqual(tokenRgb(t, 'fog'));
      expect(skySpec(t)['fog-color']).toBe(TOKENS[t].fog);
      expect(skySpec(t)['sky-color']).toBe(TOKENS[t].sky);
    }
  });
  it("MapLibre's default light at bearing 0", () => {
    const { dir, intensity } = lightUniform(undefined, 0);
    expect(dir[0]).toBeCloseTo(0.2875, 3);
    expect(dir[1]).toBeCloseTo(-0.498, 3);
    expect(dir[2]).toBeCloseTo(0.996, 3);
    expect(intensity).toBe(0.5);
  });
  it('a viewport light turns with the bearing; a map light does not', () => {
    const base = lightUniform(undefined, 0).dir;
    const turned = lightUniform(undefined, 90).dir;
    expect(turned[0]).toBeCloseTo(-base[1], 5);
    expect(turned[1]).toBeCloseTo(base[0], 5);
    expect(turned[2]).toBeCloseTo(base[2], 5);
    const map0 = lightUniform({ anchor: 'map' }, 0).dir;
    const map90 = lightUniform({ anchor: 'map' }, 90).dir;
    expect(map90).toEqual(map0);
    expect(map0).toEqual(base);
  });
  it('light position and intensity are honoured', () => {
    const { dir, intensity } = lightUniform({ position: [1, 0, 0], intensity: 0.8 }, 0);
    expect(dir[2]).toBeCloseTo(1, 5);
    expect(intensity).toBe(0.8);
  });
  it('fade is 0 at z12, 0.5 at z12.5, 1 from z13', () => {
    expect([11, 12, 12.5, 13, 16].map(fadeForZoom)).toEqual([0, 0, 0.5, 1, 1]);
  });
  it('fog is the last 30% of a draw distance of 5 camera-to-centre distances', () => {
    const [start, end] = fogRange(384);
    expect(end).toBe(1920);
    expect(start).toBeCloseTo(1344, 6);
  });
  it('the fog band starts past the farthest ground a pitch-60 view shows', () => {
    // MapLibre's farZ at pitch 60 is 1013.48 for a centre distance of 384 (1.01 × the far ground).
    expect(fogRange(384)[0]).toBeGreaterThan(1013.48 / 1.01);
  });
  it('simLook: appearance entries are appearanceColor; tints are the tl-ghost tokens', () => {
    for (const theme of ['light', 'dark'] as const) {
      const look = simLook(theme);
      expect(look.appearance.length).toBe(48 * 3);
      for (let t = 0; t < 6; t++)
        for (let code = 0; code < 8; code++) {
          const i = (t * 8 + code) * 3;
          const got = Array.from(look.appearance.slice(i, i + 3));
          const want = [0, 1, 2, 4, 5, 6].includes(code)
            ? appearanceColor(theme, TYPOLOGY_ORDER[t], code)
                .slice(0, 3)
                .map((v) => Math.fround(v / 255))
            : [0, 0, 0];
          expect(got, `${theme} ${TYPOLOGY_ORDER[t]} ${code}`).toEqual(want);
        }
      expect(look.tints).toEqual({
        planning: tokenRgb(theme, 'tl-ghost-planning'),
        permit: tokenRgb(theme, 'tl-ghost-permit'),
        ready: tokenRgb(theme, 'tl-ghost-ready'),
        dying: tokenRgb(theme, 'tl-ghost-dying')
      });
      expect(look.tints.dying).toEqual(
        [1, 3, 5].map((o) => parseInt(TOKENS[theme]['tl-ghost-dying'].slice(o, o + 2), 16) / 255)
      );
      expect(look.ghostAlpha).toBe(GHOST_ALPHA[theme]);
    }
  });
});
