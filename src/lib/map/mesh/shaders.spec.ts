import { describe, expect, it } from 'vitest';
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

  it('derives the normal before any fragment is discarded', () => {
    const tile = activeSource(FRAGMENT_SHADER, []);
    const main = tile.slice(tile.indexOf('void main()'));
    expect(main.indexOf('derivedNormal(v_tilePos)')).toBeGreaterThan(0);
    expect(main.indexOf('derivedNormal(v_tilePos)')).toBeLessThan(main.search(/\bdiscard;/));
  });

  it('applies the wall gradient below WALL_NORMAL_Z', () => {
    expect(FILL_EXTRUSION_LIGHT_GLSL).toContain('abs(n.z) < 0.1');
  });
});
