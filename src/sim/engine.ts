/**
 * 2D FDTD solver (Yee lattice, TMz) running as WebGL2 fragment passes.
 *
 * One time step = two passes: H ← curl E, then E ← curl H (with material loss,
 * a soft CW source at the router, and a running mean of Ez² for the signal map).
 */
import { FS_E, FS_H, FS_NAIVE, FS_RENDER, FS_STATS, VS_FULLSCREEN } from './shaders';
import { C0, MATERIALS, computeCoefs } from './materials';
import { floatFormats, framebuffer, halfToFloat, program, texture, type FloatFormats, type Program } from './gl';
