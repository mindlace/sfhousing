// The bridge decks on the graphics card: one mesh in four passes, slabs, their landings, casings and
// fills, each one draw call unless some decks are left out. A pick draws the slabs alone.
import { depthNudge } from '../ground/depth';
import { metersPerPixel } from '../height/labels';
import { linkProgram } from '../mesh/link-program';
import { tokenRgb, type Vec3 } from '../mesh/look';
import type { Theme } from '../types';
import { DECK_STRIDE, type DeckMesh, type DeckRange } from './build';
import {
  DECK_ATTR,
  DECK_FRAGMENT_SHADER,
  DECK_PAINT_FRAGMENT_SHADER,
  DECK_PAINT_UNIFORMS,
  DECK_PAINT_VERTEX_SHADER,
  DECK_PICK_FRAGMENT_SHADER,
  DECK_PICK_UNIFORMS,
  DECK_UNIFORMS,
  DECK_VERTEX_SHADER
} from './shaders';

export interface DeckFrame {
  /** MODEL_REF_TILE's. */
  matrix: Float32Array;
  /** `lightUniform`'s. */
  light: { dir: ArrayLike<number>; intensity: number };
  /** `depthNudge` for the ground's nearerShare: what draws a deck on the ground nearer. */
  nudge: number;
  /** The height over the ground where the nudge is gone. */
  nudgeGoneM: number;
  /** `deckPaintAt`'s at this zoom, in the metres of `metersPerPixel`. */
  paint: Float32Array;
  /** The map's own, as MapLibre takes for its lines; not the steady one. */
  zoom: number;
  pitchDeg: number;
  /** Canvas pixels in a CSS one. */
  pixelRatio: number;
  /** Clip w at the map's centre. */
  centreW: number;
}

/**
 * The paint is drawn as if this much nearer the eye than its slab: over both slabs where two of one
 * freeway overlap, under a deck a level up.
 */
const PAINT_NEARER_M = 0.6;
/**
 * Two slabs drawn wide over uneven ground are not quite as much nearer as each other, so far out the
 * paint is drawn at least this share of `nudgeGoneM` over them, straight up: 1.2 m at zoom 12.2 and
 * 0.7 at 13. On even ground a road 3 m under a deck stays hidden; beside a wall or a step a faint
 * line of it can show at the upper deck's edge.
 */
const PAINT_OVER_SHARE = 1 / 16;
/** The most a pixel's share of the ground is taken to stretch with the pitch, for the soft edge. */
const MAX_STRETCH = 6;

type Uniforms<Name extends string> = Record<Name, WebGLUniformLocation | null>;
function uniformsOf<Name extends string>(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  names: readonly Name[]
): Uniforms<Name> {
  const at = names.map((name) => [name, gl.getUniformLocation(program, name)]);
  return Object.fromEntries(at) as Uniforms<Name>;
}

/** Owned by MeshLotsLayer; made again after a context loss. */
export class DeckBatch {
  readonly gpuBytes: number;
  readonly #gl: WebGL2RenderingContext;
  readonly #bodyRanges: readonly DeckRange[];
  readonly #paintRanges: readonly DeckRange[];
  readonly #program: WebGLProgram;
  readonly #uniforms: Uniforms<(typeof DECK_UNIFORMS)[number]>;
  readonly #paintProgram: WebGLProgram;
  readonly #paintUniforms: Uniforms<(typeof DECK_PAINT_UNIFORMS)[number]>;
  readonly #pickProgram: WebGLProgram;
  readonly #pickUniforms: Uniforms<(typeof DECK_PICK_UNIFORMS)[number]>;
  readonly #vao: WebGLVertexArrayObject;
  readonly #vertices: WebGLBuffer;
  readonly #body: WebGLBuffer;
  readonly #paint: WebGLBuffer;
  #color: Vec3;

  /** Throws when a program does not compile. */
  constructor(gl: WebGL2RenderingContext, mesh: DeckMesh, theme: Theme) {
    this.#gl = gl;
    this.#bodyRanges = mesh.bodyRanges;
    this.#paintRanges = mesh.paintRanges;
    this.#color = tokenRgb(theme, 'deck');
    this.#program = linkProgram(gl, DECK_VERTEX_SHADER, DECK_FRAGMENT_SHADER, [], 'bridge decks');
    this.#uniforms = uniformsOf(gl, this.#program, DECK_UNIFORMS);
    this.#paintProgram = linkProgram(
      gl,
      DECK_PAINT_VERTEX_SHADER,
      DECK_PAINT_FRAGMENT_SHADER,
      [],
      'bridge deck paint'
    );
    this.#paintUniforms = uniformsOf(gl, this.#paintProgram, DECK_PAINT_UNIFORMS);
    this.#pickProgram = linkProgram(
      gl,
      DECK_VERTEX_SHADER,
      DECK_PICK_FRAGMENT_SHADER,
      [],
      'bridge deck pick'
    );
    this.#pickUniforms = uniformsOf(gl, this.#pickProgram, DECK_PICK_UNIFORMS);

    this.#vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.#vao);
    this.#vertices = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#vertices);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    const floats = (location: number, count: number, offset: number) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, count, gl.FLOAT, false, DECK_STRIDE, offset);
    };
    floats(DECK_ATTR.centre, 2, 0);
    floats(DECK_ATTR.side, 2, 8);
    floats(DECK_ATTR.widthM, 1, 16);
    floats(DECK_ATTR.heights, 2, 20);
    floats(DECK_ATTR.unitsPerM, 1, 32);
    floats(DECK_ATTR.alongM, 1, 28);
    floats(DECK_ATTR.risePerM, 1, 40);
    floats(DECK_ATTR.landings, 2, 44);
    gl.enableVertexAttribArray(DECK_ATTR.kinds);
    gl.vertexAttribIPointer(DECK_ATTR.kinds, 4, gl.UNSIGNED_BYTE, DECK_STRIDE, 36);
    const indices = (data: Uint32Array) => {
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return buffer;
    };
    this.#body = indices(mesh.body);
    this.#paint = indices(mesh.paint);
    gl.bindVertexArray(null);
    this.gpuBytes = mesh.vertices.byteLength + mesh.body.byteLength + mesh.paint.byteLength;
  }

  setTheme(theme: Theme): void {
    this.#color = tokenRgb(theme, 'deck');
  }

  /** Draws every deck but those of the `replaced` structures. Returns how many. */
  draw(frame: DeckFrame, replaced: ReadonlySet<string>): number {
    this.#begin();
    this.#drawSlabs(frame, replaced);
    return this.#drawPaint(frame, replaced);
  }

  /**
   * The slabs into a pick's target, all as PICK_DECK_ID and `frame.nudge` nearer; a deck with none
   * has nothing to press.
   */
  pick(frame: DeckFrame, replaced: ReadonlySet<string>): void {
    const gl = this.#gl;
    const u = this.#pickUniforms;
    this.#begin();
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(this.#pickProgram);
    this.#setShared(u, frame);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#body);
    this.#drawRanges(this.#bodyRanges, replaced);
  }

  #begin(): void {
    const gl = this.#gl;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    // as the tiles' fronts: y runs south
    gl.frontFace(gl.CW);
    gl.bindVertexArray(this.#vao);
  }

  #setShared(
    u: Uniforms<'u_matrix' | 'u_nudge' | 'u_nudgeGoneM' | 'u_paint'>,
    frame: DeckFrame
  ): void {
    const gl = this.#gl;
    gl.uniformMatrix4fv(u.u_matrix, false, frame.matrix);
    gl.uniform1f(u.u_nudge, frame.nudge);
    gl.uniform1f(u.u_nudgeGoneM, frame.nudgeGoneM);
    gl.uniform4fv(u.u_paint, frame.paint);
  }

  /**
   * The slabs, then the ends that fade into the ground: over whatever slab lies under them, and with
   * no depth left, so that they hide nothing.
   */
  #drawSlabs(frame: DeckFrame, replaced: ReadonlySet<string>): void {
    const gl = this.#gl;
    const u = this.#uniforms;
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(this.#program);
    this.#setShared(u, frame);
    gl.uniform3fv(u.u_lightDir, frame.light.dir as Vec3);
    gl.uniform1f(u.u_lightIntensity, frame.light.intensity);
    gl.uniform3fv(u.u_color, this.#color);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#body);
    gl.uniform1i(u.u_fading, 0);
    this.#drawRanges(this.#bodyRanges, replaced);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1i(u.u_fading, 1);
    this.#drawRanges(this.#bodyRanges, replaced);
  }

  /** Every casing, then every fill, as the ground's casings lie under all its fills; no depth left. */
  #drawPaint(frame: DeckFrame, replaced: ReadonlySet<string>): number {
    const gl = this.#gl;
    const u = this.#paintUniforms;
    const { zoom, pixelRatio, centreW } = frame;
    const metresPerPixel = metersPerPixel(zoom);
    const pixelM = metresPerPixel / pixelRatio;
    const stretch = Math.min(1 / Math.cos((frame.pitchDeg * Math.PI) / 180), MAX_STRETCH);
    const nearerM = Math.max(PAINT_NEARER_M, PAINT_OVER_SHARE * frame.nudgeGoneM * stretch);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.#paintProgram);
    this.#setShared(u, frame);
    gl.uniform1f(u.u_pixelM, pixelM);
    gl.uniform2f(u.u_reach, pixelM / 2, (pixelM * stretch) / (2 * centreW));
    // a canvas pixel at the whole zoom the dashes are laid out for
    gl.uniform1f(u.u_dashEdgeM, pixelM * 2 ** (zoom - Math.floor(zoom)));
    // Depth is A + B / w (depthNudge), and a share of a half gives B; w is in CSS pixels.
    gl.uniform2f(u.u_nearer, depthNudge(frame.matrix, 0.5), nearerM / metresPerPixel);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#paint);
    let decks = 0;
    for (const pass of [0, 1]) {
      gl.uniform1ui(u.u_pass, pass);
      decks = this.#drawRanges(this.#paintRanges, replaced);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    return decks;
  }

  /** One call for each run of decks between those left out. Returns how many decks. */
  #drawRanges(ranges: readonly DeckRange[], replaced: ReadonlySet<string>): number {
    const gl = this.#gl;
    let decks = 0;
    let from = 0;
    let to = 0;
    const flush = () => {
      if (to > from)
        gl.drawElements(
          gl.TRIANGLES,
          to - from,
          gl.UNSIGNED_INT,
          from * Uint32Array.BYTES_PER_ELEMENT
        );
    };
    for (const range of ranges) {
      if (range.structure !== null && replaced.has(range.structure)) continue;
      if (range.from !== to) {
        flush();
        from = range.from;
      }
      to = range.from + range.count;
      decks++;
    }
    flush();
    return decks;
  }

  free(): void {
    const gl = this.#gl;
    for (const program of [this.#program, this.#paintProgram, this.#pickProgram])
      gl.deleteProgram(program);
    gl.deleteVertexArray(this.#vao);
    for (const buffer of [this.#vertices, this.#body, this.#paint]) gl.deleteBuffer(buffer);
  }
}
