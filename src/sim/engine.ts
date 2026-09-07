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
