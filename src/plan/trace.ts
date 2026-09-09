/** Turn an uploaded floor-plan image into a wall bitmap: dark pixels become walls. */

export interface TraceSource {
  w: number;
  h: number;
  /** luminance 0..255 */
  lum: Uint8Array;
  /** downscaled RGBA copy for the background layer */
  canvas: HTMLCanvasElement;
}

export function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
    img.src = url;
  });
}
