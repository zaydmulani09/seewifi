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
