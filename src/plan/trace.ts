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

export function prepareTrace(img: HTMLImageElement, maxW = 900): TraceSource {
  const scale = Math.min(1, maxW / img.naturalWidth);
  const w = Math.max(8, Math.round(img.naturalWidth * scale));
  const h = Math.max(8, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const lum = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
  return { w, h, lum, canvas };
}

/** Threshold + light morphological close (fills 1px gaps so rooms stay enclosed). */
export function traceBits(src: TraceSource, threshold: number): Uint8Array {
  const { w, h, lum } = src;
  const a = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) a[i] = lum[i] < threshold ? 1 : 0;
  // dilate then erode with a 3×3 kernel
  const dil = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let dy = -1; dy <= 1 && !v; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && a[yy * w + xx]) { v = 1; break; }
    }
    dil[y * w + x] = v;
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1;
    for (let dy = -1; dy <= 1 && v; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h || !dil[yy * w + xx]) { v = 0; break; }
    }
    out[y * w + x] = v;
  }
  return out;
}

export function drawBits(ctx: CanvasRenderingContext2D, src: TraceSource, bits: Uint8Array): void {
  const { w, h } = src;
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  ctx.fillStyle = '#0d1017';
  ctx.fillRect(0, 0, cw, ch);
  ctx.globalAlpha = 0.35;
  ctx.drawImage(src.canvas, 0, 0, cw, ch);
  ctx.globalAlpha = 1;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    if (!bits[i]) continue;
    img.data[i * 4] = 255; img.data[i * 4 + 1] = 182; img.data[i * 4 + 2] = 72; img.data[i * 4 + 3] = 255;
  }
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  ctx.drawImage(tmp, 0, 0, cw, ch);
}
