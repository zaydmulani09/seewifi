/** Turn an uploaded floor-plan image into a wall bitmap: dark pixels become walls. */

export interface TraceSource {
  w: number;
  h: number;
  /** luminance 0..255 */
  lum: Uint8Array;
  /** downscaled RGBA copy for the background layer */
  canvas: HTMLCanvasElement;
}
