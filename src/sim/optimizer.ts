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

    const cellOf = (xM: number, yM: number) => {
      const i = Math.min(spec.ix - 1, Math.max(0, Math.floor(xM / spec.dx)));
      const j = Math.min(spec.iy - 1, Math.max(0, Math.floor((plan.hM - yM) / spec.dx)));
      return j * spec.ix + i;
    };
    const clearAt = (xM: number, yM: number, clear: number) => {
      const c = cellOf(xM, yM);
      if (ras.ids[c] !== AIR_ID || !ras.inside[c]) return false;
      // two rings of samples so a thin wall can't slip between them
      for (const r of [clear * 0.5, clear]) {
        for (let k = 0; k < 8; k++) {
          const th = (k / 8) * Math.PI * 2;
          if (ras.ids[cellOf(xM + r * Math.cos(th), yM + r * Math.sin(th))] !== AIR_ID) return false;
        }
      }
      return true;
    };

    // phone positions: a lattice ~1.5–2.5 m apart over the inside floor
    const areaM2 = (ras.insideCount * spec.dx * spec.dx);
    const spacing = Math.max(1.2, Math.min(2.6, Math.sqrt(areaM2 / 20)));
    const nxP = Math.max(2, Math.floor(plan.wM / spacing));
    const nyP = Math.max(2, Math.floor(plan.hM / spacing));
    const ox = (plan.wM - (nxP - 1) * spacing) / 2;
    const oy = (plan.hM - (nyP - 1) * spacing) / 2;
    const phones: [number, number][] = [];
    for (let b = 0; b < nyP; b++) {
      for (let a = 0; a < nxP; a++) {
        const x = ox + a * spacing, y = oy + b * spacing;
        if (clearAt(x, y, 0.15)) phones.push([x, y]);
      }
    }
    if (phones.length < 3) throw new Error('Draw an enclosed home first — the search needs floor to stand on.');

    const st0 = eng.readStats();
    const w = st0.w, h = st0.h;
    const hits = new Float32Array(w * h);
    const sum = new Float32Array(w * h);
    const map: ScoreMap = { w, h, score: new Float32Array(w * h).fill(NaN) };
    const canHost = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const xM = ((i + 0.5) / w) * plan.wM;
        const yM = plan.hM - ((j + 0.5) / h) * plan.hM;
        canHost[j * w + i] = clearAt(xM, yM, 0.25) ? 1 : 0;
      }
    }

    const period = spec.cpw / 0.7;
    const stepsTotal = Math.ceil((Math.hypot(spec.nx, spec.ny) * 1.4) / 0.7 + 10 * period);
    let chunk = 100;

    for (let k = 0; k < phones.length; k++) {
      if (o.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      eng.reset();
      eng.setSource(phones[k][0], phones[k][1]);
      let done = 0;
      while (done < stepsTotal) {
        const n = Math.min(chunk, stepsTotal - done);
        const t0 = performance.now();
        eng.step(n);
        gl.finish();
        const ms = performance.now() - t0;
        done += n;
        if (ms > 0) chunk = Math.max(20, Math.min(1500, Math.round((chunk * 9) / ms)));
        await sleep(0);
        if (o.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      }
      const st = eng.readStats();
      for (let i = 0; i < w * h; i++) {
        if (!canHost[i]) continue;
        const v = st.dbm[i];
        if (v >= good) hits[i]++;
        sum[i] += Math.max(-100, v);
      }
      for (let i = 0; i < w * h; i++) map.score[i] = canHost[i] ? hits[i] / (k + 1) : NaN;
      o.onProgress?.(k + 1, phones.length, map, phones);
    }

    let bi = -1, bs = -1, bm = -Infinity;
    for (let i = 0; i < w * h; i++) {
      if (!canHost[i]) continue;
      const s = hits[i] / phones.length, m = sum[i] / phones.length;
      if (s > bs + 1e-6 || (Math.abs(s - bs) <= 1e-6 && m > bm)) { bs = s; bm = m; bi = i; }
    }
    if (bi < 0) throw new Error('No free floor to put a router on.');
    const bx = ((bi % w) + 0.5) / w * plan.wM;
    const by = plan.hM - (Math.floor(bi / w) + 0.5) / h * plan.hM;
    return { best: { x: bx, y: by, score: bs, meanDbm: bm }, map, phones, spec };
  } finally {
    eng.dispose();
  }
}
