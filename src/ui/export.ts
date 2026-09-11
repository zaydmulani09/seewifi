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

  const sx = W / o.wM, sy = H / o.hM;
  // router
  const rx = o.router[0] * sx, ry = o.router[1] * sy;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 14;
  ctx.fillStyle = '#ffb648';
  roundRect(ctx, rx - 22, ry - 8, 44, 18, 6); ctx.fill();
  ctx.restore();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(rx - 12, ry - 8); ctx.lineTo(rx - 18, ry - 22); ctx.moveTo(rx + 12, ry - 8); ctx.lineTo(rx + 18, ry - 22); ctx.stroke();
  ctx.fillStyle = '#07080c';
  for (const d of [-12, -4, 4]) { ctx.beginPath(); ctx.arc(rx + d, ry + 1, 2.4, 0, Math.PI * 2); ctx.fill(); }
  // probe
  if (o.probe && o.probeDbm) {
    const px = o.probe[0] * sx, py = o.probe[1] * sy;
    ctx.fillStyle = '#0d1017'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
    roundRect(ctx, px - 10, py - 18, 20, 36, 4); ctx.fill(); ctx.stroke();
    const q = quality(o.probeDbm.phys);
    const text = `${o.probeDbm.phys.toFixed(0)} dBm · ${q.label}`;
    const sub = `distance model: ${o.probeDbm.naive.toFixed(0)} dBm`;
    ctx.font = '600 20px "Instrument Sans", system-ui, sans-serif';
    const tw = Math.max(ctx.measureText(text).width, ctx.measureText(sub).width * 0.8) + 24;
    ctx.fillStyle = 'rgba(7,8,12,0.85)';
    roundRect(ctx, px - tw / 2, py - 82, tw, 56, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center';
    ctx.fillText(text, px, py - 58);
    ctx.font = '400 16px "IBM Plex Mono", monospace'; ctx.fillStyle = 'rgba(242,241,236,0.55)';
    ctx.fillText(sub, px, py - 36);
    ctx.textAlign = 'left';
  }
  if (o.mode === 3) {
    ctx.font = '600 18px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#ffb648'; ctx.fillText('PHYSICS SIMULATION', 20, 34);
    ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(242,241,236,0.8)';
    ctx.fillText('DISTANCE HEATMAP (PLANNER APPS)', W - 20, 34);
    ctx.textAlign = 'left';
  }
  // caption strip
  ctx.fillStyle = '#07080c';
  ctx.fillRect(0, H, W, strip);
  ctx.fillStyle = '#ffb648';
  ctx.beginPath(); ctx.arc(34, H + strip / 2, 6, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#f2f1ec';
  ctx.font = '600 26px "Instrument Sans", system-ui, sans-serif';
  ctx.fillText('seewifi.vercel.app', 52, H + strip / 2 + 9);
  ctx.font = '400 18px "IBM Plex Mono", monospace';
  ctx.fillStyle = 'rgba(242,241,236,0.55)';
  ctx.fillText('by Zayd Mulani · @zaydmulani', 52 + 246, H + strip / 2 + 8);
  ctx.font = '400 20px "IBM Plex Mono", monospace';
  ctx.fillStyle = 'rgba(242,241,236,0.62)';
  const parts = [`${o.fGHz} GHz`];
  if (Number.isFinite(o.goodPct)) parts.push(`${Math.round(o.goodPct)}% good coverage`, `${Math.round(o.deadPct)}% dead zones`);
  if (o.mode === 3 && Number.isFinite(o.naiveGoodPct)) parts.push(`planner app claims ${Math.round(o.naiveGoodPct)}%`);
  parts.push('live 2D FDTD electromagnetic simulation');
  ctx.textAlign = 'right';
  ctx.fillText(parts.join('  ·  '), W - 30, H + strip / 2 + 8);
  ctx.textAlign = 'left';

  const blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/png'));
  if (!blob) { toast('Could not render the image'); return; }
  const name = `seewifi-${o.fGHz}ghz-${Math.round(o.goodPct || 0)}pct.png`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  let copied = false;
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      copied = true;
    }
  } catch { /* clipboard not available; download still happened */ }
  toast(copied ? 'Image saved and copied to your clipboard — paste it anywhere' : 'Image saved');
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
