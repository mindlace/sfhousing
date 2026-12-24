import { withDefines } from './shaders';

/** Compiles and links one program; throws with the info log on failure (deleting what it made). */
export function linkProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string,
  defines: string[],
  label: string
): WebGLProgram {
  const made: WebGLShader[] = [];
  const shader = (type: number, source: string): WebGLShader => {
    const s = gl.createShader(type)!;
    made.push(s);
    gl.shaderSource(s, withDefines(source, defines));
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      for (const m of made) gl.deleteShader(m);
      throw new Error(`${label} shader (${defines.join(' ')}): ${gl.getShaderInfoLog(s)}`);
    }
    return s;
  };
  const vs = shader(gl.VERTEX_SHADER, vsSource);
  const fs = shader(gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`${label} program (${defines.join(' ')}): ${log}`);
  }
  return program;
}
