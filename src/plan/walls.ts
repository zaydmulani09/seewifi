/**
 * Floor plan model: a list of vector strokes in metres (y down), plus an
 * optional traced bitmap from an uploaded floor-plan image. Rasterised to a
 * material-id grid whenever the solver grid or the plan changes.
 */
import { AIR_ID } from '../sim/materials';

export interface Stroke {
  /** material id */
  m: number;
  /** width in metres */
  w: number;
  /** points in metres, y down */
  pts: [number, number][];
}

export interface TraceLayer {
  w: number;
  h: number;
  /** 1 = wall, covers the whole room rectangle */
  bits: Uint8Array;
  /** material id to paint */
  m: number;
}

export interface Plan {
  wM: number;
  hM: number;
  strokes: Stroke[];
  trace: TraceLayer | null;
  /** true when the drawing is a vertical cross-section (floors stacked), not a floor plan */
  section?: boolean;
}

export interface Raster {
  ids: Uint8Array;
  inside: Uint8Array;
  /** cells that are air and inside */
  insideCount: number;
  airCount: number;
}

let scratch: HTMLCanvasElement | OffscreenCanvas | null = null;

function getCanvas(w: number, h: number): { c: HTMLCanvasElement | OffscreenCanvas; ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D } {
  if (!scratch) scratch = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
  if (scratch.width !== w || scratch.height !== h) { scratch.width = w; scratch.height = h; }
  const ctx = scratch.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  return { c: scratch, ctx };
}

/** Rasterise the plan to an ix×iy grid of material ids (row 0 = bottom, matching the solver). */
export function rasterize(plan: Plan, ix: number, iy: number): Raster {
  const dx = plan.wM / ix;
  const { ctx } = getCanvas(ix, iy);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = 'rgb(0,0,0)';
  ctx.fillRect(0, 0, ix, iy);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (plan.trace) {
    const t = plan.trace;
    // nearest-neighbour resample of the traced bitmap over the room
    const img = ctx.createImageData(ix, iy);
    const v = t.m * 32;
    for (let j = 0; j < iy; j++) {
      const tj = Math.min(t.h - 1, Math.floor((j / iy) * t.h));
      for (let i = 0; i < ix; i++) {
        const ti = Math.min(t.w - 1, Math.floor((i / ix) * t.w));
        if (t.bits[tj * t.w + ti]) {
          const o = (j * ix + i) * 4;
          img.data[o] = v; img.data[o + 3] = 255;
        }
      }
    }
    // draw through a temp canvas so strokes can layer on top
    ctx.putImageData(img, 0, 0);
  }

  for (const s of plan.strokes) {
    if (s.pts.length === 0) continue;
    const v = s.m * 32;
    ctx.strokeStyle = `rgb(${v},0,0)`;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = Math.max(1, s.w / dx);
    if (s.pts.length === 1) {
      ctx.beginPath();
      ctx.arc(s.pts[0][0] / dx, s.pts[0][1] / dx, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(s.pts[0][0] / dx, s.pts[0][1] / dx);
    for (let k = 1; k < s.pts.length; k++) ctx.lineTo(s.pts[k][0] / dx, s.pts[k][1] / dx);
    ctx.stroke();
  }

  const data = ctx.getImageData(0, 0, ix, iy).data;
  const ids = new Uint8Array(ix * iy);
  let airCount = 0;
  for (let j = 0; j < iy; j++) {
    const srcRow = (iy - 1 - j) * ix; // flip: canvas y-down → solver row 0 at bottom
    for (let i = 0; i < ix; i++) {
      const id = Math.min(7, Math.round(data[(srcRow + i) * 4] / 32));
      ids[j * ix + i] = id;
      if (id === AIR_ID) airCount++;
    }
  }
  const { inside, insideCount } = floodInside(ids, ix, iy, airCount);
  return { ids, inside, insideCount, airCount };
}

/** Cells that are air but not reachable from the border through air. */
function floodInside(ids: Uint8Array, ix: number, iy: number, airCount: number): { inside: Uint8Array; insideCount: number } {
  const outside = new Uint8Array(ix * iy);
  const stack = new Int32Array(ix * iy);
  let sp = 0;
  const push = (p: number) => { if (ids[p] === AIR_ID && !outside[p]) { outside[p] = 1; stack[sp++] = p; } };
  for (let i = 0; i < ix; i++) { push(i); push((iy - 1) * ix + i); }
  for (let j = 0; j < iy; j++) { push(j * ix); push(j * ix + ix - 1); }
  while (sp > 0) {
    const p = stack[--sp];
    const x = p % ix, y = (p / ix) | 0;
    if (x > 0) push(p - 1);
    if (x < ix - 1) push(p + 1);
    if (y > 0) push(p - ix);
    if (y < iy - 1) push(p + ix);
  }
  const inside = new Uint8Array(ix * iy);
  let insideCount = 0;
  for (let p = 0; p < ids.length; p++) {
    if (ids[p] === AIR_ID && !outside[p]) { inside[p] = 1; insideCount++; }
  }
  // no enclosed home drawn → everything counts
  if (insideCount < airCount * 0.05) {
    insideCount = 0;
    for (let p = 0; p < ids.length; p++) { if (ids[p] === AIR_ID) { inside[p] = 1; insideCount++; } }
  }
  return { inside, insideCount };
}

/** Snap a point to a nearby stroke endpoint (helps close rooms). */
export function snapToEndpoints(plan: Plan, x: number, y: number, tol: number): [number, number] {
  let best: [number, number] = [x, y];
  let bd = tol * tol;
  for (const s of plan.strokes) {
    if (s.m === AIR_ID) continue;
    for (const p of [s.pts[0], s.pts[s.pts.length - 1]]) {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (d < bd) { bd = d; best = [p[0], p[1]]; }
    }
  }
  return best;
}

/** Ramer–Douglas–Peucker simplification for freehand strokes. */
export function simplify(pts: [number, number][], eps: number): [number, number][] {
  if (pts.length < 3) return pts;
  const dmax = { d: 0, i: 0 };
  const [a, b] = [pts[0], pts[pts.length - 1]];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointSegDist(pts[i], a, b);
    if (d > dmax.d) { dmax.d = d; dmax.i = i; }
  }
  if (dmax.d > eps) {
    const l = simplify(pts.slice(0, dmax.i + 1), eps);
    const r = simplify(pts.slice(dmax.i), eps);
    return l.slice(0, -1).concat(r);
  }
  return [a, b];
}

function pointSegDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const wx = p[0] - a[0], wy = p[1] - a[1];
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(wx, wy);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(p[0] - b[0], p[1] - b[1]);
  const t = c1 / c2;
  return Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy));
}
