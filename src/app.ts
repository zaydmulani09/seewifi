import { Engine, benchmark, calibrate, planGrid, TX_1M_DBM, type GridSpec, type RenderMode, type StatsFrame } from './sim/engine';
import { MATERIALS, AIR_ID, bulkAttenuationDbPerM } from './sim/materials';
import { rasterize, simplify, snapToEndpoints, type Plan, type Raster, type Stroke } from './plan/walls';
import { DEFAULT_PRESET, PRESETS, type Preset } from './plan/presets';
import { decodeState, encodeState } from './plan/encode';
import { findBestSpot, type ScoreMap } from './sim/optimizer';
import { drawBits, loadImage, prepareTrace, traceBits, type TraceSource } from './plan/trace';
import { $, fmtInt, fmtSig, quality, toast } from './ui/toast';
import { exportImage } from './ui/export';

type Tool = 'wall' | 'room' | 'draw' | 'erase' | 'probe';
/** what undo/redo restores: the drawing, not the camera */
interface Snapshot { strokes: Stroke[]; trace: Plan['trace']; }

export const STORAGE_KEY = 'seewifi:state';
const GOOD_DBM = -67;
const DEAD_DBM = -80;
const FREQS = [2.4, 5, 6];

export class App {
  private gl: WebGL2RenderingContext;
  private engine!: Engine;
  private spec!: GridSpec;
  private raster!: Raster;
  private plan: Plan;
  private router: [number, number];
  private probe: [number, number] | null;
  private fGHz: number;
  private mode: RenderMode = 2;
  private split = 0.5;
  private tool: Tool = 'wall';
  private material = 1;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private paused = false;
  private stepsPerFrame = 8;
  private maxSteps: number;
  private maxCells: number;
  private p1mCache = new Map<string, number>();
  private stats: StatsFrame | null = null;
  private lastStatsAt = 0;
  private lastFrame = 0;
  private frameEma = 16.7;
  private refresh = 16.7;
  private frameCount = 0;
  private goodFrames = 0;
  private optimizing: AbortController | null = null;
  private optMap: ScoreMap | null = null;
  private optPhones: [number, number][] = [];
  private optCanvas: HTMLCanvasElement | null = null;
  private optFade = 0;
  private optHoldUntil = 0;
  private hashTimer = 0;
  private coachShown = true;
  private cssW = 900;
  private cssH = 600;
  private dpr = 1;
  private bgImage: HTMLCanvasElement | null = null;
  private traceSrc: TraceSource | null = null;
  private lastCoverage = { good: NaN, dead: NaN, naiveGood: NaN };
  private settleHist: number[] = [];
  private settled = false;
  private pulseUntil = -1;
  private speed = 1;
  private roomLabels: { x: number; y: number; dbm: number; naive: number; areaM2: number }[] = [];
  private showLabels = true;

  // DOM
  private frame = $('frame');
  private glCanvas = $<HTMLCanvasElement>('gl');
  private ink = $<HTMLCanvasElement>('ink');
  private inkCtx = this.ink.getContext('2d')!;
  private routerEl = $('router');
  private probeEl = $('probe');
  private probeTip = $('probeTip');
  private dividerEl = $('divider');
  private cmpLabels = $('cmpLabels');
  private coach = $('coach');

  constructor(shared: Awaited<ReturnType<typeof decodeState>>, fromLink = false) {
    const gl = this.glCanvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    const coarse = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;
    this.coarse = coarse;
    this.maxCells = coarse ? 420_000 : 1_250_000;
    this.maxSteps = coarse ? 10 : 20;

    if (shared) {
      this.plan = shared.plan;
      this.router = shared.router;
      this.probe = shared.probe;
      this.fGHz = shared.fGHz;
      this.mode = Math.min(3, Math.max(0, shared.mode)) as RenderMode;
      this.coachShown = false;
      if (fromLink) setTimeout(() => toast('Opened a shared plan. It is yours to edit now.', 2600), 600);
    } else {
      const p = DEFAULT_PRESET;
      this.plan = { ...p.plan, strokes: p.plan.strokes.map((s) => ({ ...s, pts: s.pts.map((q) => [q[0], q[1]] as [number, number]) })) };
      this.router = [...p.router] as [number, number];
      this.probe = p.probe ? ([...p.probe] as [number, number]) : null;
      this.fGHz = 5;
    }
    this.buildEngine();
    this.wireUI();
    this.coach.hidden = !this.coachShown;
    this.layout();
    window.addEventListener('resize', () => this.layout());
    this.glCanvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      const fb = $('fallback');
      fb.hidden = false;
      fb.innerHTML = '<div>The GPU context was lost — usually a driver timeout. <a href="javascript:location.reload()">Reload</a> to restart the simulation.</div>';
    });
    requestAnimationFrame((t) => this.loop(t));
  }

  // ---------- engine lifecycle ----------

  /** Advance the solver by n steps in GPU-safe chunks (used by tools and tests; the loop stays alive). */
  async advance(n: number, chunk = 120): Promise<void> {
    const was = this.paused;
    this.paused = true;
    try {
      let done = 0;
      while (done < n) {
        const k = Math.min(chunk, n - done);
        this.engine.step(k);
        this.gl.finish();
        done += k;
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally { this.paused = was; }
  }

  private calibrationFor(dx: number, fGHz: number): number {
    const key = `${fGHz}:${dx.toExponential(4)}`;
    let v = this.p1mCache.get(key);
    if (v === undefined) { v = calibrate(this.gl, dx, fGHz); this.p1mCache.set(key, v); }
    return v;
  }

  private tiered = false;
  private coarse = false;
  gpuRate = 0;

  private buildEngine(): void {
    this.engine?.dispose();
    if (!this.tiered) {
      // size the grid to the GPU: ~8 steps/frame should fit in ~11 ms
      this.tiered = true;
      const coarse = this.coarse;
      // two runs; the first pays for pipeline warm-up
      const rate = Math.max(benchmark(this.gl), benchmark(this.gl)); // cell-updates / s
      this.gpuRate = rate;
      if (rate > 0) {
        const budget = Math.round((rate * 0.016) / 12); // 6 steps × 2 passes in a 16 ms frame
        this.maxCells = Math.max(coarse ? 300_000 : 600_000, Math.min(this.maxCells, budget));
      }
    }
    this.spec = planGrid(this.plan.wM, this.plan.hM, this.fGHz, this.maxCells);
    this.engine = new Engine(this.gl, this.spec);
    this.engine.p1m = this.calibrationFor(this.spec.dx, this.fGHz);
    this.uploadPlan();
    this.engine.setSource(this.router[0], this.router[1]);
    this.engine.computeNaive();
    if (this.bgImage) this.engine.setBackground(this.bgImage, 0.4);
    this.stats = null;
    this.updateFacts();
  }

  private uploadPlan(): void {
    this.settleHist.length = 0;
    this.raster = rasterize(this.plan, this.spec.ix, this.spec.iy);
    this.engine.setMaterials(this.raster.ids, this.raster.inside);
    this.engine.computeNaive();
    this.scheduleHash();
  }

  private setRouter(x: number, y: number, silent = false): void {
    this.settleHist.length = 0;
    const m = 0.15;
    this.router = [Math.min(this.plan.wM - m, Math.max(m, x)), Math.min(this.plan.hM - m, Math.max(m, y))];
    this.engine.setSource(this.router[0], this.router[1]);
    this.engine.computeNaive();
    this.placeMarkers();
    if (!silent) this.scheduleHash();
  }

  private setProbe(p: [number, number] | null): void {
    this.probe = p;
    this.placeMarkers();
    this.scheduleHash();
  }

  private snapshot(): Snapshot {
    return { strokes: this.plan.strokes, trace: this.plan.trace };
  }

  private restore(s: Snapshot): void {
    this.plan.strokes = s.strokes;
    this.plan.trace = s.trace;
    if (!s.trace) { this.bgImage = null; this.engine.setBackground(null, 0); }
    this.uploadPlan();
    this.updateUndoButtons();
  }

  private commitStrokes(next: Stroke[]): void {
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.plan.strokes = next;
    this.uploadPlan();
    this.updateUndoButtons();
  }

  private undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.snapshot());
    this.restore(prev);
  }

  private redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.snapshot());
    this.restore(next);
  }

  private updateUndoButtons(): void {
    $<HTMLButtonElement>('undo').disabled = this.undoStack.length === 0;
    $<HTMLButtonElement>('redo').disabled = this.redoStack.length === 0;
  }

  private loadPreset(p: Preset): void {
    this.undoStack = [];
    this.redoStack = [];
    const dimsChanged = p.plan.wM !== this.plan.wM || p.plan.hM !== this.plan.hM;
    this.plan = { wM: p.plan.wM, hM: p.plan.hM, trace: null, section: !!p.plan.section, strokes: p.plan.strokes.map((s) => ({ ...s, pts: s.pts.map((q) => [q[0], q[1]] as [number, number]) })) };
    this.router = [...p.router] as [number, number];
    this.probe = p.probe ? ([...p.probe] as [number, number]) : null;
    this.bgImage = null;
    this.traceSrc = null;
    if (dimsChanged) { this.buildEngine(); this.layout(); }
    else { this.engine.setBackground(null, 0); this.uploadPlan(); this.engine.reset(); }
    this.setRouter(this.router[0], this.router[1]);
    this.placeMarkers();
    this.updateUndoButtons();
    toast(`${p.name} — ${p.blurb}`, 3200);
  }

  private setFrequency(f: number): void {
    if (f === this.fGHz) return;
    this.fGHz = f;
    document.querySelectorAll<HTMLButtonElement>('[data-freq]').forEach((b) => { const on = Number(b.dataset.freq) === f; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    this.buildEngine();
    this.scheduleHash();
    toast(f === 2.4 ? '2.4 GHz — long waves: bends around corners, soaks through walls' : f === 5 ? '5 GHz — what your phone actually uses: faster, dies at the second wall' : '6 GHz — WiFi 6E/7: even shorter waves, even less patience for concrete', 2600);
  }

  private setMode(m: RenderMode): void {
    this.mode = m;
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => { const on = Number(b.dataset.mode) === m; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    const cmp = m === 3;
    this.dividerEl.hidden = !cmp;
    this.cmpLabels.hidden = !cmp;
    $('legend').style.visibility = m === 0 ? 'hidden' : 'visible';
    this.placeMarkers();
    this.scheduleHash();
  }

  // ---------- layout ----------

  layout(): void {
    const stage = $('stage');
    const pad = window.innerWidth < 720 ? 8 : 24;
    const availW = stage.clientWidth - pad * 2;
    const availH = stage.clientHeight - 16;
    const ar = this.plan.wM / this.plan.hM;
    let w = availW, h = w / ar;
    if (h > availH) { h = availH; w = h * ar; }
    this.cssW = Math.max(200, Math.floor(w));
    this.cssH = Math.max(120, Math.floor(h));
    this.frame.style.width = `${this.cssW}px`;
    this.frame.style.height = `${this.cssH}px`;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.glCanvas.width = Math.round(this.cssW * this.dpr);
    this.glCanvas.height = Math.round(this.cssH * this.dpr);
    this.ink.width = this.glCanvas.width;
    this.ink.height = this.glCanvas.height;
    this.placeMarkers();
    // scale bar: 1 m
    const px = this.cssW / this.plan.wM;
    const bar = document.querySelector<HTMLElement>('.scale-bar');
    if (bar) bar.style.width = `${px}px`;
  }

  private placeMarkers(): void {
    const sx = this.cssW / this.plan.wM, sy = this.cssH / this.plan.hM;
    $('viewBadge').hidden = !this.plan.section;
    this.routerEl.style.transform = `translate(${this.router[0] * sx}px, ${this.router[1] * sy}px) translate(-50%, -50%)`;
    if (this.probe) {
      this.probeEl.hidden = false;
      this.probeEl.style.transform = `translate(${this.probe[0] * sx}px, ${this.probe[1] * sy}px) translate(-50%, -50%)`;
      // keep the readout inside the frame
      const tip = this.probeTip;
      tip.classList.toggle('below', this.probe[1] * sy < 64);
      tip.style.transform = 'translateX(-50%)';
      const tr = tip.getBoundingClientRect();
      const fr = this.frame.getBoundingClientRect();
      let shift = 0;
      if (tr.left < fr.left + 6) shift = fr.left + 6 - tr.left;
      else if (tr.right > fr.right - 6) shift = fr.right - 6 - tr.right;
      if (shift) tip.style.transform = `translateX(calc(-50% + ${shift}px))`;
    } else this.probeEl.hidden = true;
    this.dividerEl.style.left = `${this.split * this.cssW}px`;
    const lbl = this.cmpLabels;
    lbl.querySelector<HTMLElement>('.lbl-phys')!.style.display = this.split > 0.22 ? '' : 'none';
    lbl.querySelector<HTMLElement>('.lbl-naive')!.style.display = this.split < 0.7 ? '' : 'none';
  }

  private toM(ev: PointerEvent): [number, number] {
    const r = this.frame.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * this.plan.wM;
    const y = ((ev.clientY - r.top) / r.height) * this.plan.hM;
    return [Math.min(this.plan.wM, Math.max(0, x)), Math.min(this.plan.hM, Math.max(0, y))];
  }

  // ---------- main loop ----------

  private loop(now: number): void {
    const dt = this.lastFrame ? now - this.lastFrame : 16.7;
    this.lastFrame = now;
    this.frameCount++;
    if (this.frameCount < 40) this.refresh = Math.min(this.refresh, Math.max(4, dt));
    this.frameEma = this.frameEma * 0.9 + dt * 0.1;

    if (!this.paused && !this.optimizing) this.engine.step(Math.max(1, Math.round(this.stepsPerFrame * this.speed)));
    if (this.pulseUntil >= 0 && this.engine.steps >= this.pulseUntil) {
      this.pulseUntil = -1;
      this.engine.resumeCarrier();
      $('ping').classList.remove('busy');
    }
    this.engine.render(this.glCanvas.width, this.glCanvas.height, this.mode, this.split, 24, now / 1000);
    this.drawInk();

    // adapt steps/frame to the GPU: back off on dropped frames, creep up when smooth
    if (this.frameCount > 40 && !this.paused) {
      if (this.frameEma > this.refresh * 1.4) { this.stepsPerFrame = Math.max(2, this.stepsPerFrame - 1); this.goodFrames = 0; this.frameEma = this.refresh; }
      else if (this.frameEma < this.refresh * 1.12 && ++this.goodFrames > 50) { this.stepsPerFrame = Math.min(this.maxSteps, this.stepsPerFrame + 1); this.goodFrames = 0; }
    }

    if (now - this.lastStatsAt > 220) {
      this.lastStatsAt = now;
      this.stats = this.engine.readStats();
      this.updateHUD(dt);
      this.roomLabels = this.settled || this.engine.steps > 600 ? this.computeRooms(this.stats) : [];
    }
    requestAnimationFrame((t) => this.loop(t));
  }

  private drawInk(): void {
    const ctx = this.inkCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    if (this.preview) this.preview(ctx);
    if (this.showLabels && this.mode !== 0 && !this.optMap && !this.engine.pulsing) {
      const sx = this.cssW / this.plan.wM, sy = this.cssH / this.plan.hM;
      ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const r of this.roomLabels) {
        const q = quality(r.dbm);
        const text = q.bars === 0 ? 'dead' : `${r.dbm.toFixed(0)} dBm`;
        const w = ctx.measureText(text).width + 14;
        const x = r.x * sx, y = r.y * sy;
        ctx.fillStyle = 'rgba(7,8,12,0.78)';
        ctx.beginPath(); ctx.roundRect(x - w / 2, y - 10, w, 20, 6); ctx.fill();
        ctx.fillStyle = q.bars >= 3 ? '#4ade80' : q.bars === 2 ? '#fde047' : q.bars === 1 ? '#fb923c' : '#ef4444';
        ctx.fillText(text, x, y + 0.5);
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
    if (this.optMap) {
      const sx = this.cssW / this.plan.wM, sy = this.cssH / this.plan.hM;
      let alpha = 1;
      if (!this.optimizing) {
        if (performance.now() > this.optHoldUntil) this.optFade = Math.max(0, this.optFade - 0.02);
        alpha = this.optFade;
        if (alpha <= 0) { this.optMap = null; this.optCanvas = null; return; }
      }
      if (this.optCanvas) {
        ctx.globalAlpha = 0.72 * alpha;
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(this.optCanvas, 0, 0, this.cssW, this.cssH);
        ctx.globalAlpha = 1;
      }
      // phone positions being tested
      for (let i = 0; i < this.optPhones.length; i++) {
        const [x, y] = this.optPhones[i];
        ctx.beginPath();
        ctx.arc(x * sx, y * sy, 4, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255,255,255,${0.9 * alpha})`;
        ctx.fill();
      }
    }
  }

  /** Paint the placement score map into an offscreen canvas (called on optimizer progress). */
  private paintScoreMap(map: ScoreMap): void {
    if (!this.optCanvas) { this.optCanvas = document.createElement('canvas'); }
    const c = this.optCanvas;
    c.width = map.w; c.height = map.h;
    const img = new ImageData(map.w, map.h);
    for (let j = 0; j < map.h; j++) {
      for (let i = 0; i < map.w; i++) {
        const s = map.score[(map.h - 1 - j) * map.w + i]; // solver rows are bottom-up
        const o = (j * map.w + i) * 4;
        if (Number.isNaN(s)) { img.data[o + 3] = 0; continue; }
        // violet (0) → red → orange → yellow → green (1)
        const stops: [number, number, number][] = [[109, 40, 217], [239, 68, 68], [251, 146, 60], [253, 224, 71], [74, 222, 128]];
        const t = Math.max(0, Math.min(0.9999, s)) * 4;
        const k = Math.floor(t), f = t - k;
        const A = stops[k], B = stops[k + 1];
        img.data[o] = A[0] + (B[0] - A[0]) * f;
        img.data[o + 1] = A[1] + (B[1] - A[1]) * f;
        img.data[o + 2] = A[2] + (B[2] - A[2]) * f;
        img.data[o + 3] = 255;
      }
    }
    c.getContext('2d')!.putImageData(img, 0, 0);
  }

  private preview: ((ctx: CanvasRenderingContext2D) => void) | null = null;

  /** Connected floor regions (rooms, or suites of rooms joined by open doorways) with their mean level. */
  private computeRooms(st: StatsFrame): { x: number; y: number; dbm: number; naive: number; areaM2: number }[] {
    const { w, h } = st;
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    const cellM2 = (this.plan.wM / w) * (this.plan.hM / h);
    const out: { x: number; y: number; dbm: number; naive: number; areaM2: number }[] = [];
    for (let s0 = 0; s0 < w * h; s0++) {
      if (seen[s0] || !st.inside[s0] || st.mat[s0] !== AIR_ID) continue;
      let sp = 0, n = 0, sx = 0, sy = 0, sumP = 0, sumN = 0;
      seen[s0] = 1; stack[sp++] = s0;
      while (sp > 0) {
        const p = stack[--sp];
        n++;
        const x = p % w, y = (p / w) | 0;
        sx += x; sy += y;
        sumP += Math.pow(10, Math.max(-100, st.dbm[p]) / 10);
        sumN += Math.pow(10, Math.max(-100, st.naive[p]) / 10);
        const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
        for (const q of nb) if (q >= 0 && !seen[q] && st.inside[q] && st.mat[q] === AIR_ID) { seen[q] = 1; stack[sp++] = q; }
      }
      const areaM2 = n * cellM2;
      if (areaM2 < 2.5) continue;
      // mean of power, in dBm — what a survey would report for the room
      out.push({
        x: ((sx / n + 0.5) / w) * this.plan.wM,
        y: this.plan.hM - ((sy / n + 0.5) / h) * this.plan.hM,
        dbm: 10 * Math.log10(sumP / n),
        naive: 10 * Math.log10(sumN / n),
        areaM2,
      });
    }
    // keep labels away from the router marker
    return out.filter((r) => Math.hypot(r.x - this.router[0], r.y - this.router[1]) > 0.6).slice(0, 24);
  }

  // ---------- HUD ----------

  private updateHUD(dt: number): void {
    const st = this.stats;
    if (!st) return;
    let inside = 0, good = 0, dead = 0, naiveGood = 0;
    for (let i = 0; i < st.dbm.length; i++) {
      if (!st.inside[i]) continue;
      inside++;
      if (st.dbm[i] >= GOOD_DBM) good++;
      if (st.dbm[i] < DEAD_DBM) dead++;
      if (st.naive[i] >= GOOD_DBM) naiveGood++;
    }
    const goodPct = inside ? (good / inside) * 100 : 0;
    const deadPct = inside ? (dead / inside) * 100 : 0;
    this.lastCoverage = { good: goodPct, dead: deadPct, naiveGood: inside ? (naiveGood / inside) * 100 : 0 };
    $('covPct').textContent = `${Math.round(goodPct)}`;
    $('deadPct').textContent = `${Math.round(deadPct)}`;
    // settled when coverage stops moving between reads
    this.settleHist.push(goodPct + deadPct * 0.5);
    if (this.settleHist.length > 4) this.settleHist.shift();
    const span = Math.max(...this.settleHist) - Math.min(...this.settleHist);
    this.settled = this.settleHist.length >= 4 && span < 0.6 && !this.paused;
    $('hud').classList.toggle('settling', !this.settled);

    const e = this.engine;
    const simNs = e.simTime * 1e9;
    const cellsPerSec = (e.cells * this.stepsPerFrame * 2 * 1000) / Math.max(1, this.frameEma);
    const slow = (this.frameEma / 1000) / Math.max(1e-30, this.stepsPerFrame * e.spec.dt);
    const tech = this.paused
      ? `paused · ${fmtInt(e.cells)} cells · λ/${e.spec.cpw.toFixed(1)} grid`
      : e.pulsing
      ? `single pulse · ${fmtInt(e.cells)} cells · t = ${simNs.toFixed(1)} ns · light travels ${(simNs * 0.2998).toFixed(1)} m in that time`
      : `${fmtInt(e.cells)} cells · ${Math.max(1, Math.round(this.stepsPerFrame * this.speed))} steps/frame${this.speed !== 1 ? ` (${this.speed}×)` : ''} · ${(cellsPerSec / 1e9).toFixed(2)} Gcell/s · t = ${simNs.toFixed(1)} ns · ${fmtSig(slow)}× slower than reality`;
    $('techLine').textContent = tech;
    void dt;

    if (this.probe) {
      const sx = st.w / this.plan.wM, sy = st.h / this.plan.hM;
      const i = Math.min(st.w - 1, Math.max(0, Math.floor(this.probe[0] * sx)));
      const j = Math.min(st.h - 1, Math.max(0, Math.floor((this.plan.hM - this.probe[1]) * sy)));
      const idx = j * st.w + i;
      const v = Math.max(-100, st.dbm[idx]), nv = Math.max(-100, st.naive[idx]);
      const q = quality(v);
      const bars = [1, 2, 3, 4].map((b) => `<i class="${b <= q.bars ? 'on' : ''}"></i>`).join('');
      const inWall = st.mat[idx] !== AIR_ID;
      this.probeTip.innerHTML = inWall
        ? `<b>inside a wall</b>`
        : `<span class="bars">${bars}</span><b>${v.toFixed(0)} dBm</b> · ${q.label}<br><span class="naive">distance model says <s>${nv.toFixed(0)} dBm</s></span>`;
      this.placeMarkers();
    }
  }

  private updateFacts(): void {
    const s = this.spec;
    const lambda = 299792458 / (this.fGHz * 1e9);
    const facts = [
      [`${fmtInt(s.nx * s.ny)}`, 'grid cells'],
      [`${(s.dx * 100).toFixed(2)} cm`, `cell size (λ / ${s.cpw.toFixed(1)})`],
      [`${(s.dt * 1e12).toFixed(1)} ps`, 'per time step'],
      [`${(lambda * 100).toFixed(1)} cm`, `wavelength at ${this.fGHz} GHz`],
      ['2 passes', 'per step: H then E'],
      [`${TX_1M_DBM} dBm`, 'calibrated at 1 m'],
    ];
    $('facts').innerHTML = facts.map(([b, l]) => `<li><b>${b}</b><span>${l}</span></li>`).join('');
    const rows = MATERIALS.filter((m) => m.id !== AIR_ID).map((m) => {
      const att = bulkAttenuationDbPerM(m, this.fGHz);
      return `<tr><td><i class="sw" style="background:${m.color}"></i>${m.name}</td><td>${m.epsR}</td><td>${m.pec ? '∞' : (m.sigC * Math.pow(this.fGHz, m.sigD)).toFixed(3)}</td><td>${Number.isFinite(att) ? att.toFixed(0) : '∞'}</td><td>${m.naiveLossDb}</td></tr>`;
    });
    $('matTable').innerHTML = `<tr><th>material</th><th>ε<sub>r</sub></th><th>σ (S/m)</th><th>dB/m @ ${this.fGHz} GHz</th><th>planner dB/wall</th></tr>${rows.join('')}`;
  }

  // ---------- URL state ----------

  /** Persist the working state locally (debounced); the URL only changes on Share. */
  private scheduleHash(): void {
    window.clearTimeout(this.hashTimer);
    this.hashTimer = window.setTimeout(() => void this.persist(), 500);
  }

  private async encode(): Promise<string> {
    return encodeState({ plan: this.plan, fGHz: this.fGHz, router: this.router, probe: this.probe, mode: this.mode });
  }

  private async persist(): Promise<void> {
    try { localStorage.setItem(STORAGE_KEY, `#p=${await this.encode()}`); } catch { /* private mode, quota — fine */ }
  }

  private async writeHash(): Promise<string> {
    const enc = await this.encode();
    history.replaceState(null, '', `#p=${enc}`);
    return `${location.origin}${location.pathname}#p=${enc}`;
  }

  // ---------- optimizer ----------

  private async optimize(): Promise<void> {
    if (this.optimizing) { this.optimizing.abort(); return; }
    const btn = $<HTMLButtonElement>('optimize');
    const ctrl = new AbortController();
    this.optimizing = ctrl;
    btn.classList.add('busy');
    const label = btn.querySelector('span')!;
    const before = this.lastCoverage.good;
    const start: [number, number] = [...this.router] as [number, number];
    this.hideCoach();
    toast('Simulating from every phone position in your home — the map shows where a router would serve them all', 3500);
    try {
      const res = await findBestSpot({
        gl: this.gl, plan: this.plan, fGHz: this.fGHz,
        calibrationFor: (dx, f) => this.calibrationFor(dx, f),
        goodDbm: GOOD_DBM,
        maxCells: Math.min(this.maxCells, this.maxCells > 600_000 ? 480_000 : 260_000),
        signal: ctrl.signal,
        onProgress: (done, total, map, phones) => {
          this.optMap = map;
          this.optPhones = phones;
          this.paintScoreMap(map);
          label.textContent = `Phone ${done}/${total}`;
        },
      });
      this.optFade = 1;
      this.optHoldUntil = performance.now() + 5000;
      const target: [number, number] = [res.best.x, res.best.y];
      const t0 = performance.now();
      const dur = 800;
      await new Promise<void>((resolve) => {
        const tick = () => {
          const t = Math.min(1, (performance.now() - t0) / dur);
          const e = 1 - Math.pow(1 - t, 3);
          this.setRouter(start[0] + (target[0] - start[0]) * e, start[1] + (target[1] - start[1]) * e, true);
          if (t < 1) requestAnimationFrame(tick); else resolve();
        };
        tick();
      });
      this.setRouter(target[0], target[1]);
      const est = Math.round(res.best.score * 100);
      toast(Number.isFinite(before)
        ? `Best spot: serves ${est}% of phone positions (you had ${Math.round(before)}% coverage). Watch it fill in.`
        : `Best spot: serves ${est}% of phone positions. Watch it fill in.`, 4500);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast((e as Error).message ?? 'Search failed');
      else toast('Search cancelled', 1200);
    } finally {
      this.optimizing = null;
      btn.classList.remove('busy');
      label.textContent = 'Best spot';
    }
  }

  /** Send one pulse from the router and watch it bounce around the home. */
  private ping(): void {
    if (this.optimizing) return;
    this.hideCoach();
    this.engine.reset();
    this.engine.firePulse();
    const s = this.spec;
    this.pulseUntil = Math.ceil((Math.hypot(s.nx, s.ny) * 1.7) / 0.7);
    this.settleHist.length = 0;
    this.paused = false;
    $('ping').classList.add('busy');
    toast('One pulse. Watch it find the doors.', 1800);
  }

  // ---------- trace ----------

  private async onUpload(file: File): Promise<void> {
    try {
      const img = await loadImage(file);
      this.traceSrc = prepareTrace(img);
    } catch (e) { toast((e as Error).message); return; }
    const panel = $('tracePanel');
    const prev = $<HTMLCanvasElement>('tracePreview');
    const th = $<HTMLInputElement>('traceThreshold');
    const wIn = $<HTMLInputElement>('traceWidth');
    const sel = $<HTMLSelectElement>('traceMaterial');
    if (!sel.options.length) {
      for (const m of MATERIALS) if (m.id !== AIR_ID) sel.add(new Option(m.name, String(m.id), m.id === 1, m.id === 1));
    }
    const src = this.traceSrc;
    prev.width = 480; prev.height = Math.round((480 * src.h) / src.w);
    let bits = traceBits(src, Number(th.value));
    const redraw = () => { bits = traceBits(src, Number(th.value)); drawBits(prev.getContext('2d')!, src, bits); };
    th.oninput = redraw;
    redraw();
    panel.hidden = false;
    $('traceApply').onclick = () => {
      const wM = Math.min(60, Math.max(2, Number(wIn.value) || 12));
      const hM = (wM * src.h) / src.w;
      this.undoStack = [];
      this.redoStack = [];
      this.plan = { wM, hM, strokes: [], trace: { w: src.w, h: src.h, bits, m: Number(sel.value) } };
      this.bgImage = src.canvas;
      this.router = [wM / 2, hM / 2];
      this.probe = null;
      this.buildEngine();
      this.layout();
      const free = this.nearestFreeSpot(wM / 2, hM / 2);
      this.setRouter(free[0], free[1]);
      this.updateUndoButtons();
      panel.hidden = true;
      toast('Walls traced. Drag the router, draw over anything it missed.', 3200);
    };
  }

  // ---------- UI wiring ----------

  private wireUI(): void {
    // tools
    const toolBtns = document.querySelectorAll<HTMLButtonElement>('[data-tool]');
    const setTool = (t: Tool) => {
      this.tool = t;
      toolBtns.forEach((b) => { const on = b.dataset.tool === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      this.ink.className = `tool-${t}`;
    };
    toolBtns.forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool as Tool)));

    // materials
    const mats = $('mats');
    for (const m of MATERIALS) {
      if (m.id === AIR_ID) continue;
      const b = document.createElement('button');
      b.className = `chip${m.id === this.material ? ' on' : ''}`;
      b.dataset.mat = String(m.id);
      b.title = `${m.name} — ${m.hint} (${m.id})`;
      b.setAttribute('role', 'radio');
      b.innerHTML = `<i class="swatch" style="background:${m.color}"></i><span>${m.name}</span>`;
      b.addEventListener('click', (e) => {
        // on phones the picker collapses to the active chip; tapping it opens the full row
        const compact = window.innerWidth <= 720;
        if (compact && b.classList.contains('on') && !mats.classList.contains('open')) { e.stopPropagation(); mats.classList.add('open'); return; }
        mats.classList.remove('open');
        this.material = m.id;
        mats.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b));
        if (this.tool === 'erase' || this.tool === 'probe') setTool('wall');
      });
      mats.appendChild(b);
    }

    // modes / freq
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.addEventListener('click', () => this.setMode(Number(b.dataset.mode) as RenderMode)));
    document.querySelectorAll<HTMLButtonElement>('[data-freq]').forEach((b) => b.addEventListener('click', () => this.setFrequency(Number(b.dataset.freq))));
    this.setMode(this.mode);
    document.querySelectorAll<HTMLButtonElement>('[data-freq]').forEach((b) => { const on = Number(b.dataset.freq) === this.fGHz; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });

    // undo / redo / clear
    $('undo').addEventListener('click', () => this.undo());
    $('redo').addEventListener('click', () => this.redo());
    $('clear').addEventListener('click', () => {
      if (this.plan.strokes.length === 0 && !this.plan.trace) return;
      this.undoStack.push(this.snapshot());
      this.redoStack = [];
      this.plan.strokes = [];
      this.plan.trace = null;
      this.plan.section = false;
      this.bgImage = null;
      this.engine.setBackground(null, 0);
      this.uploadPlan();
      this.updateUndoButtons();
      toast('Cleared. Draw your place — W for walls, R for rooms.');
    });
    this.updateUndoButtons();

    // presets menu
    const menu = $('presetsMenu');
    let sectionHeader = false;
    for (const p of PRESETS) {
      if (p.plan.section && !sectionHeader) {
        sectionHeader = true;
        const h = document.createElement('div');
        h.className = 'menu-head';
        h.textContent = 'Multi-storey · side view';
        menu.appendChild(h);
      }
      const b = document.createElement('button');
      b.className = 'menu-item';
      b.innerHTML = `<b>${p.name}</b><span>${p.blurb}</span>`;
      b.addEventListener('click', () => { menu.hidden = true; this.loadPreset(p); });
      menu.appendChild(b);
    }
    $('presetsBtn').addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; });
    document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target as Node)) menu.hidden = true; if (mats.classList.contains('open') && !mats.contains(e.target as Node)) mats.classList.remove('open'); });

    // upload
    const file = $<HTMLInputElement>('file');
    $('upload').addEventListener('click', () => file.click());
    file.addEventListener('change', () => { const f = file.files?.[0]; if (f) void this.onUpload(f); file.value = ''; });
    $('traceClose').addEventListener('click', () => { $('tracePanel').hidden = true; });
    this.frame.addEventListener('dragover', (e) => { e.preventDefault(); });
    this.frame.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f && f.type.startsWith('image/')) void this.onUpload(f); });

    // optimize / share / export / help
    $('optimize').addEventListener('click', () => void this.optimize());
    $('ping').addEventListener('click', () => this.ping());
    $('share').addEventListener('click', () => void this.share());
    $('export').addEventListener('click', () => void this.export());
    $('helpBtn').addEventListener('click', () => { $('help').hidden = false; });
    $('helpClose').addEventListener('click', () => { $('help').hidden = true; });
    $('shareClose').addEventListener('click', () => { $('sharePanel').hidden = true; });
    $('shareCopy').addEventListener('click', () => { const b = $<HTMLInputElement>('shareUrl'); b.select(); document.execCommand('copy'); toast('Link copied'); });
    document.querySelectorAll<HTMLElement>('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; }));

    // markers
    this.dragMarker(this.routerEl, (x, y) => { this.hideCoach(); this.setRouter(x, y); }, (x, y) => {
      // a router inside a wall radiates nothing useful — step it out to the nearest floor
      const s = this.spec;
      const i = Math.min(s.ix - 1, Math.max(0, Math.floor(x / s.dx)));
      const j = Math.min(s.iy - 1, Math.max(0, Math.floor((this.plan.hM - y) / s.dx)));
      if (this.raster.ids[j * s.ix + i] !== AIR_ID) {
        const free = this.nearestFreeSpot(x, y);
        this.setRouter(free[0], free[1]);
        toast('Routers do not work inside walls. Moved it to the nearest floor.', 2200);
      }
    });
    this.dragMarker(this.probeEl, (x, y) => this.setProbe([x, y]));
    this.probeEl.addEventListener('dblclick', () => this.setProbe(null));

    // divider
    this.dividerEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.dividerEl.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const r = this.frame.getBoundingClientRect();
        this.split = Math.min(0.98, Math.max(0.02, (ev.clientX - r.left) / r.width));
        this.placeMarkers();
      };
      const up = () => { this.dividerEl.removeEventListener('pointermove', move); this.dividerEl.removeEventListener('pointerup', up); };
      this.dividerEl.addEventListener('pointermove', move);
      this.dividerEl.addEventListener('pointerup', up);
    });

    // drawing
    this.wireDrawing();

    // keys
    window.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
      if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); this.redo(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (k) {
        case 'w': setTool('wall'); break;
        case 'r': setTool('room'); break;
        case 'd': setTool('draw'); break;
        case 'e': setTool('erase'); break;
        case 'p': setTool('probe'); break;
        case ' ': e.preventDefault(); this.paused = !this.paused; toast(this.paused ? 'Paused — space to resume' : 'Running', 1200); break;
        case 'm': this.setMode(((this.mode + 1) % 4) as RenderMode); break;
        case 'f': this.setFrequency(FREQS[(FREQS.indexOf(this.fGHz) + 1) % FREQS.length]); break;
        case 'o': void this.optimize(); break;
        case 'n': this.ping(); break;
        case 'l': this.showLabels = !this.showLabels; toast(this.showLabels ? 'Room readings on' : 'Room readings off', 1200); break;
        case '[': this.speed = Math.max(0.25, this.speed / 2); toast(`Speed ${this.speed}×`, 1000); break;
        case ']': this.speed = Math.min(4, this.speed * 2); toast(`Speed ${this.speed}×`, 1000); break;
        case 's': void this.share(); break;
        case 'x': void this.export(); break;
        case '?': case 'h': case '/': $('help').hidden = !$('help').hidden; break;
        case 'escape': $('help').hidden = true; $('tracePanel').hidden = true; menu.hidden = true; this.preview = null; break;
        default: {
          const n = Number(k);
          if (n >= 1 && n <= 7) {
            this.material = n;
            mats.querySelectorAll<HTMLElement>('.chip').forEach((c) => c.classList.toggle('on', Number(c.dataset.mat) === n));
            if (this.tool === 'erase' || this.tool === 'probe') setTool('wall');
          }
        }
      }
    });
  }

  private hideCoach(): void {
    if (!this.coachShown) return;
    this.coachShown = false;
    this.coach.hidden = true;
    setTimeout(() => toast('Now try Best spot: it simulates from every phone position in your home and moves the router', 4200), 1500);
  }

  private dragMarker(el: HTMLElement, onMove: (x: number, y: number) => void, onDrop?: (x: number, y: number) => void): void {
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      this.frame.classList.add('dragging');
      const move = (ev: PointerEvent) => { const [x, y] = this.toM(ev); onMove(x, y); };
      const up = (ev: PointerEvent) => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        this.frame.classList.remove('dragging');
        const [x, y] = this.toM(ev); onMove(x, y);
        onDrop?.(x, y);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
    el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.5 : 0.1;
      const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const v = d[e.key];
      if (!v) return;
      e.preventDefault();
      const cur = el === this.routerEl ? this.router : this.probe ?? [0, 0];
      onMove(cur[0] + v[0], cur[1] + v[1]);
    });
  }

  private wireDrawing(): void {
    const ink = this.ink;
    let start: [number, number] | null = null;
    let pts: [number, number][] = [];
    let active = false;
    const matColor = (id: number) => (id === AIR_ID ? 'rgba(255,255,255,0.35)' : MATERIALS[id].color);
    const widthPx = (wM: number) => (wM / this.plan.wM) * this.cssW;

    ink.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (this.optimizing) return;
      ink.setPointerCapture(e.pointerId);
      const p = this.toM(e);
      this.hideCoach();
      if (this.tool === 'probe') { this.setProbe(p); active = true; return; }
      active = true;
      start = this.tool === 'wall' ? snapToEndpoints(this.plan, p[0], p[1], 0.2) : p;
      pts = [start];
      this.preview = (ctx) => this.drawPreview(ctx, start!, pts, matColor, widthPx);
    });
    ink.addEventListener('pointermove', (e) => {
      if (!active || !start) { if (active && this.tool === 'probe') this.setProbe(this.toM(e)); return; }
      const p = this.toM(e);
      if (this.tool === 'draw' || this.tool === 'erase') pts.push(p);
      else pts = [start, this.tool === 'wall' ? this.snapWall(start, p) : p];
    });
    const finish = (e: PointerEvent) => {
      if (!active) return;
      active = false;
      this.preview = null;
      if (this.tool === 'probe' || !start) { start = null; return; }
      const p = this.toM(e);
      const w = this.tool === 'erase' ? 0.35 : MATERIALS[this.material].thickness;
      const m = this.tool === 'erase' ? AIR_ID : this.material;
      let stroke: Stroke | null = null;
      if (this.tool === 'wall') {
        const end = this.snapWall(start, p);
        if (Math.hypot(end[0] - start[0], end[1] - start[1]) > 0.05) stroke = { m, w, pts: [start, end] };
      } else if (this.tool === 'room') {
        if (Math.abs(p[0] - start[0]) > 0.2 && Math.abs(p[1] - start[1]) > 0.2) {
          stroke = { m, w, pts: [[start[0], start[1]], [p[0], start[1]], [p[0], p[1]], [start[0], p[1]], [start[0], start[1]]] };
        }
      } else {
        pts.push(p);
        const sp = simplify(pts, 0.02);
        if (sp.length >= 1) stroke = { m, w, pts: sp };
      }
      start = null;
      if (stroke) this.commitStrokes([...this.plan.strokes, stroke]);
    };
    ink.addEventListener('pointerup', finish);
    ink.addEventListener('pointercancel', () => { active = false; start = null; this.preview = null; });
  }

  private snapWall(a: [number, number], b: [number, number]): [number, number] {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const ang = Math.abs(Math.atan2(dy, dx));
    const tol = (7 * Math.PI) / 180;
    let out: [number, number] = b;
    if (ang < tol || Math.abs(ang - Math.PI) < tol) out = [b[0], a[1]];
    else if (Math.abs(ang - Math.PI / 2) < tol) out = [a[0], b[1]];
    const s = snapToEndpoints(this.plan, out[0], out[1], 0.2);
    return s;
  }

  private drawPreview(ctx: CanvasRenderingContext2D, start: [number, number], pts: [number, number][], matColor: (id: number) => string, widthPx: (w: number) => number): void {
    const sx = this.cssW / this.plan.wM, sy = this.cssH / this.plan.hM;
    const m = this.tool === 'erase' ? AIR_ID : this.material;
    const w = this.tool === 'erase' ? 0.35 : MATERIALS[m].thickness;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = matColor(m);
    ctx.lineWidth = Math.max(2, widthPx(w));
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    if (this.tool === 'room' && pts.length > 1) {
      const p = pts[pts.length - 1];
      ctx.rect(Math.min(start[0], p[0]) * sx, Math.min(start[1], p[1]) * sy, Math.abs(p[0] - start[0]) * sx, Math.abs(p[1] - start[1]) * sy);
    } else {
      ctx.moveTo(pts[0][0] * sx, pts[0][1] * sy);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * sx, pts[i][1] * sy);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (this.tool === 'wall' && pts.length > 1) {
      const p = pts[1];
      const len = Math.hypot(p[0] - start[0], p[1] - start[1]);
      ctx.font = '11px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#fff';
      ctx.fillText(`${len.toFixed(2)} m`, ((start[0] + p[0]) / 2) * sx + 8, ((start[1] + p[1]) / 2) * sy - 8);
    }
  }

  // ---------- share / export ----------

  private async share(): Promise<void> {
    const url = await this.writeHash();
    const cov = this.lastCoverage;
    const text = Number.isFinite(cov.good)
      ? `My WiFi, simulated: ${Math.round(cov.good)}% good coverage, ${Math.round(cov.dead)}% dead zones at ${this.fGHz} GHz. Draw yours:`
      : 'Draw your home, drop a router, watch the actual WiFi waves:';
    if (this.coarse && typeof navigator.share === 'function') {
      try { await navigator.share({ title: 'seewifi', text, url }); return; } catch { /* dismissed → fall through to copy */ }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast(`Link copied — ${url.length.toLocaleString()} characters of URL is your entire floor plan`);
    } catch {
      const box = $<HTMLInputElement>('shareUrl');
      box.value = url;
      $('sharePanel').hidden = false;
      box.focus(); box.select();
    }
  }

  private async export(): Promise<void> {
    this.engine.render(this.glCanvas.width, this.glCanvas.height, this.mode, this.split, 24, performance.now() / 1000);
    const cov = this.lastCoverage;
    await exportImage({
      gl: this.glCanvas,
      wM: this.plan.wM, hM: this.plan.hM,
      router: this.router, probe: this.probe,
      fGHz: this.fGHz,
      mode: this.mode,
      split: this.split,
      goodPct: cov.good, deadPct: cov.dead, naiveGoodPct: cov.naiveGood,
      probeDbm: this.probeReading(),
    });
  }

  /** Spiral outwards from (x, y) to the closest floor cell with some clearance from walls. */
  private nearestFreeSpot(x: number, y: number): [number, number] {
    const r = this.raster, s = this.spec;
    const idAt = (xM: number, yM: number) => {
      const i = Math.min(s.ix - 1, Math.max(0, Math.floor(xM / s.dx)));
      const j = Math.min(s.iy - 1, Math.max(0, Math.floor((this.plan.hM - yM) / s.dx)));
      return { id: r.ids[j * s.ix + i], inside: r.inside[j * s.ix + i] };
    };
    const ok = (xM: number, yM: number) => {
      if (xM < 0.2 || yM < 0.2 || xM > this.plan.wM - 0.2 || yM > this.plan.hM - 0.2) return false;
      const c = idAt(xM, yM);
      if (c.id !== AIR_ID || !c.inside) return false;
      for (let k = 0; k < 8; k++) {
        const th = (k / 8) * Math.PI * 2;
        if (idAt(xM + 0.3 * Math.cos(th), yM + 0.3 * Math.sin(th)).id !== AIR_ID) return false;
      }
      return true;
    };
    if (ok(x, y)) return [x, y];
    for (let rad = 0.2; rad < Math.max(this.plan.wM, this.plan.hM); rad += 0.2) {
      const n = Math.max(8, Math.round(rad * 12));
      for (let k = 0; k < n; k++) {
        const th = (k / n) * Math.PI * 2;
        const px = x + rad * Math.cos(th), py = y + rad * Math.sin(th);
        if (ok(px, py)) return [px, py];
      }
    }
    return [x, y];
  }

  private probeReading(): { phys: number; naive: number } | null {
    const st = this.stats;
    if (!st || !this.probe) return null;
    const i = Math.min(st.w - 1, Math.max(0, Math.floor((this.probe[0] / this.plan.wM) * st.w)));
    const j = Math.min(st.h - 1, Math.max(0, Math.floor(((this.plan.hM - this.probe[1]) / this.plan.hM) * st.h)));
    return { phys: st.dbm[j * st.w + i], naive: st.naive[j * st.w + i] };
  }
}
