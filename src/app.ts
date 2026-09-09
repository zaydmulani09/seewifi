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
