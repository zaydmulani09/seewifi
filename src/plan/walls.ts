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
