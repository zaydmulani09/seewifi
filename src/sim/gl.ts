/** Small WebGL2 helpers. No abstractions beyond what the solver needs. */

export interface Program {
  prog: WebGLProgram;
  uni: Record<string, WebGLUniformLocation | null>;
}

export function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('createShader failed');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? '';
    gl.deleteShader(sh);
    throw new Error(`shader compile failed:\n${log}\n---\n${src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n')}`);
  }
  return sh;
}

export function program(gl: WebGL2RenderingContext, vs: string, fs: string, uniforms: string[]): Program {
  const prog = gl.createProgram();
  if (!prog) throw new Error('createProgram failed');
  const v = compile(gl, gl.VERTEX_SHADER, vs);
  const f = compile(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(prog, v);
  gl.attachShader(prog, f);
  gl.linkProgram(prog);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? '';
    gl.deleteProgram(prog);
    throw new Error(`program link failed: ${log}`);
  }
  const uni: Record<string, WebGLUniformLocation | null> = {};
  for (const u of uniforms) uni[u] = gl.getUniformLocation(prog, u);
  return { prog, uni };
}

export interface FloatFormats {
  /** true when 32-bit float colour buffers are renderable */
  full: boolean;
  rg: { internal: number; type: number };
  r: { internal: number; type: number };
  rgba: { internal: number; type: number };
}

export function floatFormats(gl: WebGL2RenderingContext): FloatFormats {
  if (gl.getExtension('EXT_color_buffer_float')) {
    return {
      full: true,
      rg: { internal: gl.RG32F, type: gl.FLOAT },
      r: { internal: gl.R32F, type: gl.FLOAT },
      rgba: { internal: gl.RGBA32F, type: gl.FLOAT },
    };
  }
  if (gl.getExtension('EXT_color_buffer_half_float')) {
    return {
      full: false,
      rg: { internal: gl.RG16F, type: gl.HALF_FLOAT },
      r: { internal: gl.R16F, type: gl.HALF_FLOAT },
      rgba: { internal: gl.RGBA16F, type: gl.HALF_FLOAT },
    };
  }
  throw new Error('This browser cannot render to floating-point textures (EXT_color_buffer_float missing).');
}

export function texture(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  internal: number,
  format: number,
  type: number,
  data: ArrayBufferView | null = null,
  filter: number = gl.NEAREST,
): WebGLTexture {
  const t = gl.createTexture();
  if (!t) throw new Error('createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
  return t;
}

export function framebuffer(gl: WebGL2RenderingContext, tex: WebGLTexture): WebGLFramebuffer {
  const fb = gl.createFramebuffer();
  if (!fb) throw new Error('createFramebuffer failed');
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`framebuffer incomplete: 0x${status.toString(16)}`);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return fb;
}

/** IEEE 754 half → float, for readPixels on half-float targets. */
export function halfToFloat(h: number): number {
  const s = (h & 0x8000) ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * Math.pow(2, e - 15) * (1 + f / 1024);
}
