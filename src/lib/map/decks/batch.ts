// The bridge decks on the graphics card: one mesh, one draw call unless some are left out.
import { linkProgram } from '../mesh/link-program';
import { tokenRgb, type Vec3 } from '../mesh/look';
import type { Theme } from '../types';
import { DECK_STRIDE, type DeckMesh, type DeckRange } from './build';
import {
  DECK_ATTR,
  DECK_FRAGMENT_SHADER,
  DECK_UNIFORMS,
  DECK_VERTEX_SHADER,
  type DeckUniformName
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
  /** The road's look; not read yet. */
  paint: Float32Array;
}

/** Owned by MeshLotsLayer; made again after a context loss. */
export class DeckBatch {
  readonly gpuBytes: number;
  readonly #gl: WebGL2RenderingContext;
  readonly #ranges: readonly DeckRange[];
  readonly #program: WebGLProgram;
  readonly #uniforms = {} as Record<DeckUniformName, WebGLUniformLocation | null>;
  readonly #vao: WebGLVertexArrayObject;
  readonly #buffers: WebGLBuffer[];
  #color: Vec3;

  /** Throws when the program does not compile. */
  constructor(gl: WebGL2RenderingContext, mesh: DeckMesh, theme: Theme) {
    this.#gl = gl;
    this.#ranges = mesh.bodyRanges;
    this.#color = tokenRgb(theme, 'deck');
    this.#program = linkProgram(gl, DECK_VERTEX_SHADER, DECK_FRAGMENT_SHADER, [], 'bridge decks');
    for (const name of DECK_UNIFORMS)
      this.#uniforms[name] = gl.getUniformLocation(this.#program, name);

    this.#vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.#vao);
    const vertices = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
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
    const body = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, body);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.body, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.#buffers = [vertices, body];
    this.gpuBytes = mesh.vertices.byteLength + mesh.body.byteLength;
  }

  setTheme(theme: Theme): void {
    this.#color = tokenRgb(theme, 'deck');
  }

  /** Draws every slab but those of the `replaced` structures. Returns how many. */
  draw(frame: DeckFrame, replaced: ReadonlySet<string>): number {
    const gl = this.#gl;
    const u = this.#uniforms;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    // as the tiles' fronts: y runs south
    gl.frontFace(gl.CW);
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(u.u_matrix, false, frame.matrix);
    gl.uniform1f(u.u_nudge, frame.nudge);
    gl.uniform1f(u.u_nudgeGoneM, frame.nudgeGoneM);
    gl.uniform3fv(u.u_lightDir, frame.light.dir as Vec3);
    gl.uniform1f(u.u_lightIntensity, frame.light.intensity);
    gl.uniform3fv(u.u_color, this.#color);
    gl.bindVertexArray(this.#vao);
    return this.#drawRanges(replaced);
  }

  /** One call for each run of decks between those left out. */
  #drawRanges(replaced: ReadonlySet<string>): number {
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
    for (const range of this.#ranges) {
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
    gl.deleteProgram(this.#program);
    gl.deleteVertexArray(this.#vao);
    for (const buffer of this.#buffers) gl.deleteBuffer(buffer);
  }
}
