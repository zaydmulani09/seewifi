import { quality, toast } from './toast';

export interface ExportOptions {
  gl: HTMLCanvasElement;
  wM: number;
  hM: number;
  router: [number, number];
  probe: [number, number] | null;
  fGHz: number;
  mode: number;
  split: number;
  goodPct: number;
  deadPct: number;
  naiveGoodPct: number;
  probeDbm: { phys: number; naive: number } | null;
}

/** Compose the live field + markers + a caption strip into a PNG; download it and copy it. */
export async function exportImage(o: ExportOptions): Promise<void> {
  const W = 1600;
  const H = Math.round((W * o.hM) / o.wM);
  const strip = 92;
  const c = document.createElement('canvas');
  c.width = W; c.height = H + strip;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#07080c';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(o.gl, 0, 0, W, H);
