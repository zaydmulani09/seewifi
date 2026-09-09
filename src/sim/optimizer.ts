/**
 * Router placement search.
 *
 * Simulating every candidate router position is expensive, so we use Lorentz
 * reciprocity: the field a phone at X receives from a router at Y equals the
 * field a router at X would deliver to Y. So we run one solve per *phone*
 * position (a lattice of ~20 points across the home) and read the result at
 * every cell. Each cell's score is the fraction of phone positions it would
 * serve at ≥ goodDbm — a full-resolution map of "where the router should go".
 */
import { Engine, planGrid, type GridSpec } from './engine';
import { rasterize, type Plan } from '../plan/walls';
import { AIR_ID } from './materials';

export interface ScoreMap {
  w: number;
  h: number;
  /** 0..1 fraction of phone positions served; NaN where a router can't go */
  score: Float32Array;
}

export interface OptimizeResult {
  best: { x: number; y: number; score: number; meanDbm: number };
  map: ScoreMap;
  phones: [number, number][];
  spec: GridSpec;
}

export interface OptimizeOptions {
  gl: WebGL2RenderingContext;
  plan: Plan;
  fGHz: number;
  calibrationFor: (dx: number, fGHz: number) => number;
  goodDbm?: number;
  maxCells?: number;
  onProgress?: (done: number, total: number, map: ScoreMap, phones: [number, number][]) => void;
  signal?: AbortSignal;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function findBestSpot(o: OptimizeOptions): Promise<OptimizeResult> {
  const { gl, plan, fGHz } = o;
  const good = o.goodDbm ?? -67;
  const spec = planGrid(plan.wM, plan.hM, fGHz, o.maxCells ?? 450_000);
  const ras = rasterize(plan, spec.ix, spec.iy);
  const statsRes = Math.min(224, spec.ix);
  const eng = new Engine(gl, spec, { statsRes, naiveRes: 32 });
  try {
    eng.setMaterials(ras.ids, ras.inside);
    eng.p1m = o.calibrationFor(spec.dx, fGHz);
    eng.computeNaive();
