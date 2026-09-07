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

vec2 sampleE(vec2 c) {
  vec2 g = vec2(uInt0) + c - 0.5;
  vec2 f = fract(g);
  ivec2 i = ivec2(floor(g));
  vec2 a = texelFetch(uE, i, 0).rg;
  vec2 b = texelFetch(uE, i + ivec2(1, 0), 0).rg;
  vec2 cc = texelFetch(uE, i + ivec2(0, 1), 0).rg;
  vec2 d = texelFetch(uE, i + ivec2(1, 1), 0).rg;
  return mix(mix(a, b, f.x), mix(cc, d, f.x), f.y);
}
int matAt(vec2 c) {
  ivec2 i = uInt0 + ivec2(floor(c));
  return int(texelFetch(uMat, i, 0).r * 255.0 + 0.5);
}
float insideAt(vec2 c) {
  ivec2 i = uInt0 + ivec2(floor(c));
  return texelFetch(uMat, i, 0).g;
}
vec3 heat(float dbm) {
  // dBm → colour. Stops chosen so “good enough for video” (≈ −67) sits at orange/yellow.
  vec3 c0 = vec3(0.043, 0.051, 0.071);  // < −95 dead
  vec3 c1 = vec3(0.290, 0.110, 0.620);  // −84 violet
  vec3 c2 = vec3(0.937, 0.267, 0.267);  // −74 red
  vec3 c3 = vec3(0.984, 0.573, 0.235);  // −64 orange
  vec3 c4 = vec3(0.992, 0.878, 0.278);  // −52 yellow
  vec3 c5 = vec3(0.290, 0.871, 0.502);  // −40 green
  vec3 c6 = vec3(0.640, 1.000, 0.760);  // −30 bright mint
  float t = clamp((dbm + 95.0) / 65.0, 0.0, 1.0);
  float s = t * 6.0;
  vec3 c = mix(c0, c1, clamp(s, 0.0, 1.0));
  c = mix(c, c2, clamp(s - 1.0, 0.0, 1.0));
  c = mix(c, c3, clamp(s - 2.0, 0.0, 1.0));
  c = mix(c, c4, clamp(s - 3.0, 0.0, 1.0));
  c = mix(c, c5, clamp(s - 4.0, 0.0, 1.0));
  c = mix(c, c6, clamp(s - 5.0, 0.0, 1.0));
  return c;
}
// local mean of Ez² over ~half a wavelength: what a phone would report after
// moving a few centimetres, rather than the exact standing-wave fringe
float smoothPower(vec2 c) {
  float s = uSmoothCells;
  float acc = 0.0;
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++)
      acc += sampleE(c + vec2(float(i), float(j)) * s).g;
  return acc / 9.0;
}
void main() {
  vec2 c = vUV * vec2(uIntSize);
  vec2 e = sampleE(c);
  float rM = length(c - uSrcCell) * uDx;
  float dbm = physDbm(smoothPower(c), rM, uP1m, uTx1m);
  float naive = naiveDbm(uNaive, vUV);
  int id = matAt(c);
  float inside = insideAt(c);
  vec3 floorCol = vec3(0.043, 0.051, 0.071);

  // wave amplitude, log-compressed and normalised to the 1 m field
  float eRef = sqrt(2.0 * uP1m);
  float w = e.r / eRef * uGain;
  w = asinh(w) / asinh(uGain);
  w = clamp(w, -1.0, 1.0);

  vec3 col;
  if (uMode == 0) {
    vec3 tint = w < 0.0 ? vec3(0.18, 0.45, 1.0) : vec3(1.0, 0.70, 0.30);
    float m = pow(abs(w), 0.85);
    vec3 ripple = mix(floorCol, tint, m);
    ripple = mix(ripple, vec3(1.0), smoothstep(0.8, 1.0, abs(w)) * 0.55);
    // when a wavelength is only a few pixels the carrier aliases; show the envelope instead
    float amp = sqrt(2.0 * smoothPower(c)) / eRef * uGain;
    amp = clamp(asinh(amp) / asinh(uGain), 0.0, 1.0);
    vec3 env = mix(floorCol, vec3(1.0, 0.72, 0.34), pow(amp, 0.9));
    env = mix(env, vec3(1.0), smoothstep(0.85, 1.0, amp) * 0.5);
    col = mix(env, ripple, smoothstep(4.0, 9.0, uPxPerLambda));
  } else if (uMode == 1) {
    col = heat(dbm);
  } else if (uMode == 2) {
    col = heat(dbm);
    float rip = 0.42 * smoothstep(4.0, 12.0, uPxPerLambda); // fade the ripples when a wavelength is only a few pixels
    col *= 1.0 + rip * w;
    col = mix(col, vec3(1.0), smoothstep(0.8, 1.0, w) * 0.6 * rip);
  } else {
    float useNaive = step(uSplit, vUV.x);
    col = heat(mix(dbm, naive, useNaive));
    col *= 1.0 + 0.35 * smoothstep(4.0, 12.0, uPxPerLambda) * w * (1.0 - useNaive);
  }
  if (uMode != 0 && inside < 0.5 && id == 0) col = mix(col, floorCol, 0.72);

  // 1 m grid on the floor
  if (id == 0) {
    vec2 pm = c * uDx;
    vec2 g = min(fract(pm), 1.0 - fract(pm));
    vec2 pxM = uPxCells * uDx;
    float line = max(step(g.x, pxM.x * 0.6), step(g.y, pxM.y * 0.6));
    col += line * 0.045;
  }

  // floor-plan image under everything (tracing aid)
  if (uBgAlpha > 0.0 && id == 0) {
    vec3 bg = texture(uBg, vec2(vUV.x, 1.0 - vUV.y)).rgb;
    col = mix(col, bg, uBgAlpha * 0.5);
  }

  // walls
  if (id != 0) {
    vec3 wc = uMatColor[id];
    float alpha = (id == 5) ? 0.55 : 0.84;
    col = mix(col, wc, alpha);
    // crisp outline where the material changes
    vec2 px = uPxCells;
    bool edge = matAt(c + vec2(px.x, 0.0)) != id || matAt(c - vec2(px.x, 0.0)) != id ||
                matAt(c + vec2(0.0, px.y)) != id || matAt(c - vec2(0.0, px.y)) != id;
    if (edge) col *= 0.55;
    if (id == 6) {
      float stripe = step(0.5, fract((c.x + c.y) * uDx * 12.0));
      col *= 0.9 + 0.1 * stripe;
    }
  }

  if (uMode == 3) {
    // uPxCells.x is interior cells per screen pixel → uv distance in pixels
    float dpx = abs(vUV.x - uSplit) * float(uIntSize.x) / uPxCells.x;
    if (dpx < 1.2) col = vec3(1.0);
    else if (dpx < 2.4) col = mix(col, vec3(0.0), 0.5);
  }
  frag = vec4(col, 1.0);
}`;

/** Distance-based "planner app" model: FSPL + fixed dB per wall crossing along the straight line. */
export const FS_NAIVE = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uMat;
uniform ivec2 uInt0;
uniform ivec2 uIntSize;
uniform vec2 uSrcCell;
uniform float uLoss[8];
uniform float uDx;
uniform float uTx1m;
in vec2 vUV;
out vec4 o;
${DBM}
void main() {
  vec2 pc = vUV * vec2(uIntSize);
  vec2 d = pc - uSrcCell;
  float L = length(d);
  float dbm = uTx1m - 20.0 * log10(max(L * uDx, 1.0));
  int n = int(min(L, 4000.0));
  vec2 stepv = d / float(max(n, 1));
  vec2 q = uSrcCell;
  int prev = 0;
  int lastCounted = 0;
  float sinceLast = 1e9;
  float cooldown = 0.35 / uDx; // a wall skimmed at a grazing angle still counts once
  float loss = 0.0;
  for (int k = 0; k < 4000; k++) {
    if (k >= n) break;
    q += stepv;
    sinceLast += 1.0;
    int id = int(texelFetch(uMat, uInt0 + ivec2(floor(q)), 0).r * 255.0 + 0.5);
    if (id != prev && id != 0 && (id != lastCounted || sinceLast > cooldown)) {
      loss += uLoss[id];
      lastCounted = id;
      sinceLast = 0.0;
    }
    prev = id;
  }
  // encode dBm into 8 bits: v = (dbm + 130) / 130 → 0.5 dB steps, filters on every GPU
  o = vec4(clamp((dbm - loss + 130.0) / 130.0, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

/** Low-res readback: (physics dBm, inside flag, naive dBm, material id). */
export const FS_STATS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uE;
uniform sampler2D uMat;
uniform sampler2D uNaive;
uniform ivec2 uInt0;
uniform ivec2 uIntSize;
uniform vec2 uSrcCell;
uniform float uDx;
uniform float uP1m;
uniform float uTx1m;
uniform float uSmoothCells;
in vec2 vUV;
out vec4 o;
${DBM}
void main() {
  vec2 c = vUV * vec2(uIntSize);
  ivec2 i = uInt0 + ivec2(floor(c));
  vec2 m = texelFetch(uMat, i, 0).rg;
  int s = int(uSmoothCells + 0.5);
  float pw = 0.0;
  for (int b = -1; b <= 1; b++)
    for (int a = -1; a <= 1; a++)
      pw += texelFetch(uE, i + ivec2(a * s, b * s), 0).g;
  pw /= 9.0;
  float rM = length(c - uSrcCell) * uDx;
  float dbm = physDbm(pw, rM, uP1m, uTx1m);
  o = vec4(dbm, m.g, naiveDbm(uNaive, vUV), m.r * 255.0);
}`;
