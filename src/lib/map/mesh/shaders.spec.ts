import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '$lib/data/manifest';
import { WALL_LIGHT_FLOOR } from '$lib/solids/wall-light';
import { buildStyle } from '../style';
import { lightUniform } from './look';
import { FILL_EXTRUSION_LIGHT_GLSL, FRAGMENT_SHADER, VERTEX_SHADER } from './shaders';

/**
 * The lines a program compiled with `defines` keeps: `#ifdef`, `#ifndef`, `#else` and `#endif`
 * resolved (the only conditionals the mesh shaders use), every other line as written.
 */
function activeSource(source: string, defines: readonly string[]): string {
  const kept: string[] = [];
  const stack: boolean[] = [];
  const active = () => stack.every((s) => s);
  for (const line of source.split('\n')) {
    const t = line.trim();
    const cond = /^#(ifdef|ifndef)\s+(\w+)/.exec(t);
    if (cond) {
      const defined = defines.includes(cond[2]);
      stack.push(cond[1] === 'ifdef' ? defined : !defined);
    } else if (t.startsWith('#else')) {
      stack[stack.length - 1] = !stack[stack.length - 1];
    } else if (t.startsWith('#endif')) {
      stack.pop();
    } else if (/^#(if|elif)\b/.test(t)) {
      throw new Error(`activeSource: unsupported conditional ${t}`);
    } else if (active()) {
      kept.push(line);
    }
  }
  expect(stack).toEqual([]);
  return kept.join('\n');
}

describe('the mesh shaders', () => {
  it('the tile program reads no normal; the model program still does', () => {
    expect(activeSource(VERTEX_SHADER, [])).not.toMatch(/a_normal/);
    expect(activeSource(VERTEX_SHADER, ['PICK'])).not.toMatch(/a_normal/);
    expect(activeSource(VERTEX_SHADER, ['MODEL'])).toMatch(/in vec3 a_normal/);
    // derivedNormal(p) takes dFdx and dFdy of the point it is given: the tile-local one.
    expect(activeSource(FRAGMENT_SHADER, [])).toMatch(/cross\(dFdx\(p\), dFdy\(p\)\)/);
    expect(activeSource(FRAGMENT_SHADER, [])).toMatch(/derivedNormal\(v_tilePos\)/);
    // The pick pass lights nothing.
    expect(activeSource(FRAGMENT_SHADER, ['PICK'])).not.toMatch(/dFdx|fillExtrusionLit\(/);
  });

  it('the smooth tile program lights by the stored normal and derives none', () => {
    expect(activeSource(VERTEX_SHADER, ['SMOOTH'])).toMatch(/in vec3 a_normal/);
    const fragment = activeSource(FRAGMENT_SHADER, ['SMOOTH']);
    expect(fragment).toMatch(/vec3 n = normalize\(v_normal\);/);
    expect(fragment).not.toMatch(/dFdx|v_tilePos/);
  });

  it('derives the normal before any fragment is discarded', () => {
    const tile = activeSource(FRAGMENT_SHADER, []);
    const main = tile.slice(tile.indexOf('void main()'));
    expect(main.indexOf('derivedNormal(v_tilePos)')).toBeGreaterThan(0);
    expect(main.indexOf('derivedNormal(v_tilePos)')).toBeLessThan(main.search(/\bdiscard;/));
  });

  it('applies the wall gradient below WALL_NORMAL_Z', () => {
    expect(FILL_EXTRUSION_LIGHT_GLSL).toContain('abs(n.z) < 0.1');
  });

  it.each(['light', 'dark'] as const)(
    "gives a wall no less light than the towers' walls are stored with, in the %s theme",
    (theme) => {
      const manifest = parseManifest(
        JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8'))
      );
      const { light } = buildStyle(manifest, theme);
      // a style that names no light has MapLibre's own
      expect(light).toBeUndefined();
      const { intensity } = lightUniform(light, 0);
      expect(FILL_EXTRUSION_LIGHT_GLSL).toContain('return clamp(gradient, darkest, 1.0);');
      const floor = /float darkest = mix\(([\d.]+), ([\d.]+), 1\.0 - u_lightIntensity\);/;
      const [strong, none] = floor.exec(FILL_EXTRUSION_LIGHT_GLSL)!.slice(1).map(Number);
      expect(strong + (none - strong) * (1 - intensity)).toBeCloseTo(WALL_LIGHT_FLOOR, 12);
    }
  );

  it("reads a face's gradient only on a wall, so the packer may change a flat face's", () => {
    // the tile pass hands v_gradient to fillExtrusionLit and nowhere else
    for (const defines of [[], ['SMOOTH']]) {
      const lines = activeSource(FRAGMENT_SHADER, defines).split('\n');
      const reads = lines.filter((l) => /\bv_gradient\b/.test(l) && !/^\s*in /.test(l));
      expect(reads.map((l) => l.trim())).toEqual([
        'vec4 color = vec4(fillExtrusionLit(v_base, n, v_gradient), 1.0);'
      ]);
    }
    // fillExtrusionLit reads its gradient inside the wall test only
    const body = FILL_EXTRUSION_LIGHT_GLSL.slice(
      FILL_EXTRUSION_LIGHT_GLSL.indexOf('vec3 fillExtrusionLit(')
    );
    const wallBlock = /if \(abs\(n\.z\) < 0\.1\) \{[^}]*\}/;
    expect(body).toMatch(wallBlock);
    const outside = body.replace(wallBlock, '').replace(/^vec3 fillExtrusionLit\([^)]*\)/, '');
    expect(outside).not.toMatch(/\bgradient\b/);
  });
});
