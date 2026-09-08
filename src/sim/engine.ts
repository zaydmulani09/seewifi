/**
 * 2D FDTD solver (Yee lattice, TMz) running as WebGL2 fragment passes.
 *
 * One time step = two passes: H ← curl E, then E ← curl H (with material loss,
 * a soft CW source at the router, and a running mean of Ez² for the signal map).
 */
import { FS_E, FS_H, FS_NAIVE, FS_RENDER, FS_STATS, VS_FULLSCREEN } from './shaders';
import { C0, MATERIALS, computeCoefs } from './materials';
import { floatFormats, framebuffer, halfToFloat, program, texture, type FloatFormats, type Program } from './gl';

export const COURANT = 0.7; // < 1/√2, the 2D stability limit
export const SPONGE_CELLS = 20;
export const TX_1M_DBM = -30; // typical phone reading 1 m from a consumer router

export interface GridSpec {
  wM: number;
  hM: number;
  fGHz: number;
  /** metres per cell */
  dx: number;
  /** cells per free-space wavelength */
  cpw: number;
  /** interior cells */
  ix: number;
  iy: number;
  /** full grid incl. absorbing border */
  nx: number;
  ny: number;
  sponge: number;
  /** seconds per time step */
  dt: number;
}

/**
 * Choose a grid for a room size, frequency and cell budget. Resolution is
 * capped at 12 cells/λ and floored at 4: below that the Yee scheme is not
 * worth running, so a tiny budget is exceeded rather than honoured.
 */
export function planGrid(wM: number, hM: number, fGHz: number, maxCells: number, sponge = SPONGE_CELLS): GridSpec {
  const lambda = C0 / (fGHz * 1e9);
  // resolve at least 12 cells/λ if the budget allows, never fewer than 4
  let dx = lambda / 12;
  const fits = (d: number) => (Math.round(wM / d) + 2 * sponge) * (Math.round(hM / d) + 2 * sponge) <= maxCells;
  if (!fits(dx)) {
    // solve (w/dx + 2s)(h/dx + 2s) = maxCells for dx (bisection is simplest and exact enough)
    let lo = dx, hi = lambda / 4;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid; else lo = mid;
    }
    dx = hi;
  }
  const ix = Math.max(8, Math.round(wM / dx));
  const iy = Math.max(8, Math.round(hM / dx));
  return {
    wM, hM, fGHz, dx,
    cpw: lambda / dx,
    ix, iy,
    nx: ix + 2 * sponge, ny: iy + 2 * sponge,
    sponge,
    dt: (COURANT * dx) / C0,
  };
}

export type RenderMode = 0 | 1 | 2 | 3; // waves · signal · hybrid · compare

export interface StatsFrame {
  w: number;
  h: number;
  /** physics dBm per sample */
  dbm: Float32Array;
  /** naive-model dBm per sample */
  naive: Float32Array;
  /** 1 = inside the drawn home */
  inside: Uint8Array;
  /** material id per sample */
  mat: Uint8Array;
}

export class Engine {
  readonly gl: WebGL2RenderingContext;
  readonly spec: GridSpec;
  readonly fmt: FloatFormats;
  private texE: WebGLTexture[] = [];
  private texH: WebGLTexture[] = [];
  private fbE: WebGLFramebuffer[] = [];
  private fbH: WebGLFramebuffer[] = [];
  private cur = 0;
  private texMat: WebGLTexture;
  private texNaive: WebGLTexture;
  private fbNaive: WebGLFramebuffer;
  private naiveW: number;
  private naiveH: number;
  private texStats: WebGLTexture;
  private fbStats: WebGLFramebuffer;
  private statsW: number;
  private statsH: number;
  private texBg: WebGLTexture;
  private bgAlpha = 0;
  private pH: Program;
  private pE: Program;
  private pR: Program;
  private pN: Program;
  private pS: Program;
  private coefA: Float32Array;
  private coefInvEps: Float32Array;
  private naiveLoss: Float32Array;
  private matColors: Float32Array;
  /** source in interior cells (float) */
  srcX = 0;
  srcY = 0;
  steps = 0;
  phase = 0;
  /** step at which the continuous source (re)started, for the ramp */
  private cwStart = 0;
  /** step at which a single pulse was fired; −1 = continuous wave */
  private pulseAt = -1;
  /** running mean of Ez² at 1 m in free space (calibration) */
  p1m = 1;
  srcAmp = 1;
  /** smoothing for the Ez² running mean; ~4 periods */
  private k: number;
  private smax = 27.6 / SPONGE_CELLS;
  /** heatmap smoothing radius in cells (λ/4 → kernel spans λ/2) */
  private smoothCells = 1;
  private matData: Uint8Array;
  private statsBuf: Float32Array | Uint16Array;

  constructor(gl: WebGL2RenderingContext, spec: GridSpec, opts: { stats?: boolean; naiveRes?: number; statsRes?: number } = {}) {
    this.gl = gl;
    this.spec = spec;
    this.fmt = floatFormats(gl);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); // RG8 rows are 2·nx bytes; nx may be odd
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    const { nx, ny } = spec;
    const zero = new Float32Array(nx * ny * 2);
    for (let i = 0; i < 2; i++) {
      const e = texture(gl, nx, ny, this.fmt.rg.internal, gl.RG, gl.FLOAT, zero);
      const h = texture(gl, nx, ny, this.fmt.rg.internal, gl.RG, gl.FLOAT, zero);
      this.texE.push(e); this.texH.push(h);
      this.fbE.push(framebuffer(gl, e)); this.fbH.push(framebuffer(gl, h));
    }
    this.matData = new Uint8Array(nx * ny * 2);
    this.texMat = texture(gl, nx, ny, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, this.matData);

    const nres = opts.naiveRes ?? 512;
    this.naiveW = Math.min(nres, spec.ix);
    this.naiveH = Math.max(1, Math.round((this.naiveW * spec.iy) / spec.ix));
    this.texNaive = texture(gl, this.naiveW, this.naiveH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.LINEAR);
    this.fbNaive = framebuffer(gl, this.texNaive);

    const sres = opts.statsRes ?? 224;
    this.statsW = Math.min(sres, spec.ix);
    this.statsH = Math.max(1, Math.round((this.statsW * spec.iy) / spec.ix));
    this.texStats = texture(gl, this.statsW, this.statsH, this.fmt.rgba.internal, gl.RGBA, gl.FLOAT);
    this.fbStats = framebuffer(gl, this.texStats);
    this.statsBuf = this.fmt.full ? new Float32Array(this.statsW * this.statsH * 4) : new Uint16Array(this.statsW * this.statsH * 4);

    this.texBg = texture(gl, 1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]), gl.LINEAR);

    this.pH = program(gl, VS_FULLSCREEN, FS_H, ['uE', 'uH', 'uSize', 'uSponge', 'uSmax', 'uS']);
    this.pE = program(gl, VS_FULLSCREEN, FS_E, ['uE', 'uH', 'uMat', 'uSize', 'uSponge', 'uSmax', 'uS', 'uA', 'uInvEps', 'uSrc', 'uSrcAmp', 'uPhase', 'uK']);
    this.pR = program(gl, VS_FULLSCREEN, FS_RENDER, ['uE', 'uMat', 'uNaive', 'uBg', 'uBgAlpha', 'uInt0', 'uIntSize', 'uSrcCell', 'uDx', 'uP1m', 'uTx1m', 'uMode', 'uSplit', 'uGain', 'uPxCells', 'uMatColor', 'uTime', 'uSmoothCells', 'uPxPerLambda']);
    this.pN = program(gl, VS_FULLSCREEN, FS_NAIVE, ['uMat', 'uInt0', 'uIntSize', 'uSrcCell', 'uLoss', 'uDx', 'uTx1m']);
    this.pS = program(gl, VS_FULLSCREEN, FS_STATS, ['uE', 'uMat', 'uNaive', 'uInt0', 'uIntSize', 'uSrcCell', 'uDx', 'uP1m', 'uTx1m', 'uSmoothCells']);

    const co = computeCoefs(spec.fGHz, spec.dx, COURANT);
    this.coefA = co.a;
    this.coefInvEps = co.invEps;
    this.naiveLoss = new Float32Array(MATERIALS.map((m) => m.naiveLossDb));
    this.matColors = new Float32Array(MATERIALS.length * 3);
    MATERIALS.forEach((m, i) => {
      const c = parseInt(m.color.slice(1), 16);
      this.matColors[i * 3] = ((c >> 16) & 255) / 255;
      this.matColors[i * 3 + 1] = ((c >> 8) & 255) / 255;
      this.matColors[i * 3 + 2] = (c & 255) / 255;
    });
    // period in steps = cpw / S; average over ~4 periods
    this.k = 1 / Math.max(16, Math.round((4 * spec.cpw) / COURANT));
    this.smoothCells = Math.max(1, Math.round(spec.cpw / 4));
    this.srcX = spec.ix / 2;
    this.srcY = spec.iy / 2;
  }

  get cells(): number { return this.spec.nx * this.spec.ny; }
  get simTime(): number { return this.steps * this.spec.dt; }

  /** Upload interior material ids (ix×iy) and the inside mask. */
  setMaterials(ids: Uint8Array, inside: Uint8Array): void {
    const { nx, ix, iy, sponge } = this.spec;
    const d = this.matData;
    d.fill(0);
    for (let j = 0; j < iy; j++) {
      const row = (j + sponge) * nx + sponge;
      const src = j * ix;
      for (let i = 0; i < ix; i++) {
        d[(row + i) * 2] = ids[src + i];
        d[(row + i) * 2 + 1] = inside[src + i] ? 255 : 0;
      }
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texMat);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, nx, this.spec.ny, gl.RG, gl.UNSIGNED_BYTE, d);
  }

  setBackground(img: TexImageSource | null, alpha: number): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texBg);
    if (img) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
      this.bgAlpha = alpha;
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      this.bgAlpha = 0;
    }
  }

  /** Router position in metres (interior coordinates, y down). */
  setSource(xM: number, yM: number): void {
    const { dx, ix, iy } = this.spec;
    this.srcX = Math.min(ix - 1, Math.max(0, xM / dx));
    this.srcY = Math.min(iy - 1, Math.max(0, (this.spec.hM - yM) / dx));
    void iy;
  }

  get sourceM(): { x: number; y: number } {
    return { x: this.srcX * this.spec.dx, y: this.spec.hM - this.srcY * this.spec.dx };
  }

  /** Fire a single wave packet from the router instead of the continuous carrier. */
  firePulse(): void {
    this.pulseAt = this.steps;
  }

  /** Back to the continuous carrier (with a soft ramp). */
  resumeCarrier(): void {
    this.pulseAt = -1;
    this.cwStart = this.steps;
  }

  get pulsing(): boolean { return this.pulseAt >= 0; }

  reset(): void {
    const gl = this.gl;
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbE[i]);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbH[i]);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.steps = 0;
    this.phase = 0;
    this.cwStart = 0;
    this.pulseAt = -1;
  }

  step(n: number): void {
    const gl = this.gl;
    const { nx, ny, sponge, cpw } = this.spec;
    const dphase = (2 * Math.PI * COURANT) / cpw;
    const src = [Math.round(this.srcX) + sponge, Math.round(this.srcY) + sponge];
    gl.viewport(0, 0, nx, ny);
    gl.disable(gl.BLEND);

    for (let s = 0; s < n; s++) {
      const c = this.cur, o = 1 - this.cur;
      // H pass
      gl.useProgram(this.pH.prog);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbH[o]);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texE[c]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texH[c]);
      gl.uniform1i(this.pH.uni.uE, 0);
      gl.uniform1i(this.pH.uni.uH, 1);
      gl.uniform2i(this.pH.uni.uSize, nx, ny);
      gl.uniform1i(this.pH.uni.uSponge, sponge);
      gl.uniform1f(this.pH.uni.uSmax, this.smax);
      gl.uniform1f(this.pH.uni.uS, COURANT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // E pass
      this.phase += dphase;
      const T = cpw / COURANT; // period in steps
      let env: number;
      if (this.pulseAt >= 0) {
        // one wave packet: a Gaussian envelope three periods wide, then silence
        const t = (this.steps - this.pulseAt - 3 * T) / T;
        env = t < 3 ? Math.exp(-t * t) : 0;
      } else {
        env = Math.min(1, (this.steps - this.cwStart) / (3 * T));
      }
      const ramp = env;
      gl.useProgram(this.pE.prog);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbE[o]);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texE[c]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texH[o]);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texMat);
      gl.uniform1i(this.pE.uni.uE, 0);
      gl.uniform1i(this.pE.uni.uH, 1);
      gl.uniform1i(this.pE.uni.uMat, 2);
      gl.uniform2i(this.pE.uni.uSize, nx, ny);
      gl.uniform1i(this.pE.uni.uSponge, sponge);
      gl.uniform1f(this.pE.uni.uSmax, this.smax);
      gl.uniform1f(this.pE.uni.uS, COURANT);
      gl.uniform1fv(this.pE.uni.uA, this.coefA);
      gl.uniform1fv(this.pE.uni.uInvEps, this.coefInvEps);
      gl.uniform2i(this.pE.uni.uSrc, src[0], src[1]);
      gl.uniform1f(this.pE.uni.uSrcAmp, this.srcAmp * ramp);
      gl.uniform1f(this.pE.uni.uPhase, this.phase);
      gl.uniform1f(this.pE.uni.uK, this.k);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      this.cur = o;
      this.steps++;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.flush(); // keep driver submissions small: Windows TDR kills >2 s GPU batches
  }

  /** Recompute the distance-model heatmap (call when router or walls change). */
  computeNaive(): void {
    const gl = this.gl;
    const { sponge, ix, iy, dx } = this.spec;
    gl.useProgram(this.pN.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbNaive);
    gl.viewport(0, 0, this.naiveW, this.naiveH);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texMat);
    gl.uniform1i(this.pN.uni.uMat, 0);
    gl.uniform2i(this.pN.uni.uInt0, sponge, sponge);
    gl.uniform2i(this.pN.uni.uIntSize, ix, iy);
    gl.uniform2f(this.pN.uni.uSrcCell, this.srcX, this.srcY);
    gl.uniform1fv(this.pN.uni.uLoss, this.naiveLoss);
    gl.uniform1f(this.pN.uni.uDx, dx);
    gl.uniform1f(this.pN.uni.uTx1m, TX_1M_DBM);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Draw the field to the currently bound default framebuffer. */
  render(canvasW: number, canvasH: number, mode: RenderMode, split: number, gain: number, timeS: number): void {
    const gl = this.gl;
    const { sponge, ix, iy, dx } = this.spec;
    gl.useProgram(this.pR.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasW, canvasH);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texE[this.cur]);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texMat);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texNaive);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.texBg);
    gl.uniform1i(this.pR.uni.uE, 0);
    gl.uniform1i(this.pR.uni.uMat, 1);
    gl.uniform1i(this.pR.uni.uNaive, 2);
    gl.uniform1i(this.pR.uni.uBg, 3);
    gl.uniform1f(this.pR.uni.uBgAlpha, this.bgAlpha);
    gl.uniform2i(this.pR.uni.uInt0, sponge, sponge);
    gl.uniform2i(this.pR.uni.uIntSize, ix, iy);
    gl.uniform2f(this.pR.uni.uSrcCell, this.srcX, this.srcY);
    gl.uniform1f(this.pR.uni.uDx, dx);
    gl.uniform1f(this.pR.uni.uP1m, this.p1m);
    gl.uniform1f(this.pR.uni.uTx1m, TX_1M_DBM);
    gl.uniform1i(this.pR.uni.uMode, mode);
    gl.uniform1f(this.pR.uni.uSplit, split);
    gl.uniform1f(this.pR.uni.uGain, gain);
    gl.uniform2f(this.pR.uni.uPxCells, ix / canvasW, iy / canvasH);
    gl.uniform3fv(this.pR.uni.uMatColor, this.matColors);
    gl.uniform1f(this.pR.uni.uTime, timeS);
    gl.uniform1f(this.pR.uni.uSmoothCells, this.smoothCells);
    gl.uniform1f(this.pR.uni.uPxPerLambda, (this.spec.cpw * canvasW) / ix);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Synchronous low-res readback of the signal maps. Cheap enough at ~4 Hz. */
  readStats(): StatsFrame {
    const gl = this.gl;
    const { sponge, ix, iy, dx } = this.spec;
    gl.useProgram(this.pS.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbStats);
    gl.viewport(0, 0, this.statsW, this.statsH);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texE[this.cur]);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texMat);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texNaive);
    gl.uniform1i(this.pS.uni.uE, 0);
    gl.uniform1i(this.pS.uni.uMat, 1);
    gl.uniform1i(this.pS.uni.uNaive, 2);
    gl.uniform2i(this.pS.uni.uInt0, sponge, sponge);
    gl.uniform2i(this.pS.uni.uIntSize, ix, iy);
    gl.uniform2f(this.pS.uni.uSrcCell, this.srcX, this.srcY);
    gl.uniform1f(this.pS.uni.uDx, dx);
    gl.uniform1f(this.pS.uni.uP1m, this.p1m);
    gl.uniform1f(this.pS.uni.uTx1m, TX_1M_DBM);
    gl.uniform1f(this.pS.uni.uSmoothCells, this.smoothCells);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, this.statsW, this.statsH, gl.RGBA, this.fmt.full ? gl.FLOAT : gl.HALF_FLOAT, this.statsBuf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const n = this.statsW * this.statsH;
    const dbm = new Float32Array(n);
    const naive = new Float32Array(n);
    const inside = new Uint8Array(n);
    const mat = new Uint8Array(n);
    const b = this.statsBuf;
    const rd = this.fmt.full ? (i: number) => (b as Float32Array)[i] : (i: number) => halfToFloat((b as Uint16Array)[i]);
    for (let i = 0; i < n; i++) {
      dbm[i] = rd(i * 4);
      inside[i] = rd(i * 4 + 1) > 0.5 ? 1 : 0;
      naive[i] = rd(i * 4 + 2);
      mat[i] = Math.round(rd(i * 4 + 3));
    }
    return { w: this.statsW, h: this.statsH, dbm, naive, inside, mat };
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of [...this.texE, ...this.texH, this.texMat, this.texNaive, this.texStats, this.texBg]) gl.deleteTexture(t);
    for (const f of [...this.fbE, ...this.fbH, this.fbNaive, this.fbStats]) gl.deleteFramebuffer(f);
    for (const p of [this.pH, this.pE, this.pR, this.pN, this.pS]) gl.deleteProgram(p.prog);
  }
}

/**
 * Measure the running mean of Ez² at 1 m from the source in free space, on a
 * grid with the same spacing. This anchors the dBm scale: the field at 1 m is
 * defined to be TX_1M_DBM.
 */
/**
 * Measure solver throughput (cell-updates per second) on a 512² grid so the
 * main grid can be sized to the GPU. Includes a warm-up so shader compilation
 * doesn't count.
 */
export let benchmarkMs = 0;
export function benchmark(gl: WebGL2RenderingContext): number {
  const spec = planGrid(5.12, 5.12, 2.4, 512 * 512, 20);
  const eng = new Engine(gl, spec, { statsRes: 16, naiveRes: 16 });
  try {
    eng.setMaterials(new Uint8Array(spec.ix * spec.iy), new Uint8Array(spec.ix * spec.iy).fill(1));
    eng.step(10);
    gl.finish();
    const t0 = performance.now();
    eng.step(80);
    // readPixels is a hard sync point everywhere; finish() alone is not on some ANGLE backends
    eng.readStats();
    const ms = performance.now() - t0;
    benchmarkMs = ms;
    return ms > 0.5 ? (80 * 2 * spec.nx * spec.ny) / (ms / 1000) : 0;
  } finally {
    eng.dispose();
  }
}

export function calibrate(gl: WebGL2RenderingContext, dx: number, fGHz: number): number {
  const rCells = Math.round(1 / dx);
  const side = (rCells + 24) * 2 * dx;
  const spec = planGrid(side, side, fGHz, Number.MAX_SAFE_INTEGER);
  // planGrid picks its own dx; force ours
  const forced: GridSpec = { ...spec, dx, cpw: C0 / (fGHz * 1e9) / dx, ix: Math.round(side / dx), iy: Math.round(side / dx) };
  forced.nx = forced.ix + 2 * forced.sponge;
  forced.ny = forced.iy + 2 * forced.sponge;
  forced.dt = (COURANT * dx) / C0;
  const eng = new Engine(gl, forced, { statsRes: forced.ix });
  const ids = new Uint8Array(forced.ix * forced.iy);
  const inside = new Uint8Array(forced.ix * forced.iy).fill(1);
  eng.setMaterials(ids, inside);
  eng.srcX = forced.ix / 2;
  eng.srcY = forced.iy / 2;
  eng.p1m = 1; // so the stats pass returns 10·log10(P) at r = 1 m (no spreading correction applied there)
  eng.computeNaive();
  // wait for the wave front to pass 1 m and the running mean to settle
  const period = forced.cpw / COURANT;
  const total = Math.ceil((rCells + 24) / COURANT + 12 * period);
  eng.step(total);
  const st = eng.readStats();
  let sum = 0, cnt = 0;
  const N = 96;
  for (let a = 0; a < N; a++) {
    const th = (a / N) * Math.PI * 2;
    const x = Math.round(eng.srcX + rCells * Math.cos(th));
    const y = Math.round(eng.srcY + rCells * Math.sin(th));
    if (x < 0 || y < 0 || x >= st.w || y >= st.h) continue;
    const v = st.dbm[y * st.w + x] - TX_1M_DBM; // stats pass adds TX_1M_DBM; undo it → 10·log10(P)
    if (Number.isFinite(v)) { sum += Math.pow(10, v / 10); cnt++; }
  }
  eng.dispose();
  return cnt ? sum / cnt : 1;
}
