/**
 * GLSL for the solver and the renderer.
 *
 * Grid layout (Yee lattice, TMz polarisation):
 *   Ez(i, j)   at cell centres            → texture E, channel r (channel g = running mean of Ez²)
 *   Hx(i, j+½) on the top edge of a cell  → texture H, channel r
 *   Hy(i+½, j) on the right edge          → texture H, channel g
 *
 * Units are normalised: c = 1, Δx = 1, η0 = 1, so Δt = S (the Courant number).
 */

export const VS_FULLSCREEN = /* glsl */ `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
