/** Small WebGL2 helpers. No abstractions beyond what the solver needs. */

export interface Program {
  prog: WebGLProgram;
  uni: Record<string, WebGLUniformLocation | null>;
}
