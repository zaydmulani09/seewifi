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

/** Absorbing boundary: graded, impedance-matched electric + magnetic loss. */
const SPONGE = /* glsl */ `
float spongeLoss(ivec2 p, ivec2 size, int n, float smax) {
  int d = min(min(p.x, p.y), min(size.x - 1 - p.x, size.y - 1 - p.y));
  if (d >= n) return 0.0;
  float t = float(n - d) / float(n);
  return smax * t * t * t;
}`;

export const FS_H = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uE;
uniform sampler2D uH;
uniform ivec2 uSize;
uniform int uSponge;
uniform float uSmax;
uniform float uS;
out vec2 o;
${SPONGE}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float ez  = texelFetch(uE, p, 0).r;
  float ezx = (p.x + 1 < uSize.x) ? texelFetch(uE, p + ivec2(1, 0), 0).r : 0.0;
  float ezy = (p.y + 1 < uSize.y) ? texelFetch(uE, p + ivec2(0, 1), 0).r : 0.0;
  vec2 h = texelFetch(uH, p, 0).rg;
  float b = spongeLoss(p, uSize, uSponge, uSmax) * uS * 0.5;
  float da = (1.0 - b) / (1.0 + b);
  float db = uS / (1.0 + b);
  o = vec2(da * h.x - db * (ezy - ez), da * h.y + db * (ezx - ez));
}`;

export const FS_E = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uE;
uniform sampler2D uH;
uniform sampler2D uMat;
uniform ivec2 uSize;
uniform int uSponge;
uniform float uSmax;
uniform float uS;
uniform float uA[8];
uniform float uInvEps[8];
uniform ivec2 uSrc;
uniform float uSrcAmp;
uniform float uPhase;
uniform float uK;
out vec2 o;
${SPONGE}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 e = texelFetch(uE, p, 0).rg;
  vec2 h = texelFetch(uH, p, 0).rg;
  float hyL = (p.x > 0) ? texelFetch(uH, p - ivec2(1, 0), 0).g : 0.0;
  float hxD = (p.y > 0) ? texelFetch(uH, p - ivec2(0, 1), 0).r : 0.0;
  int id = int(texelFetch(uMat, p, 0).r * 255.0 + 0.5);
  float a = uA[id] + spongeLoss(p, uSize, uSponge, uSmax) * uS * 0.5;
  float curl = (h.y - hyL) - (h.x - hxD);
  float ez = ((1.0 - a) * e.r + uInvEps[id] * curl) / (1.0 + a);
  if (id == 6) ez = 0.0; // perfect electric conductor
  ivec2 dp = p - uSrc;
  if (abs(dp.x) <= 2 && abs(dp.y) <= 2) {
    float r2 = float(dp.x * dp.x + dp.y * dp.y);
    ez += uSrcAmp * exp(-r2 / 1.2) * sin(uPhase);
  }
  float pw = e.g + uK * (ez * ez - e.g);
  o = vec2(ez, pw);
}`;

/** Shared helpers for anything that maps solver data to dBm. */
const DBM = /* glsl */ `
float log10(float x) { return log(x) * 0.4342944819; }
// 2D solver → 3D estimate: cylindrical spreading (1/r) is replaced by spherical (1/r²)
float physDbm(float pw, float rM, float p1m, float tx1m) {
  return tx1m + 10.0 * log10(max(pw, 1e-30) / p1m) - 10.0 * log10(max(rM, 1.0));
}
float naiveDbm(sampler2D t, vec2 uv) { return texture(t, uv).r * 130.0 - 130.0; }`;

export const FS_RENDER = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uE;
uniform sampler2D uMat;
uniform sampler2D uNaive;
uniform sampler2D uBg;
uniform float uBgAlpha;
uniform ivec2 uInt0;
uniform ivec2 uIntSize;
uniform vec2 uSrcCell;      // interior cells
uniform float uDx;          // metres per cell
uniform float uP1m;
uniform float uTx1m;
uniform int uMode;          // 0 waves · 1 signal · 2 hybrid · 3 compare
uniform float uSplit;
uniform float uGain;
uniform vec2 uPxCells;      // interior cells per screen pixel
uniform vec3 uMatColor[8];
uniform float uTime;
uniform float uSmoothCells;
uniform float uPxPerLambda;
in vec2 vUV;
out vec4 frag;
${DBM}
